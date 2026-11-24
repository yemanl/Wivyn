#if canImport(AppKit)
import AppKit
import SwiftMath

/// Rendered vector math formula with exact TeX baseline metrics so inline math aligns with CJK/Latin prose.
public struct RenderedMath: @unchecked Sendable {
  public let image: NSImage
  public let width: CGFloat
  public let ascent: CGFloat
  public let descent: CGFloat
  public let size: CGSize
}

/// Main-actor cached wrapper around `SwiftMath` that produces crisp vector `NSImage`s with baseline metrics.
@MainActor
public enum MathRenderer {
  private struct CacheKey: Hashable {
    let latex: String
    let fontSizeTenths: Int
    let display: Bool
    let colorKey: String
  }

  private static var cache: [CacheKey: RenderedMath] = [:]
  private static var failed: Set<String> = []
  private static let maxEntries = 256

  /// Renders LaTeX into a vector `NSImage` with TeX ascent/descent metrics, or returns `nil` when parsing fails.
  public static func render(
    _ latex: String,
    fontSize: CGFloat,
    display: Bool,
    color: NSColor
  ) -> RenderedMath? {
    let trimmed = latex.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    if failed.contains(trimmed) { return nil }

    let resolved = color.usingColorSpace(.sRGB) ?? color
    let colorKey = String(
      format: "%.3f,%.3f,%.3f,%.3f",
      resolved.redComponent,
      resolved.greenComponent,
      resolved.blueComponent,
      resolved.alphaComponent
    )
    let key = CacheKey(
      latex: trimmed,
      fontSizeTenths: Int((fontSize * 10).rounded()),
      display: display,
      colorKey: colorKey
    )
    if let hit = cache[key] { return hit }

    var builder = MathImage(
      latex: trimmed,
      fontSize: fontSize,
      textColor: resolved,
      labelMode: display ? .display : .text,
      textAlignment: display ? .center : .left
    )
    builder.font = .latinModernFont
    let padX: CGFloat = display ? 4 : 1.5
    let padY: CGFloat = display ? 4 : 1.5
    builder.contentInsets = MTEdgeInsets(top: padY, left: padX, bottom: padY, right: padX)

    let (error, image, layout) = builder.asImage()
    guard error == nil, let image, let layout, image.size.width > 0, image.size.height > 0 else {
      if failed.count >= maxEntries { failed.removeAll(keepingCapacity: true) }
      failed.insert(trimmed)
      return nil
    }

    let rendered = RenderedMath(
      image: image,
      width: image.size.width,
      ascent: layout.ascent + padY,
      descent: layout.descent + padY,
      size: image.size
    )
    if cache.count >= maxEntries { cache.removeAll(keepingCapacity: true) }
    cache[key] = rendered
    return rendered
  }
}
#endif
