import AppKit
import AVFoundation
import Observation
import SwiftUI

/// Cached structural metadata and crisp first-frame poster for a local or remote video asset.
struct VideoProbe: Sendable {
  let naturalSize: CGSize
  let duration: Double
  let hasAudio: Bool
  let poster: NSImage?
}

/// Formats seconds into a crisp tabular `m:ss` (or `h:mm:ss`) string for video readouts.
enum VideoTimeFormatter {
  static func string(for seconds: Double) -> String {
    guard seconds.isFinite, seconds >= 0 else { return "0:00" }
    let total = Int(seconds.rounded(.down))
    let hours = total / 3600
    let minutes = (total % 3600) / 60
    let secs = total % 60
    if hours > 0 {
      return String(format: "%d:%02d:%02d", hours, minutes, secs)
    }
    return String(format: "%d:%02d", minutes, secs)
  }
}

/// In-memory metadata & first-frame poster cache so scrolling and re-measuring never re-probes AVAssets.
@MainActor final class VideoAssetCache {
  static let shared = VideoAssetCache()

  private var probes: [URL: VideoProbe] = [:]
  private var order: [URL] = []
  private var inflight: [URL: Task<VideoProbe?, Never>] = [:]
  private let limit = 48

  func cached(for url: URL) -> VideoProbe? {
    probes[url]
  }

  func load(url: URL) async -> VideoProbe? {
    if let hit = probes[url] { return hit }
    if let existing = inflight[url] { return await existing.value }

    let task = Task<VideoProbe?, Never> {
      await Task.detached(priority: .userInitiated) {
        await Self.probeAsset(url: url)
      }.value
    }
    inflight[url] = task
    let result = await task.value
    inflight.removeValue(forKey: url)
    if let result {
      if probes[url] == nil {
        order.append(url)
        if order.count > limit, let oldest = order.first {
          order.removeFirst()
          probes.removeValue(forKey: oldest)
        }
      }
      probes[url] = result
    }
    return result
  }

  private nonisolated static func probeAsset(url: URL) async -> VideoProbe? {
    if url.isFileURL, !FileManager.default.fileExists(atPath: url.path(percentEncoded: false)) {
      return nil
    }
    let asset = AVURLAsset(url: url)
    do {
      let (tracks, rawDuration) = try await asset.load(.tracks, .duration)
      let videoTracks = tracks.filter { $0.mediaType == .video }
      guard let videoTrack = videoTracks.first else { return nil }
      let (rawSize, transform) = try await videoTrack.load(.naturalSize, .preferredTransform)
      let transformed = rawSize.applying(transform)
      let naturalSize = CGSize(width: abs(transformed.width), height: abs(transformed.height))
      guard naturalSize.width > 0, naturalSize.height > 0 else { return nil }

      let duration = rawDuration.isNumeric ? max(0, CMTimeGetSeconds(rawDuration)) : 0
      let hasAudio = tracks.contains { $0.mediaType == .audio }

      let generator = AVAssetImageGenerator(asset: asset)
      generator.appliesPreferredTrackTransform = true
      generator.maximumSize = CGSize(width: 1440, height: 1440)
      generator.requestedTimeToleranceBefore = CMTime(seconds: 0.25, preferredTimescale: 600)
      generator.requestedTimeToleranceAfter = CMTime(seconds: 0.5, preferredTimescale: 600)

      let posterTime = CMTime(seconds: min(0.1, max(0, duration * 0.05)), preferredTimescale: 600)
      let poster: NSImage?
      if let cgImage = try? await generator.image(at: posterTime).image {
        poster = NSImage(cgImage: cgImage, size: naturalSize)
      } else {
        poster = nil
      }

      return VideoProbe(naturalSize: naturalSize, duration: duration, hasAudio: hasAudio, poster: poster)
    } catch {
      return nil
    }
  }
}

/// Ensures at most one inline video player plays at once (starting a new clip pauses the previous one).
@MainActor final class VideoPlaybackCoordinator {
  static let shared = VideoPlaybackCoordinator()
  private weak var active: VideoPlaybackController?

  func claim(_ controller: VideoPlaybackController) {
    if let active, active !== controller {
      active.pause()
    }
    active = controller
  }

  func release(_ controller: VideoPlaybackController) {
    if active === controller {
      active = nil
    }
  }
}

/// Observable playback state machine wrapping a lazily created `AVPlayer` with 60Hz time tracking and smooth scrubbing.
@MainActor @Observable final class VideoPlaybackController {
  static let rates: [Float] = [1.0, 1.5, 2.0, 0.5]

  let url: URL
  let autoLoopThreshold: Double = 30.0

  private(set) var player: AVPlayer?
  private(set) var isPlaying = false
  private(set) var isReadyForDisplay = false
  private(set) var hasEnded = false
  private(set) var currentTime: Double = 0
  private(set) var duration: Double = 0
  private(set) var bufferedProgress: Double = 0
  private(set) var isMuted = false
  private(set) var rate: Float = 1.0
  private(set) var isScrubbing = false
  private(set) var scrubProgress: Double = 0

  @ObservationIgnored private var timeObserver: Any?
  @ObservationIgnored private var endObserver: NSObjectProtocol?
  @ObservationIgnored private var wasPlayingBeforeScrub = false
  @ObservationIgnored private var lastSeekTimestamp: CFTimeInterval = 0

  init(url: URL, initialDuration: Double = 0) {
    self.url = url
    self.duration = initialDuration
  }

  var displayProgress: Double {
    if isScrubbing { return min(max(scrubProgress, 0), 1) }
    guard duration > 0 else { return 0 }
    return min(max(currentTime / duration, 0), 1)
  }

  var displayTime: Double {
    isScrubbing ? displayProgress * duration : currentTime
  }

  var rateLabel: String {
    if rate == 1.0 { return "1×" }
    if rate == 1.5 { return "1.5×" }
    if rate == 2.0 { return "2×" }
    return "0.5×"
  }

  func syncDuration(_ value: Double) {
    if value > 0, duration <= 0 {
      duration = value
    }
  }

  func markReadyForDisplay(_ ready: Bool) {
    if isReadyForDisplay != ready {
      isReadyForDisplay = ready
    }
  }

  func ensurePlayer() -> AVPlayer {
    if let player { return player }
    let item = AVPlayerItem(url: url)
    item.preferredForwardBufferDuration = 3.0
    let created = AVPlayer(playerItem: item)
    created.actionAtItemEnd = .none
    created.isMuted = isMuted
    player = created

    let interval = CMTime(value: 1, timescale: 60)
    timeObserver = created.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] time in
      let seconds = time.isNumeric ? max(0, CMTimeGetSeconds(time)) : 0
      Task { @MainActor [weak self] in
        self?.handlePeriodicTick(seconds)
      }
    }

    endObserver = NotificationCenter.default.addObserver(
      forName: AVPlayerItem.didPlayToEndTimeNotification,
      object: item,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor [weak self] in
        self?.handleDidPlayToEnd()
      }
    }

    return created
  }

  func togglePlayPause() {
    if isPlaying {
      pause()
    } else {
      play()
    }
  }

  func play() {
    VideoPlaybackCoordinator.shared.claim(self)
    let avPlayer = ensurePlayer()
    if hasEnded || (duration > 0 && currentTime >= duration - 0.08) {
      hasEnded = false
      currentTime = 0
      avPlayer.seek(to: .zero, toleranceBefore: .zero, toleranceAfter: .zero)
    }
    avPlayer.isMuted = isMuted
    avPlayer.playImmediately(atRate: rate)
    isPlaying = true
  }

  func pause() {
    player?.pause()
    isPlaying = false
  }

  func toggleMute() {
    isMuted.toggle()
    player?.isMuted = isMuted
  }

  func cycleRate() {
    if let idx = Self.rates.firstIndex(of: rate) {
      rate = Self.rates[(idx + 1) % Self.rates.count]
    } else {
      rate = 1.0
    }
    if isPlaying {
      player?.rate = rate
    }
  }

  func skip(by delta: Double) {
    guard duration > 0 else { return }
    let avPlayer = ensurePlayer()
    let target = min(max(currentTime + delta, 0), duration)
    currentTime = target
    hasEnded = false
    avPlayer.seek(
      to: CMTime(seconds: target, preferredTimescale: 600),
      toleranceBefore: .zero,
      toleranceAfter: .zero
    )
  }

  func beginScrub(progress: Double) {
    let clamped = min(max(progress, 0), 1)
    if !isScrubbing {
      wasPlayingBeforeScrub = isPlaying
      if isPlaying { player?.pause() }
      isScrubbing = true
    }
    scrubProgress = clamped
    seekDuringScrub(progress: clamped, force: true)
  }

  func updateScrub(progress: Double) {
    let clamped = min(max(progress, 0), 1)
    scrubProgress = clamped
    seekDuringScrub(progress: clamped, force: false)
  }

  func endScrub(progress: Double) {
    let clamped = min(max(progress, 0), 1)
    scrubProgress = clamped
    let target = clamped * duration
    currentTime = target
    hasEnded = false
    let avPlayer = ensurePlayer()
    let shouldResume = wasPlayingBeforeScrub
    isScrubbing = false
    avPlayer.seek(
      to: CMTime(seconds: target, preferredTimescale: 600),
      toleranceBefore: .zero,
      toleranceAfter: .zero
    ) { [weak self] _ in
      Task { @MainActor [weak self] in
        guard let self else { return }
        if shouldResume {
          VideoPlaybackCoordinator.shared.claim(self)
          self.player?.playImmediately(atRate: self.rate)
          self.isPlaying = true
        }
      }
    }
  }

  func syncState(time: Double, isMuted: Bool, rate: Float, resumePlaying: Bool) {
    self.isMuted = isMuted
    self.rate = rate
    self.currentTime = time
    self.hasEnded = false
    let avPlayer = ensurePlayer()
    avPlayer.isMuted = isMuted
    avPlayer.seek(
      to: CMTime(seconds: time, preferredTimescale: 600),
      toleranceBefore: .zero,
      toleranceAfter: .zero
    )
    if resumePlaying {
      play()
    } else {
      pause()
    }
  }

  func teardown() {
    VideoPlaybackCoordinator.shared.release(self)
    if let observer = timeObserver, let player {
      player.removeTimeObserver(observer)
    }
    timeObserver = nil
    if let endObserver {
      NotificationCenter.default.removeObserver(endObserver)
    }
    endObserver = nil
    player?.pause()
    player?.replaceCurrentItem(with: nil)
    player = nil
    isPlaying = false
    isReadyForDisplay = false
  }

  private func seekDuringScrub(progress: Double, force: Bool) {
    guard duration > 0 else { return }
    let now = CACurrentMediaTime()
    if !force && now - lastSeekTimestamp < 0.032 { return }
    lastSeekTimestamp = now
    let avPlayer = ensurePlayer()
    let target = CMTime(seconds: progress * duration, preferredTimescale: 600)
    avPlayer.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
  }

  private func handlePeriodicTick(_ seconds: Double) {
    guard !isScrubbing else { return }
    currentTime = seconds
    if let item = player?.currentItem {
      let itemDuration = item.duration
      if itemDuration.isNumeric {
        let secs = CMTimeGetSeconds(itemDuration)
        if secs.isFinite, secs > 0 { duration = secs }
      }
      if duration > 0, let range = item.loadedTimeRanges.first?.timeRangeValue {
        let end = CMTimeGetSeconds(range.start) + CMTimeGetSeconds(range.duration)
        if end.isFinite {
          bufferedProgress = min(max(end / duration, 0), 1)
        }
      }
    }
  }

  private func handleDidPlayToEnd() {
    if duration > 0 && duration <= autoLoopThreshold {
      currentTime = 0
      player?.seek(to: .zero, toleranceBefore: .zero, toleranceAfter: .zero)
      if isPlaying {
        player?.playImmediately(atRate: rate)
      }
    } else {
      hasEnded = true
      isPlaying = false
      player?.pause()
    }
  }
}

/// Native GPU-composited `AVPlayerLayer` host view — zero SwiftUI `VideoPlayer` chrome, exact frame-ready KVO.
struct VideoPlayerLayerView: NSViewRepresentable {
  let player: AVPlayer?
  let onReadyForDisplay: @MainActor (Bool) -> Void

  func makeNSView(context: Context) -> PlayerHostNSView {
    let view = PlayerHostNSView()
    view.onReadyChange = onReadyForDisplay
    view.player = player
    return view
  }

  func updateNSView(_ view: PlayerHostNSView, context: Context) {
    view.onReadyChange = onReadyForDisplay
    if view.player !== player {
      view.player = player
    }
  }

  static func dismantleNSView(_ view: PlayerHostNSView, coordinator: ()) {
    view.clearObservation()
  }
}

final class PlayerHostNSView: NSView {
  private let playerLayer = AVPlayerLayer()
  private var readyObservation: NSKeyValueObservation?
  var onReadyChange: (@MainActor (Bool) -> Void)?

  var player: AVPlayer? {
    get { playerLayer.player }
    set {
      playerLayer.player = newValue
      if newValue == nil {
        let cb = onReadyChange
        Task { @MainActor in cb?(false) }
      }
    }
  }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer = CALayer()
    layer?.backgroundColor = NSColor.clear.cgColor
    playerLayer.videoGravity = .resizeAspect
    playerLayer.backgroundColor = NSColor.clear.cgColor
    layer?.addSublayer(playerLayer)

    readyObservation = playerLayer.observe(\.isReadyForDisplay, options: [.initial, .new]) { [weak self] layer, _ in
      let ready = layer.isReadyForDisplay
      Task { @MainActor [weak self] in
        self?.onReadyChange?(ready)
      }
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { nil }

  override func layout() {
    super.layout()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    playerLayer.frame = bounds
    CATransaction.commit()
  }

  func clearObservation() {
    readyObservation?.invalidate()
    readyObservation = nil
    playerLayer.player = nil
  }
}

