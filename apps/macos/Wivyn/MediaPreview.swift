import AppKit
import ImageIO
import SwiftUI
import WivynKit

/// In-memory image loader & cache for local `file://` and remote `http(s)://` images rendered in transcripts.
@MainActor final class ImageCache {
  static let shared = ImageCache()

  private let cache = NSCache<NSURL, NSImage>()
  private var inflight: [URL: Task<NSImage?, Never>] = [:]
  private let session: URLSession

  private init() {
    cache.countLimit = 128
    let config = URLSessionConfiguration.default
    config.timeoutIntervalForRequest = 15
    config.timeoutIntervalForResource = 25
    config.httpAdditionalHeaders = [
      "User-Agent": "Wivyn/1.0 (macOS)",
      "Accept": "image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8,*/*;q=0.5",
    ]
    session = URLSession(configuration: config)
  }

  func cached(for url: URL) -> NSImage? {
    cache.object(forKey: url as NSURL)
  }

  /// Reads natural pixel dimensions of a local image without decoding the full bitmap, for instant layout sizing.
  nonisolated static func localPixelSize(for url: URL) -> CGSize? {
    guard url.isFileURL,
          let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = props[kCGImagePropertyPixelWidth] as? CGFloat,
          let height = props[kCGImagePropertyPixelHeight] as? CGFloat,
          width > 0, height > 0
    else { return nil }
    let orientation = props[kCGImagePropertyOrientation] as? UInt32 ?? 1
    // Orientations 5..8 swap width and height.
    if (5...8).contains(orientation) {
      return CGSize(width: height, height: width)
    }
    return CGSize(width: width, height: height)
  }

  func load(url: URL) async -> NSImage? {
    if let hit = cache.object(forKey: url as NSURL) { return hit }
    if let existing = inflight[url] { return await existing.value }

    let task = Task<NSImage?, Never> { [session] in
      if url.isFileURL {
        return await Task.detached(priority: .userInitiated) {
          NSImage(contentsOf: url)
        }.value
      }
      guard url.scheme?.lowercased() == "http" || url.scheme?.lowercased() == "https" else { return nil }
      do {
        let (data, response) = try await session.data(from: url)
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode),
              !data.isEmpty, data.count <= 24 * 1024 * 1024
        else { return nil }
        return await Task.detached(priority: .userInitiated) {
          NSImage(data: data)
        }.value
      } catch {
        return nil
      }
    }
    inflight[url] = task
    let image = await task.value
    inflight.removeValue(forKey: url)
    if let image {
      cache.setObject(image, forKey: url as NSURL)
    }
    return image
  }

  static func copyToPasteboard(_ image: NSImage) {
    let pb = NSPasteboard.general
    pb.clearContents()
    pb.writeObjects([image])
  }

  static func revealOrOpen(_ url: URL) {
    if url.isFileURL {
      NSWorkspace.shared.activateFileViewerSelecting([url])
    } else {
      NSWorkspace.shared.open(url)
    }
  }
}

/// Native floating lightbox window for inspecting any local or remote image from the transcript.
@MainActor final class MediaLightbox: NSObject, NSWindowDelegate {
  static let shared = MediaLightbox()

  private var panel: LightboxPanel?

  func open(url: URL, title: String? = nil, image: NSImage? = nil) {
    panel?.close()

    let label = (title?.isEmpty == false ? title : nil)
      ?? (url.isFileURL ? url.lastPathComponent : (url.host() ?? "图片预览"))
    let view = LightboxContent(url: url, title: label, initialImage: image ?? ImageCache.shared.cached(for: url)) { [weak self] in
      self?.panel?.close()
    }
    let host = NSHostingView(rootView: view)

    let screenFrame = (NSApp.keyWindow?.screen ?? NSScreen.main)?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1200, height: 800)
    let defaultSize = NSSize(
      width: min(860, screenFrame.width * 0.72),
      height: min(640, screenFrame.height * 0.74)
    )
    let window = LightboxPanel(
      contentRect: NSRect(origin: .zero, size: defaultSize),
      styleMask: [.titled, .closable, .resizable, .fullSizeContentView],
      backing: .buffered,
      defer: false
    )
    window.title = label
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.isMovableByWindowBackground = true
    window.isReleasedWhenClosed = false
    window.minSize = NSSize(width: 420, height: 320)
    window.backgroundColor = NSColor(Palette.canvas)
    window.contentView = host
    window.delegate = self
    window.center()
    window.makeKeyAndOrderFront(nil)
    panel = window
  }

  func windowWillClose(_ notification: Notification) {
    if (notification.object as? NSWindow) === panel {
      panel = nil
    }
  }
}

private final class LightboxPanel: NSPanel {
  override func cancelOperation(_ sender: Any?) {
    close()
  }
}

private struct LightboxContent: View {
  let url: URL
  let title: String
  let initialImage: NSImage?
  let onClose: () -> Void

  @State private var image: NSImage?
  @State private var loading = false
  @State private var copied = false

  var body: some View {
    VStack(spacing: 0) {
      ZStack {
        Palette.canvas
        if let image {
          Image(nsImage: image)
            .resizable()
            .aspectRatio(contentMode: .fit)
            .padding(20)
        } else if loading {
          Spinner(size: 16)
        } else {
          VStack(spacing: 8) {
            Image(systemName: "photo.badge.exclamationmark")
              .font(Typeface.ui(24))
              .foregroundStyle(Palette.ink3)
            Text("无法加载图片")
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink3)
          }
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)

      Divider().overlay(Palette.line)

      HStack(spacing: 10) {
        Text(title)
          .font(.system(size: Metrics.label, weight: .medium))
          .foregroundStyle(Palette.ink2)
          .lineLimit(1)
          .truncationMode(.middle)
        Spacer(minLength: 8)
        if let image {
          Button {
            ImageCache.copyToPasteboard(image)
            copied = true
            Task {
              try? await Task.sleep(for: .seconds(1.4))
              copied = false
            }
          } label: {
            Label(copied ? "已复制" : "复制图片", systemImage: copied ? "checkmark" : "doc.on.doc")
              .font(.system(size: Metrics.label))
          }
          .buttonStyle(QuietButton())
        }
        Button {
          ImageCache.revealOrOpen(url)
        } label: {
          Label(url.isFileURL ? "在访达中显示" : "在浏览器中打开", systemImage: url.isFileURL ? "folder" : "safari")
            .font(.system(size: Metrics.label))
        }
        .buttonStyle(QuietButton())
        Button("关闭", action: onClose)
          .buttonStyle(QuietButton())
          .keyboardShortcut(.cancelAction)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 10)
      .background(Palette.paper)
    }
    .task(id: url) {
      if let initialImage {
        image = initialImage
        return
      }
      loading = true
      image = await ImageCache.shared.load(url: url)
      loading = false
    }
  }
}

/// Inline Markdown image block rendered inside a Wivyn reply: supports local `file://` and remote `http(s)://` URLs.
struct ImageBlock: View {
  let alt: String
  let url: URL
  var onLayoutChange: (() -> Void)? = nil

  @State private var image: NSImage?
  @State private var failed = false
  @State private var hovered = false
  @State private var copied = false

  private static let maxHeight: CGFloat = 380

  /// Display size fitted to the reading column width while preserving aspect ratio.
  private var preferredSize: CGSize? {
    let pixelSize: CGSize? = if let image {
      image.size
    } else {
      ImageCache.localPixelSize(for: url)
    }
    guard let pixelSize, pixelSize.width > 0, pixelSize.height > 0 else { return nil }
    let maxW = Metrics.column
    let maxH = Self.maxHeight
    let scale = min(1, min(maxW / pixelSize.width, maxH / pixelSize.height))
    let w = max(80, pixelSize.width * scale)
    let h = max(60, pixelSize.height * scale)
    return CGSize(width: w, height: h)
  }

  var body: some View {
    HStack(spacing: 0) {
      content
      Spacer(minLength: 0)
    }
    .task(id: url) {
      if let hit = ImageCache.shared.cached(for: url) {
        image = hit
        failed = false
        return
      }
      failed = false
      let loaded = await ImageCache.shared.load(url: url)
      if let loaded {
        image = loaded
        onLayoutChange?()
      } else {
        failed = true
        onLayoutChange?()
      }
    }
  }

  @ViewBuilder
  private var content: some View {
    if let image {
      let fitted = preferredSize
      Image(nsImage: image)
        .resizable()
        .aspectRatio(contentMode: .fit)
        .frame(width: fitted?.width, height: fitted?.height)
        .frame(maxWidth: Metrics.column, maxHeight: Self.maxHeight, alignment: .leading)
        .clipShape(.rect(cornerRadius: Metrics.smallRadius))
        .overlay(
          RoundedRectangle(cornerRadius: Metrics.smallRadius)
            .strokeBorder(Palette.line, lineWidth: 0.5)
        )
        .overlay(alignment: .topTrailing) {
          if hovered {
            hoverBar(image: image)
              .padding(8)
              .transition(.opacity)
          }
        }
        .contentShape(.rect(cornerRadius: Metrics.smallRadius))
        .onTapGesture {
          MediaLightbox.shared.open(url: url, title: alt, image: image)
        }
        .onHover { hovered = $0 && !ScrollActivity.isScrolling }
        .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
        .contextMenu { contextMenu(image: image) }
        .accessibilityLabel(alt.isEmpty ? "图片" : alt)
        .accessibilityIdentifier("prose.image")
    } else if failed {
      failedCard
    } else {
      loadingCard
    }
  }

  private func hoverBar(image: NSImage) -> some View {
    HStack(spacing: 2) {
      barButton(symbol: copied ? "checkmark" : "doc.on.doc", help: copied ? "已复制" : "复制图片") {
        ImageCache.copyToPasteboard(image)
        copied = true
        Task {
          try? await Task.sleep(for: .seconds(1.4))
          copied = false
        }
      }
      barButton(
        symbol: url.isFileURL ? "folder" : "safari",
        help: url.isFileURL ? "在访达中显示" : "在浏览器中打开"
      ) {
        ImageCache.revealOrOpen(url)
      }
      barButton(symbol: "arrow.up.left.and.arrow.down.right", help: "查看大图") {
        MediaLightbox.shared.open(url: url, title: alt, image: image)
      }
    }
    .padding(3)
    .background(Palette.surface.opacity(0.92), in: .rect(cornerRadius: 7))
    .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.line, lineWidth: 0.5))
  }

  private func barButton(symbol: String, help: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(Typeface.ui(11, weight: .medium))
        .foregroundStyle(Palette.ink2)
        .frame(width: 24, height: 22)
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .help(help)
  }

  private var loadingCard: some View {
    let fitted = preferredSize
    return HStack(spacing: 8) {
      Spinner(size: 11)
      VStack(alignment: .leading, spacing: 2) {
        Text(alt.isEmpty ? "正在加载图片…" : alt)
          .font(.system(size: Metrics.label, weight: .medium))
          .foregroundStyle(Palette.ink2)
          .lineLimit(1)
        if let host = url.host(), !url.isFileURL {
          Text(host)
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink4)
            .lineLimit(1)
        }
      }
    }
    .padding(.horizontal, 14)
    .frame(width: fitted?.width ?? 260, height: fitted?.height ?? 140)
    .background(Palette.well, in: .rect(cornerRadius: Metrics.smallRadius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(Palette.line, lineWidth: 0.5))
  }

  private var failedCard: some View {
    HStack(spacing: 8) {
      Image(systemName: "photo.badge.exclamationmark")
        .font(Typeface.ui(13))
        .foregroundStyle(Palette.ink3)
      VStack(alignment: .leading, spacing: 2) {
        Text(alt.isEmpty ? "图片无法加载" : alt)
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
      }
      .buttonStyle(.plain)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 9)
    .frame(maxWidth: 420)
    .background(Palette.well, in: .rect(cornerRadius: Metrics.smallRadius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(Palette.line, lineWidth: 0.5))
  }

  @ViewBuilder
  private func contextMenu(image: NSImage) -> some View {
    Button("查看大图", systemImage: "arrow.up.left.and.arrow.down.right") {
      MediaLightbox.shared.open(url: url, title: alt, image: image)
    }
    Button("复制图片", systemImage: "doc.on.doc") {
      ImageCache.copyToPasteboard(image)
    }
    Button(url.isFileURL ? "复制路径" : "复制图片链接", systemImage: "link") {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(url.isFileURL ? url.path(percentEncoded: false) : url.absoluteString, forType: .string)
    }
    Divider()
    Button(url.isFileURL ? "在访达中显示" : "在浏览器中打开", systemImage: url.isFileURL ? "folder" : "safari") {
      ImageCache.revealOrOpen(url)
    }
  }
}

/// Atmospheric developing-canvas waiting card shown while an image generation MCP tool is running.
struct ImageGenerationCard: View {
  let step: Step
  @State private var startedAt = Date()
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var cardSize: CGSize {
    let baseWidth: CGFloat = 320
    guard let raw = step.imageAspectRatio else { return CGSize(width: baseWidth, height: 184) }
    let parts = raw.split(whereSeparator: { $0 == ":" || $0 == "x" || $0 == "X" || $0 == "×" })
      .compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
    if parts.count == 2, parts[0] > 0, parts[1] > 0 {
      let ratio = parts[0] / parts[1]
      if ratio >= 1 {
        let h = max(144, min(210, baseWidth / ratio))
        return CGSize(width: baseWidth, height: h)
      } else {
        let h: CGFloat = 220
        let w = max(168, min(baseWidth, h * ratio))
        return CGSize(width: w, height: h)
      }
    }
    return CGSize(width: baseWidth, height: 184)
  }

  var body: some View {
    let size = cardSize
    TimelineView(.periodic(from: startedAt, by: 1.0)) { context in
      let elapsed = max(0, Int(context.date.timeIntervalSince(startedAt)))
      ZStack {
        // Base developing-paper ground with subtle wisteria mist sheen
        Palette.well
        if !reduceMotion {
          CanvasMistSheen()
        }

        VStack(alignment: .leading, spacing: 0) {
          HStack(spacing: 7) {
            Image(systemName: "photo.artframe")
              .font(Typeface.ui(11.5, weight: .medium))
              .foregroundStyle(Palette.wisteriaInk)
            Text(step.isImageGenerationPoll ? "正在等待成图…" : "正在绘制图片…")
              .font(.system(size: Metrics.label, weight: .medium))
              .foregroundStyle(Palette.ink2)
            Spacer(minLength: 8)
            Text(elapsed > 0 ? "\(elapsed)s" : "刚刚")
              .font(.system(size: Metrics.meta, design: .monospaced))
              .foregroundStyle(Palette.ink4)
              .contentTransition(.numericText(value: Double(elapsed)))
          }

          Spacer(minLength: 10)

          if let prompt = step.imagePrompt {
            Text(prompt)
              .font(.system(size: Metrics.meta))
              .lineSpacing(3)
              .foregroundStyle(Palette.ink3)
              .lineLimit(3)
              .truncationMode(.tail)
          } else {
            Text("图像生成通常需要十到三十秒，完成后会自动展示在这里。")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink4)
              .lineLimit(2)
          }
        }
        .padding(14)
      }
      .frame(width: size.width, height: size.height)
      .clipShape(.rect(cornerRadius: Metrics.radius))
      .overlay(
        RoundedRectangle(cornerRadius: Metrics.radius)
          .strokeBorder(Palette.petal.opacity(0.45), lineWidth: 0.75)
      )
    }
    .onAppear { startedAt = Date() }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("trace.imageGeneration")
  }
}

/// Slow wisteria-mist shimmer sweeping across the developing image canvas.
private struct CanvasMistSheen: View {
  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 60.0)) { timeline in
      let t = timeline.date.timeIntervalSinceReferenceDate
      let phase = (t.truncatingRemainder(dividingBy: 2.8)) / 2.8
      GeometryReader { proxy in
        let band = proxy.size.width * 0.72
        LinearGradient(
          colors: [
            .clear,
            Palette.wisteriaSoft.opacity(0.55),
            Palette.agentFlowSilver.opacity(0.30),
            Palette.wisteriaSoft.opacity(0.45),
            .clear,
          ],
          startPoint: .topLeading,
          endPoint: .bottomTrailing
        )
        .frame(width: band, height: proxy.size.height * 1.4)
        .offset(x: (proxy.size.width + band) * phase - band, y: -proxy.size.height * 0.2)
      }
    }
    .allowsHitTesting(false)
  }
}

/// Standalone image thumbnails rendered above an owner message:
/// single image preserves its exact aspect ratio with zero letterboxing; 2–3 form a horizontal strip; 4 form a 2×2 grid.
struct OwnerImageThumbnails: View {
  let paths: [String]

  var body: some View {
    if paths.count == 1, let first = paths.first {
      OwnerThumbnailTile(url: URL(filePath: first), style: .single)
    } else if paths.count == 4 {
      VStack(alignment: .trailing, spacing: 6) {
        HStack(spacing: 6) {
          OwnerThumbnailTile(url: URL(filePath: paths[0]), style: .grid(side: 104))
          OwnerThumbnailTile(url: URL(filePath: paths[1]), style: .grid(side: 104))
        }
        HStack(spacing: 6) {
          OwnerThumbnailTile(url: URL(filePath: paths[2]), style: .grid(side: 104))
          OwnerThumbnailTile(url: URL(filePath: paths[3]), style: .grid(side: 104))
        }
      }
    } else {
      let side: CGFloat = paths.count == 2 ? 104 : 88
      HStack(spacing: 6) {
        ForEach(Array(paths.enumerated()), id: \.offset) { _, path in
          OwnerThumbnailTile(url: URL(filePath: path), style: .grid(side: side))
        }
      }
    }
  }
}

private struct OwnerThumbnailTile: View {
  enum Style {
    case single
    case grid(side: CGFloat)
  }

  let url: URL
  let style: Style
  @State private var image: NSImage?
  @State private var hovered = false

  private var isSingle: Bool {
    if case .single = style { return true }
    return false
  }

  private var cornerRadius: CGFloat {
    isSingle ? Metrics.radius : Metrics.smallRadius
  }

  /// Exact fitted frame for a single image, plus whether an extreme aspect ratio hit the safety floor.
  private var singleLayout: (size: CGSize, clamped: Bool) {
    let pixel = image?.size ?? ImageCache.localPixelSize(for: url)
    guard let pixel, pixel.width > 0, pixel.height > 0 else {
      return (CGSize(width: 200, height: 132), false)
    }
    let maxW: CGFloat = 280
    let maxH: CGFloat = 220
    let scale = min(1, min(maxW / pixel.width, maxH / pixel.height))
    let rawW = pixel.width * scale
    let rawH = pixel.height * scale
    let clampedW = max(48, rawW)
    let clampedH = max(36, rawH)
    return (CGSize(width: clampedW, height: clampedH), clampedW != rawW || clampedH != rawH)
  }

  var body: some View {
    let layout: (size: CGSize, fill: Bool) = {
      switch style {
      case .single:
        let fit = singleLayout
        return (fit.size, fit.clamped)
      case .grid(let side):
        return (CGSize(width: side, height: side), true)
      }
    }()

    Group {
      if let image {
        Image(nsImage: image)
          .resizable()
          .aspectRatio(contentMode: layout.fill ? .fill : .fit)
          .frame(width: layout.size.width, height: layout.size.height)
          .clipped()
      } else {
        ZStack {
          Palette.surface
          Image(systemName: "photo")
            .font(Typeface.ui(14))
            .foregroundStyle(Palette.ink4)
        }
        .frame(width: layout.size.width, height: layout.size.height)
      }
    }
    .clipShape(.rect(cornerRadius: cornerRadius))
    .overlay(
      RoundedRectangle(cornerRadius: cornerRadius)
        .strokeBorder(hovered ? Palette.petal : Palette.line, lineWidth: hovered ? 1 : 0.5)
    )
    .contentShape(.rect(cornerRadius: cornerRadius))
    .onTapGesture {
      MediaLightbox.shared.open(url: url, title: url.lastPathComponent, image: image)
    }
    .onHover { hovered = $0 && !ScrollActivity.isScrolling }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .contextMenu {
      Button("查看大图", systemImage: "arrow.up.left.and.arrow.down.right") {
        MediaLightbox.shared.open(url: url, title: url.lastPathComponent, image: image)
      }
      if let image {
        Button("复制图片", systemImage: "doc.on.doc") {
          ImageCache.copyToPasteboard(image)
        }
      }
      Button("在访达中显示", systemImage: "folder") {
        ImageCache.revealOrOpen(url)
      }
    }
    .task(id: url) {
      if let hit = ImageCache.shared.cached(for: url) {
        image = hit
      } else {
        image = await ImageCache.shared.load(url: url)
      }
    }
    .accessibilityLabel("已发送的图片")
    .accessibilityIdentifier("transcript.owner.image")
  }
}
