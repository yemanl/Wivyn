import AppKit
import SwiftUI
import WebKit

/// In-memory cache for decoded local/base64 raster icons so Settings lists scroll at 120fps.
@MainActor
private final class BrandIconCache {
  static let shared = BrandIconCache()
  private let cache = NSCache<NSString, NSImage>()

  private init() {
    cache.countLimit = 128
  }

  func image(for key: String) -> NSImage? {
    cache.object(forKey: key as NSString)
  }

  func store(_ image: NSImage, for key: String) {
    cache.setObject(image, forKey: key as NSString)
  }
}

/// Renders an official plugin or MCP brand icon (local raster file, local SVG, data URI, or HTTPS URL)
/// inside a crisp Linear-style rounded container, falling back to a refined monogram/symbol badge.
struct BrandIconView: View {
  let icon: String?
  let title: String
  var fallbackSymbol: String = "puzzlepiece.extension"
  var size: CGFloat = 28

  private var cornerRadius: CGFloat { max(6, size * 0.24) }
  private var innerPadding: CGFloat { max(3, size * 0.14) }

  var body: some View {
    ZStack {
      RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        .fill(Palette.paper)
      iconContent
        .frame(width: size - innerPadding * 2, height: size - innerPadding * 2)
    }
    .frame(width: size, height: size)
    .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        .strokeBorder(Palette.line, lineWidth: 0.5)
    )
  }

  @ViewBuilder
  private var iconContent: some View {
    if let raw = icon?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
      if raw.hasPrefix("https://") || raw.hasPrefix("http://"), let url = URL(string: raw) {
        AsyncImage(url: url) { phase in
          switch phase {
          case .success(let img):
            img.resizable().interpolation(.high).aspectRatio(contentMode: .fit)
          default:
            fallbackView
          }
        }
      } else if raw.hasPrefix("data:image/svg+xml") {
        if let svg = decodeDataUriSvg(raw) {
          SvgIconView(svgMarkup: svg)
        } else {
          fallbackView
        }
      } else if raw.hasPrefix("data:image/"), let img = loadDataUriRaster(raw) {
        Image(nsImage: img).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
      } else if raw.lowercased().hasSuffix(".svg") {
        let path = normalizedLocalPath(raw)
        if let svg = try? String(contentsOfFile: path, encoding: .utf8) {
          SvgIconView(svgMarkup: svg)
        } else {
          fallbackView
        }
      } else if let img = loadLocalRaster(raw) {
        Image(nsImage: img).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
      } else {
        fallbackView
      }
    } else {
      fallbackView
    }
  }

  private var fallbackView: some View {
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    return Group {
      if let first = trimmed.first, first.isLetter || first.isNumber {
        Text(String(first).uppercased())
          .font(Typeface.ui(max(10, size * 0.44), weight: .semibold, design: .rounded))
          .foregroundStyle(Palette.wisteriaInk)
      } else {
        Image(systemName: fallbackSymbol)
          .font(Typeface.icon(max(10, size * 0.44), weight: .medium))
          .foregroundStyle(Palette.ink3)
      }
    }
  }

  private func normalizedLocalPath(_ raw: String) -> String {
    if raw.hasPrefix("file://"), let url = URL(string: raw) {
      return url.path
    }
    return (raw as NSString).expandingTildeInPath
  }

  private func loadLocalRaster(_ raw: String) -> NSImage? {
    let path = normalizedLocalPath(raw)
    if let cached = BrandIconCache.shared.image(for: path) { return cached }
    guard let img = NSImage(contentsOfFile: path), img.isValid else { return nil }
    BrandIconCache.shared.store(img, for: path)
    return img
  }

  private func loadDataUriRaster(_ raw: String) -> NSImage? {
    if let cached = BrandIconCache.shared.image(for: raw) { return cached }
    guard let comma = raw.firstIndex(of: ",") else { return nil }
    let header = raw[..<comma]
    let payload = String(raw[raw.index(after: comma)...])
    guard header.contains(";base64"), let data = Data(base64Encoded: payload, options: .ignoreUnknownCharacters),
      let img = NSImage(data: data), img.isValid else { return nil }
    BrandIconCache.shared.store(img, for: raw)
    return img
  }

  private func decodeDataUriSvg(_ raw: String) -> String? {
    guard let comma = raw.firstIndex(of: ",") else { return nil }
    let header = raw[..<comma]
    let payload = String(raw[raw.index(after: comma)...])
    if header.contains(";base64") {
      guard let data = Data(base64Encoded: payload, options: .ignoreUnknownCharacters) else { return nil }
      return String(data: data, encoding: .utf8)
    }
    return payload.removingPercentEncoding ?? payload
  }
}

/// Non-interactive WKWebView that lets pointer clicks pass through to enclosing SwiftUI buttons.
private final class NonInteractiveSvgWebView: WKWebView {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

/// Lightweight non-interactive SVG renderer via WKWebView so official SVG plugin logos render crisply.
private struct SvgIconView: NSViewRepresentable {
  let svgMarkup: String

  final class Coordinator {
    var lastMarkup: String?
  }

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeNSView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    let webView = NonInteractiveSvgWebView(frame: .zero, configuration: config)
    webView.setValue(false, forKey: "drawsBackground")
    return webView
  }

  func updateNSView(_ webView: WKWebView, context: Context) {
    guard context.coordinator.lastMarkup != svgMarkup else { return }
    context.coordinator.lastMarkup = svgMarkup
    let html = """
    <!doctype html>
    <html>
    <head>
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <style>
        html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: transparent; overflow: hidden; display: flex; align-items: center; justify-content: center; }
        svg { width: 100%; height: 100%; display: block; object-fit: contain; }
      </style>
    </head>
    <body>\(svgMarkup)</body>
    </html>
    """
    webView.loadHTMLString(html, baseURL: nil)
  }
}
