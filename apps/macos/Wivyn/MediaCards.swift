import AppKit
import SwiftUI
import WivynKit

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
    .scrollSafeHover { hovered = $0 }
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
