import AppKit
import SwiftUI

/// Floating native video lightbox panel with keyboard controls (`Space`, `←/→`, `M`, `Esc`) and playback handoff.
@MainActor final class VideoLightbox: NSObject, NSWindowDelegate {
  static let shared = VideoLightbox()

  private var panel: VideoLightboxPanel?
  private var activeController: VideoPlaybackController?
  private var onDismissSync: (@MainActor (Double, Bool, Float, Bool) -> Void)?

  func open(
    url: URL,
    title: String?,
    probe: VideoProbe?,
    startTime: Double,
    isMuted: Bool,
    rate: Float,
    autoplay: Bool,
    onDismiss: @escaping @MainActor (Double, Bool, Float, Bool) -> Void
  ) {
    closeActive()

    let label = (title?.isEmpty == false ? title : nil)
      ?? (url.isFileURL ? url.lastPathComponent : (url.host() ?? "视频播放"))
    let controller = VideoPlaybackController(url: url, initialDuration: probe?.duration ?? 0)
    controller.syncState(time: startTime, isMuted: isMuted, rate: rate, resumePlaying: autoplay)
    activeController = controller
    onDismissSync = onDismiss

    let aspect: CGFloat = if let size = probe?.naturalSize, size.height > 0 { size.width / size.height } else { 16.0 / 9.0 }
    let content = VideoLightboxContent(
      url: url,
      title: label,
      poster: probe?.poster,
      aspectRatio: aspect,
      controller: controller,
      onClose: { [weak self] in self?.panel?.close() }
    )
    let host = NSHostingView(rootView: content)

    let screenFrame = (NSApp.keyWindow?.screen ?? NSScreen.main)?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1200, height: 800)
    // Account accurately for horizontal stage padding (36), top titlebar inset (34), bottom padding (14), and footer (46).
    let chromeW: CGFloat = 36
    let chromeH: CGFloat = 34 + 14 + 46
    let maxW = min(980, screenFrame.width * 0.78)
    let maxH = min(720, screenFrame.height * 0.80)
    let stageW = min(maxW - chromeW, (maxH - chromeH) * aspect)
    let stageH = stageW / max(aspect, 0.4)
    let defaultSize = NSSize(width: max(540, ceil(stageW + chromeW)), height: max(380, ceil(stageH + chromeH)))

    let window = VideoLightboxPanel(
      contentRect: NSRect(origin: .zero, size: defaultSize),
      styleMask: [.titled, .closable, .resizable, .fullSizeContentView],
      backing: .buffered,
      defer: false
    )
    window.controller = controller
    window.title = label
    window.setAccessibilityIdentifier("videoLightbox.window")
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.isMovableByWindowBackground = true
    window.isReleasedWhenClosed = false
    window.minSize = NSSize(width: 460, height: 340)
    window.backgroundColor = NSColor(Palette.canvas)
    window.contentView = host
    window.delegate = self
    window.center()
    window.makeKeyAndOrderFront(nil)
    panel = window
  }

  func windowWillClose(_ notification: Notification) {
    guard (notification.object as? NSWindow) === panel else { return }
    finalizeClose()
  }

  private func closeActive() {
    panel?.close()
    finalizeClose()
  }

  private func finalizeClose() {
    if let controller = activeController {
      let time = controller.currentTime
      let muted = controller.isMuted
      let rate = controller.rate
      let playing = controller.isPlaying
      let sync = onDismissSync
      activeController = nil
      onDismissSync = nil
      controller.teardown()
      sync?(time, muted, rate, playing)
    }
    panel = nil
  }
}

private final class VideoLightboxPanel: NSWindow {
  weak var controller: VideoPlaybackController?

  override func cancelOperation(_ sender: Any?) {
    close()
  }

  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 49: // Space
      Task { @MainActor [weak self] in self?.controller?.togglePlayPause() }
    case 123: // Left arrow
      Task { @MainActor [weak self] in self?.controller?.skip(by: -5) }
    case 124: // Right arrow
      Task { @MainActor [weak self] in self?.controller?.skip(by: 5) }
    case 46: // M
      Task { @MainActor [weak self] in self?.controller?.toggleMute() }
    default:
      super.keyDown(with: event)
    }
  }
}

private struct VideoLightboxContent: View {
  let url: URL
  let title: String
  let poster: NSImage?
  let aspectRatio: CGFloat
  let controller: VideoPlaybackController
  let onClose: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      ZStack {
        Palette.canvas
        VideoStageView(
          controller: controller,
          poster: poster,
          title: "",
          cornerRadius: Metrics.smallRadius,
          isLightbox: true,
          onToggleLightbox: onClose
        )
        .aspectRatio(aspectRatio, contentMode: .fit)
        .overlay(
          RoundedRectangle(cornerRadius: Metrics.smallRadius)
            .strokeBorder(Palette.line, lineWidth: 0.5)
        )
        .shadow(color: Palette.shadow.opacity(0.16), radius: 16, y: 6)
        .padding(.horizontal, 18)
        .padding(.top, 34)
        .padding(.bottom, 14)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .ignoresSafeArea(.container, edges: .top)

      Divider().overlay(Palette.line)

      HStack(spacing: 10) {
        Text(title)
          .font(.system(size: Metrics.label, weight: .medium))
          .foregroundStyle(Palette.ink2)
          .lineLimit(1)
          .truncationMode(.middle)
        Spacer(minLength: 8)
        if url.isFileURL {
          Button {
            NSWorkspace.shared.open(url)
          } label: {
            WivynIconLabel(title: "在系统播放器打开", icon: .playCircle, size: 13)
              .font(.system(size: Metrics.label))
          }
          .buttonStyle(QuietButton())
          .accessibilityIdentifier("videoLightbox.openExternal")
        }
        Button {
          ImageCache.revealOrOpen(url)
        } label: {
          WivynIconLabel(title: url.isFileURL ? "在访达中显示" : "在浏览器中打开", icon: url.isFileURL ? .folder : .globe, size: 13)
            .font(.system(size: Metrics.label))
        }
        .buttonStyle(QuietButton())
        .accessibilityIdentifier("videoLightbox.reveal")
        Button("关闭", action: onClose)
          .buttonStyle(PrimaryButton())
          .keyboardShortcut(.cancelAction)
          .accessibilityIdentifier("videoLightbox.close")
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 10)
      .background(Palette.paper)
    }
  }
}
