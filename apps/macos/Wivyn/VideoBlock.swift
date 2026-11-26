import AppKit
import SwiftUI
import WivynKit

/// Inline Markdown video block rendered inside a Wivyn reply: native `AVPlayerLayer`, first-frame poster,
/// frosted floating HUD, magnetic elastic scrubber, and seamless lightbox handoff.
struct VideoBlock: View {
  let title: String
  let url: URL
  var measuring: Bool = false
  var onLayoutChange: (() -> Void)? = nil

  @State private var probe: VideoProbe?
  @State private var failed = false
  @State private var controller: VideoPlaybackController
  @State private var cardHovered = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private static let maxHeight: CGFloat = 380

  init(title: String, url: URL, measuring: Bool = false, onLayoutChange: (() -> Void)? = nil) {
    self.title = title
    self.url = url
    self.measuring = measuring
    self.onLayoutChange = onLayoutChange
    let cached = VideoAssetCache.shared.cached(for: url)
    _probe = State(initialValue: cached)
    _controller = State(initialValue: VideoPlaybackController(url: url, initialDuration: cached?.duration ?? 0))
  }

  private var preferredSize: CGSize {
    let resolved = probe ?? VideoAssetCache.shared.cached(for: url)
    guard let source = resolved?.naturalSize, source.width > 0, source.height > 0 else {
      return CGSize(width: 520, height: 325)
    }
    let maxW = Metrics.column
    let maxH = Self.maxHeight
    let scale = min(maxW / source.width, maxH / source.height)
    let naturalFittedW = source.width * min(1, scale)
    let naturalFittedH = source.height * min(1, scale)
    let minW: CGFloat = 320
    if naturalFittedW < minW {
      let boost = min(maxW / source.width, maxH / source.height)
      let w = min(maxW, max(minW, source.width * min(boost, minW / naturalFittedW)))
      let h = min(maxH, max(180, w * (source.height / source.width)))
      return CGSize(width: w, height: h)
    }
    return CGSize(width: max(240, naturalFittedW), height: max(160, naturalFittedH))
  }

  var body: some View {
    HStack(spacing: 0) {
      if measuring {
        let size = preferredSize
        Color.clear.frame(width: size.width, height: size.height)
      } else {
        content
      }
      Spacer(minLength: 0)
    }
    .task(id: url) {
      guard !measuring else { return }
      if let hit = VideoAssetCache.shared.cached(for: url) {
        probe = hit
        controller.syncDuration(hit.duration)
        failed = false
        return
      }
      failed = false
      if let loaded = await VideoAssetCache.shared.load(url: url) {
        probe = loaded
        controller.syncDuration(loaded.duration)
        onLayoutChange?()
      } else {
        failed = true
        onLayoutChange?()
      }
    }
    .onDisappear {
      guard !measuring else { return }
      controller.teardown()
    }
  }

  @ViewBuilder
  private var content: some View {
    if let probe {
      let fitted = preferredSize
      VideoStageView(
        controller: controller,
        poster: probe.poster,
        title: title,
        cornerRadius: Metrics.radius,
        isLightbox: false,
        onToggleLightbox: openLightbox
      )
      .frame(width: fitted.width, height: fitted.height)
      .clipShape(.rect(cornerRadius: Metrics.radius))
      .overlay(
        RoundedRectangle(cornerRadius: Metrics.radius)
          .strokeBorder(cardHovered ? Palette.line2 : Palette.line, lineWidth: 0.5)
      )
      .shadow(
        color: Palette.shadow.opacity(cardHovered ? 0.16 : 0.08),
        radius: cardHovered ? 16 : 8,
        y: cardHovered ? 6 : 3
      )
      .scrollSafeHover { cardHovered = $0 }
      .animation(cardHovered ? Motion.hoverIn : Motion.hoverOut, value: cardHovered)
      .contextMenu { contextMenu }
      .accessibilityElement(children: .contain)
      .accessibilityLabel(title.isEmpty ? "视频演示" : title)
      .accessibilityIdentifier("prose.video")
    } else if failed {
      failedCard
    } else {
      loadingCard
    }
  }

  private func openLightbox() {
    let wasPlaying = controller.isPlaying
    let time = controller.currentTime
    let muted = controller.isMuted
    let rate = controller.rate
    controller.pause()
    VideoLightbox.shared.open(
      url: url,
      title: title,
      probe: probe,
      startTime: time,
      isMuted: muted,
      rate: rate,
      autoplay: wasPlaying
    ) { returnTime, returnMuted, returnRate, stillPlaying in
      controller.syncState(time: returnTime, isMuted: returnMuted, rate: returnRate, resumePlaying: stillPlaying)
    }
  }

  private var loadingCard: some View {
    let size = preferredSize
    return ZStack {
      Palette.well
      if !reduceMotion {
        VideoMistSheen()
      }
      VStack(spacing: 8) {
        Spinner(size: 14)
        Text(title.isEmpty ? "正在准备视频…" : title)
          .font(.system(size: Metrics.label, weight: .medium))
          .foregroundStyle(Palette.ink3)
          .lineLimit(1)
      }
      .padding(16)
    }
    .frame(width: size.width, height: size.height)
    .clipShape(.rect(cornerRadius: Metrics.radius))
    .overlay(
      RoundedRectangle(cornerRadius: Metrics.radius)
        .strokeBorder(Palette.line, lineWidth: 0.5)
    )
    .accessibilityIdentifier("prose.video.loading")
  }

  private var failedCard: some View {
    HStack(spacing: 10) {
      Image(systemName: "film.stack")
        .font(Typeface.ui(14, weight: .medium))
        .foregroundStyle(Palette.ink3)
        .frame(width: 28, height: 28)
        .background(Palette.surface, in: .rect(cornerRadius: 7))
      VStack(alignment: .leading, spacing: 2) {
        Text(title.isEmpty ? "无法加载视频" : title)
          .font(.system(size: Metrics.label, weight: .medium))
          .foregroundStyle(Palette.ink2)
          .lineLimit(1)
        Text(url.isFileURL ? url.path(percentEncoded: false) : url.absoluteString)
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.ink4)
          .lineLimit(1)
          .truncationMode(.middle)
      }
      Spacer(minLength: 8)
      Button {
        ImageCache.revealOrOpen(url)
      } label: {
        Text(url.isFileURL ? "访达" : "打开")
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.horizontal, 10)
          .frame(minWidth: 44, minHeight: 26)
          .contentShape(.rect)
      }
      .buttonStyle(.plain)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .frame(maxWidth: 440)
    .background(Palette.well, in: .rect(cornerRadius: Metrics.smallRadius))
    .overlay(
      RoundedRectangle(cornerRadius: Metrics.smallRadius)
        .strokeBorder(Palette.line, lineWidth: 0.5)
    )
    .accessibilityIdentifier("prose.video.failed")
  }

  @ViewBuilder
  private var contextMenu: some View {
    Button(controller.isPlaying ? "暂停" : "播放", systemImage: controller.isPlaying ? "pause.fill" : "play.fill") {
      controller.togglePlayPause()
    }
    Button("放大查看", systemImage: "arrow.up.left.and.arrow.down.right") {
      openLightbox()
    }
    if url.isFileURL {
      Button("在系统播放器打开", systemImage: "play.rectangle") {
        NSWorkspace.shared.open(url)
      }
    }
    Divider()
    Button(url.isFileURL ? "复制路径" : "复制视频链接", systemImage: "link") {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(
        url.isFileURL ? url.path(percentEncoded: false) : url.absoluteString,
        forType: .string
      )
    }
    Button(url.isFileURL ? "在访达中显示" : "在浏览器中打开", systemImage: url.isFileURL ? "folder" : "safari") {
      ImageCache.revealOrOpen(url)
    }
  }
}

