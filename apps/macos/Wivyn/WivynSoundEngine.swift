import AppKit
import AVFoundation
import Foundation
import Observation

/// Synthesized, restrained acoustics and native Force Touch haptics for Wivyn.
/// Built purely on AVAudioEngine + NSHapticFeedbackManager with zero external audio assets.
@MainActor @Observable
final class WivynSoundEngine {
  static let shared = WivynSoundEngine()

  enum Profile: String, CaseIterable, Identifiable {
    case paperWood
    case harmonicChime
    case hapticOnly

    var id: Self { self }

    var title: String {
      switch self {
      case .paperWood: "宣纸木韵"
      case .harmonicChime: "风铃泛音"
      case .hapticOnly: "仅触控微震"
      }
    }

    var subtitle: String {
      switch self {
      case .paperWood: "极克制的木质共振与纸纤维轻触，专注时不打断思路"
      case .harmonicChime: "温润清透的丝弦与泛音余韵，后台归来辨识度更高"
      case .hapticOnly: "彻底静音，仅保留 MacBook 触控板 Force Touch 指尖轻弹"
      }
    }
  }

  enum Cue: String, CaseIterable, Identifiable {
    case messageLand
    case quoteTuck
    case turnComplete
    case wakeChime
    case pulseTap

    var id: Self { self }

    var title: String {
      switch self {
      case .messageLand: "落纸"
      case .quoteTuck: "拾句"
      case .turnComplete: "归来"
      case .wakeChime: "轻醒"
      case .pulseTap: "轻念"
      }
    }

    var english: String {
      switch self {
      case .messageLand: "Message Land"
      case .quoteTuck: "Quote Tuck"
      case .turnComplete: "Turn Complete"
      case .wakeChime: "Wake Chime"
      case .pulseTap: "Pulse Tap"
      }
    }

    var scene: String {
      switch self {
      case .messageLand: "气泡起飞落定纸面的一瞬"
      case .quoteTuck: "划词引用收入底部输入坞"
      case .turnComplete: "后台长任务悄然完成归来"
      case .wakeChime: "睡一觉醒来或提醒轻触"
      case .pulseTap: "QuickPanel 探头浮现轻语"
      }
    }

    var hapticName: String {
      switch self {
      case .messageLand, .wakeChime: "Alignment · 对齐轻弹"
      case .quoteTuck, .pulseTap: "Generic · 指尖轻叩"
      case .turnComplete: "Level Change · 落定回响"
      }
    }

    var hapticPattern: NSHapticFeedbackManager.FeedbackPattern {
      switch self {
      case .messageLand, .wakeChime: .alignment
      case .quoteTuck, .pulseTap: .generic
      case .turnComplete: .levelChange
      }
    }

    var symbol: String {
      switch self {
      case .messageLand: "doc.plaintext"
      case .quoteTuck: "text.quote"
      case .turnComplete: "sparkles"
      case .wakeChime: "sun.horizon"
      case .pulseTap: "hand.tap"
      }
    }

    /// Characteristic ring duration for the synchronized ripple visualization.
    var visualDuration: Double {
      switch self {
      case .messageLand: 0.72
      case .quoteTuck: 0.85
      case .turnComplete: 1.45
      case .wakeChime: 1.75
      case .pulseTap: 0.65
      }
    }
  }

  struct Ripple: Identifiable, Equatable {
    let id = UUID()
    let cue: Cue
    let profile: Profile
    let startedAt: Date
  }

  var profile: Profile = .paperWood
  var soundEnabled = true
  var hapticEnabled = true
  var volume: Double = 0.72
  private(set) var recentRipples: [Ripple] = []

  @ObservationIgnored private var engine: AVAudioEngine?
  @ObservationIgnored private var player: AVAudioPlayerNode?
  @ObservationIgnored private var format: AVAudioFormat?
  @ObservationIgnored private var cache: [String: AVAudioPCMBuffer] = [:]
  @ObservationIgnored private var lastTriggeredAt: [Cue: Date] = [:]

  private init() {}

  func trigger(_ cue: Cue, profile overrideProfile: Profile? = nil, force: Bool = false) {
    if Session.isolatedTest { return }
    let prefs = AtmospherePreferences.shared
    soundEnabled = prefs.soundEnabled
    hapticEnabled = prefs.hapticsEnabled
    profile = prefs.soundProfile
    volume = prefs.soundVolume

    let now = Date()
    if !force, let last = lastTriggeredAt[cue], now.timeIntervalSince(last) < 0.12 {
      return
    }
    lastTriggeredAt[cue] = now

    let activeProfile = overrideProfile ?? profile

    if hapticEnabled {
      NSHapticFeedbackManager.defaultPerformer.perform(cue.hapticPattern, performanceTime: .now)
    }

    recentRipples.append(Ripple(cue: cue, profile: activeProfile, startedAt: now))
    recentRipples.removeAll { now.timeIntervalSince($0.startedAt) > 2.4 }

    guard soundEnabled, activeProfile != .hapticOnly else { return }
    playSynthesized(cue: cue, profile: activeProfile)
  }

  private func ensureEngine() -> (AVAudioPlayerNode, AVAudioFormat)? {
    if let engine, let player, let format {
      if !engine.isRunning {
        try? engine.start()
      }
      return engine.isRunning ? (player, format) : nil
    }

    let audioEngine = AVAudioEngine()
    let hwFormat = audioEngine.outputNode.outputFormat(forBus: 0)
    guard hwFormat.channelCount > 0, hwFormat.sampleRate > 0 else { return nil }
    let sampleRate = 44_100.0
    guard let stereo = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 2) else { return nil }
    let node = AVAudioPlayerNode()
    audioEngine.attach(node)
    audioEngine.connect(node, to: audioEngine.mainMixerNode, format: stereo)
    audioEngine.mainMixerNode.outputVolume = Float(volume)
    audioEngine.prepare()
    do {
      try audioEngine.start()
    } catch {
      return nil
    }
    self.engine = audioEngine
    self.player = node
    self.format = stereo
    return (node, stereo)
  }

  private func playSynthesized(cue: Cue, profile: Profile) {
    guard let (node, format) = ensureEngine() else { return }
    engine?.mainMixerNode.outputVolume = Float(max(0.05, min(1.0, volume)))

    let key = "\(cue.rawValue)-\(profile.rawValue)"
    let buffer: AVAudioPCMBuffer
    if let cached = cache[key] {
      buffer = cached
    } else if let synthesized = synthesize(cue: cue, profile: profile, format: format) {
      cache[key] = synthesized
      buffer = synthesized
    } else {
      return
    }

    node.scheduleBuffer(buffer, at: nil, options: [], completionHandler: nil)
    if !node.isPlaying {
      node.play()
    }
  }

  // MARK: Physical-inspired synthesis

  private struct NoteSpec {
    let start: Double      // seconds
    let frequency: Double  // Hz
    let decay: Double      // exponential decay constant (seconds)
    let gain: Double
    let attack: Double     // soft attack (seconds)
    let pan: Double        // -1...1
    let paperBrush: Double // filtered noise transient amount
  }

  private func notes(for cue: Cue, profile: Profile) -> (duration: Double, notes: [NoteSpec], overtones: [(ratio: Double, weight: Double, decayScale: Double)]) {
    let overtones: [(Double, Double, Double)] = switch profile {
    case .paperWood:
      // Warm marimba / resonant rosewood partials (fundamental + soft 2nd + gentle wood body).
      [(1.0, 1.0, 1.0), (2.0, 0.24, 0.42), (3.01, 0.08, 0.24)]
    case .harmonicChime:
      // Delicate wind-chime / nylon harmonic overtones with airy shimmer.
      [(1.0, 1.0, 1.0), (2.0, 0.34, 0.72), (2.756, 0.14, 0.48), (4.0, 0.06, 0.36)]
    case .hapticOnly:
      []
    }

    let sustainScale = profile == .harmonicChime ? 1.55 : 1.0
    let brushScale = profile == .paperWood ? 1.0 : 0.22

    switch cue {
    case .messageLand:
      return (
        0.55 * sustainScale,
        [
          NoteSpec(start: 0.0, frequency: 329.63, decay: 0.095 * sustainScale, gain: 0.36, attack: 0.006, pan: 0.0, paperBrush: 0.28 * brushScale),
          NoteSpec(start: 0.012, frequency: 493.88, decay: 0.085 * sustainScale, gain: 0.14, attack: 0.010, pan: 0.08, paperBrush: 0.0),
        ],
        overtones
      )
    case .quoteTuck:
      return (
        0.65 * sustainScale,
        [
          NoteSpec(start: 0.0, frequency: 587.33, decay: 0.085 * sustainScale, gain: 0.24, attack: 0.005, pan: -0.14, paperBrush: 0.16 * brushScale),
          NoteSpec(start: 0.056, frequency: 880.0, decay: 0.13 * sustainScale, gain: 0.26, attack: 0.006, pan: 0.14, paperBrush: 0.08 * brushScale),
        ],
        overtones
      )
    case .turnComplete:
      // Signature Wivyn two-tone warm fifth (D5 → A5) with a whisper octave bloom.
      return (
        1.35 * sustainScale,
        [
          NoteSpec(start: 0.0, frequency: 587.33, decay: 0.24 * sustainScale, gain: 0.26, attack: 0.008, pan: -0.16, paperBrush: 0.10 * brushScale),
          NoteSpec(start: 0.105, frequency: 880.0, decay: 0.36 * sustainScale, gain: 0.30, attack: 0.010, pan: 0.18, paperBrush: 0.06 * brushScale),
          NoteSpec(start: 0.118, frequency: 1174.66, decay: 0.26 * sustainScale, gain: 0.08, attack: 0.018, pan: 0.0, paperBrush: 0.0),
        ],
        overtones
      )
    case .wakeChime:
      // Open ninth chord ascending gently (C5 → G5 → D6): feels like opening a morning curtain.
      return (
        1.75 * sustainScale,
        [
          NoteSpec(start: 0.0, frequency: 523.25, decay: 0.34 * sustainScale, gain: 0.22, attack: 0.014, pan: -0.22, paperBrush: 0.06 * brushScale),
          NoteSpec(start: 0.125, frequency: 783.99, decay: 0.38 * sustainScale, gain: 0.24, attack: 0.014, pan: 0.0, paperBrush: 0.04 * brushScale),
          NoteSpec(start: 0.26, frequency: 1174.66, decay: 0.46 * sustainScale, gain: 0.20, attack: 0.018, pan: 0.22, paperBrush: 0.0),
        ],
        overtones
      )
    case .pulseTap:
      // Soft fingertip tap on warm timber.
      return (
        0.38 * sustainScale,
        [
          NoteSpec(start: 0.0, frequency: 246.94, decay: 0.058 * sustainScale, gain: 0.40, attack: 0.004, pan: 0.0, paperBrush: 0.34 * brushScale),
          NoteSpec(start: 0.008, frequency: 369.99, decay: 0.045 * sustainScale, gain: 0.12, attack: 0.005, pan: 0.04, paperBrush: 0.0),
        ],
        overtones
      )
    }
  }

  private func synthesize(cue: Cue, profile: Profile, format: AVAudioFormat) -> AVAudioPCMBuffer? {
    let spec = notes(for: cue, profile: profile)
    let sampleRate = format.sampleRate
    let frameCount = AVAudioFrameCount(max(1, Int(ceil(spec.duration * sampleRate))))
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frameCount) else { return nil }
    buffer.frameLength = frameCount
    guard let left = buffer.floatChannelData?[0], let right = buffer.floatChannelData?[1] else { return nil }

    for i in 0..<Int(frameCount) {
      left[i] = 0
      right[i] = 0
    }

    // Deterministic PRNG for soft paper-fiber brush transient.
    var seed: UInt64 = 0x574956594E_534F55
    func nextNoise() -> Double {
      seed = seed &* 6364136223846793005 &+ 1442695040888963407
      return Double(Int64(bitPattern: seed)) / Double(Int64.max)
    }

    for note in spec.notes {
      let startSample = Int(note.start * sampleRate)
      var lpNoise = 0.0
      let panAngle = (note.pan + 1.0) * Double.pi * 0.25
      let gainL = cos(panAngle)
      let gainR = sin(panAngle)

      for i in startSample..<Int(frameCount) {
        let t = Double(i - startSample) / sampleRate
        // Smooth raised-cosine attack prevents any digital click.
        let attackEnv = t < note.attack ? 0.5 - 0.5 * cos(Double.pi * t / max(0.001, note.attack)) : 1.0

        var sample = 0.0
        for partial in spec.overtones {
          let decay = note.decay * partial.decayScale
          let env = attackEnv * exp(-t / max(0.005, decay))
          if env < 0.0001 { continue }
          // Tiny pitch settle on attack mimics physical string/bar pluck.
          let freq = note.frequency * partial.ratio * (1.0 + 0.003 * exp(-t / 0.015))
          sample += sin(2.0 * Double.pi * freq * t) * partial.weight * env
        }

        if note.paperBrush > 0.001 && t < 0.045 {
          let raw = nextNoise()
          lpNoise = lpNoise * 0.86 + raw * 0.14
          let brushEnv = sin(Double.pi * min(1.0, t / 0.022)) * exp(-t / 0.012)
          sample += lpNoise * note.paperBrush * brushEnv
        }

        let weighted = sample * note.gain * 0.52
        left[i] += Float(weighted * gainL)
        right[i] += Float(weighted * gainR)
      }
    }

    // Gentle fade-out tail on the last 12ms so buffer release is completely seamless.
    let tail = min(Int(sampleRate * 0.012), Int(frameCount))
    if tail > 0 {
      for k in 0..<tail {
        let idx = Int(frameCount) - tail + k
        let fade = Float(cos(Double(k) / Double(tail) * Double.pi * 0.5))
        left[idx] *= fade
        right[idx] *= fade
      }
    }

    return buffer
  }
}
