import AppKit
import SwiftUI
import WivynKit

/// Blocks to one attributed string. The reading sizes and the space between blocks are decided here.
@MainActor final class Typesetter {
  nonisolated static let quoteIndent: CGFloat = 14
  private static let size = Metrics.body
  private static let codeSize = Metrics.body - 1.5
  private static let headingSizes: [CGFloat] = [16.5, 15.0, 14.25]
  private static let headingLineSpacing: [CGFloat] = [6.0, 6.0, 5.5]
  private static let headingTracking: [CGFloat] = [-0.22, -0.10, 0]

  // Cached fonts & dynamic NSColors so inline runs never repeatedly bridge Color -> NSColor or invoke NSFontManager.
  private struct FontKey: Hashable {
    let sizeTenths: Int
    let weightRaw: CGFloat
    let code: Bool
    let italic: Bool
  }
  private static var fontCache: [FontKey: NSFont] = [:]
  private static let markerOrderedFont = NSFont.monospacedDigitSystemFont(ofSize: size - 0.5, weight: .medium)
  private static let markerBulletTopFont = NSFont.systemFont(ofSize: size, weight: .regular)
  private static let markerBulletSubFont = NSFont.systemFont(ofSize: size - 0.5, weight: .regular)
  private static let ruleFont = NSFont.systemFont(ofSize: 4)
  private static let nsInkBody = NSColor(Palette.inkBody)
  private static let nsInk2 = NSColor(Palette.ink2)
  private static let nsInk3 = NSColor(Palette.ink3)
  private static let nsInk4 = NSColor(Palette.ink4)
  private static let nsCodeInk = NSColor(Palette.codeInk)
  private static let nsWisteriaInk = NSColor(Palette.wisteriaInk)

  private static func cachedFont(size: CGFloat, weight: NSFont.Weight, code: Bool, italic: Bool) -> NSFont {
    let key = FontKey(sizeTenths: Int((size * 10).rounded()), weightRaw: weight.rawValue, code: code, italic: italic)
    if let hit = fontCache[key] { return hit }
    var font = code ? NSFont.monospacedSystemFont(ofSize: codeSize, weight: weight) : NSFont.systemFont(ofSize: size, weight: weight)
    if italic { font = NSFontManager.shared.convert(font, toHaveTrait: .italicFontMask) }
    fontCache[key] = font
    return font
  }

  private struct ParagraphStyleKey: Hashable {
    let indentTenths: Int
    let firstIndentTenths: Int
    let isQuote: Bool
    let spacingTenths: Int
    let lineSpacingTenths: Int
    let isRule: Bool
  }
  private static var styleCache: [ParagraphStyleKey: NSParagraphStyle] = [:]

  private static func cachedParagraphStyle(
    indent: CGFloat,
    firstLineHeadIndent: CGFloat,
    isQuote: Bool,
    spacing: CGFloat,
    lineSpacing: CGFloat,
    isRule: Bool
  ) -> NSParagraphStyle {
    let key = ParagraphStyleKey(
      indentTenths: Int((indent * 10).rounded()),
      firstIndentTenths: Int((firstLineHeadIndent * 10).rounded()),
      isQuote: isQuote,
      spacingTenths: Int((spacing * 10).rounded()),
      lineSpacingTenths: Int((lineSpacing * 10).rounded()),
      isRule: isRule
    )
    if let hit = styleCache[key] { return hit }
    let style = NSMutableParagraphStyle()
    style.headIndent = indent
    style.firstLineHeadIndent = firstLineHeadIndent
    if isQuote { style.tailIndent = -10 }
    style.tabStops = [NSTextTab(textAlignment: .right, location: indent - 7), NSTextTab(textAlignment: .left, location: indent)]
    style.paragraphSpacing = spacing
    if isRule {
      style.minimumLineHeight = 9
      style.maximumLineHeight = 9
    } else if lineSpacing > 0 {
      style.lineSpacing = lineSpacing
    }
    styleCache[key] = style
    return style
  }

  private struct BlockCacheKey: Equatable {
    let block: MarkdownBlock
    let prevQuote: Int
    let nextQuote: Int
    let hasNext: Bool
    let spacing: CGFloat
    let appearanceName: String
  }

  struct TailUpdate {
    /// UTF-16 length of the leading blocks whose cached rendering is byte-for-byte identical to the previous pass.
    let unchangedPrefixUTF16: Int
    /// Attributed string covering only the suffix starting at `unchangedPrefixUTF16`.
    let tail: NSAttributedString
    /// Total UTF-16 length of the complete rendered document (`unchangedPrefixUTF16 + tail.length`).
    let totalLength: Int
  }

  private var attachments: [Int: BlockAttachment] = [:]
  private var blockCache: [(key: BlockCacheKey, rendered: NSAttributedString)] = []
  private var lastTotalUTF16: Int = 0
  /// Attachments kept from the last pass whose content changed in this one.
  private(set) var grown: [BlockAttachment] = []

  func set(_ blocks: [MarkdownBlock], appearance: NSAppearance? = nil) -> NSAttributedString {
    setIncremental(blocks, appearance: appearance, storageLength: -1).tail
  }

  /// Renders only the changed suffix when `storageLength` matches the previous full render length,
  /// avoiding O(N) copying of all settled paragraphs on every streaming tick.
  func setIncremental(
    _ blocks: [MarkdownBlock],
    appearance: NSAppearance? = nil,
    storageLength: Int
  ) -> TailUpdate {
    grown = []
    let appearanceName = appearance?.name.rawValue ?? ""
    var nextCache: [(key: BlockCacheKey, rendered: NSAttributedString)] = []
    nextCache.reserveCapacity(blocks.count)
    let canSkipPrefix = storageLength >= 0 && storageLength == lastTotalUTF16
    var prefixStillMatching = canSkipPrefix
    var unchangedPrefixUTF16 = 0
    let out = NSMutableAttributedString()
    for (index, block) in blocks.enumerated() {
      let prev = index > 0 ? blocks[index - 1] : nil
      let next = index + 1 < blocks.count ? blocks[index + 1] : nil
      let spacing = gap(block, next)
      let key = BlockCacheKey(
        block: block,
        prevQuote: prev?.quote ?? 0,
        nextQuote: next?.quote ?? 0,
        hasNext: next != nil,
        spacing: spacing,
        appearanceName: appearanceName
      )
      if index < blockCache.count && blockCache[index].key == key {
        let cached = blockCache[index]
        nextCache.append(cached)
        if prefixStillMatching {
          unchangedPrefixUTF16 += cached.rendered.length
        } else {
          out.append(cached.rendered)
        }
        continue
      }
      prefixStillMatching = false

      let piece = self.piece(block, at: index, appearance: appearance)

      let levels = block.list.map { $0.ordered ? 24.0 : 20.0 }
      let indent = CGFloat(block.quote) * Typesetter.quoteIndent + levels.reduce(0, +)
      let firstIndent = block.leadsItem ? indent - (levels.last ?? 0) : indent
      let lineSpacing: CGFloat
      let isRule: Bool
      switch block.kind {
      case .paragraph:
        lineSpacing = Prose.readingLineSpacing
        isRule = false
      case .heading(let level, _):
        lineSpacing = Typesetter.headingLineSpacing[min(max(level, 1), 4) - 1, default: Prose.readingLineSpacing]
        isRule = false
      case .rule:
        lineSpacing = 0
        isRule = true
      case .code, .table, .image, .video, .math:
        lineSpacing = 0
        isRule = false
      }
      let style = Typesetter.cachedParagraphStyle(
        indent: indent,
        firstLineHeadIndent: firstIndent,
        isQuote: block.quote > 0,
        spacing: spacing,
        lineSpacing: lineSpacing,
        isRule: isRule
      )
      var attributes: [NSAttributedString.Key: Any] = [.paragraphStyle: style]
      if block.quote > 0 {
        attributes[.proseQuote] = (1...block.quote).map { depth in
          ProseQuoteLevel(starts: (prev?.quote ?? 0) < depth, continues: depth <= (next?.quote ?? 0))
        }
      }
      piece.addAttributes(attributes, range: NSRange(0..<piece.length))
      if next != nil { piece.append(NSAttributedString(string: "\n", attributes: [.paragraphStyle: style])) }
      let rendered = NSAttributedString(attributedString: piece)
      nextCache.append((key: key, rendered: rendered))
      out.append(rendered)
    }
    blockCache = nextCache
    attachments = attachments.filter { $0.key < blocks.count }
    let totalLength = unchangedPrefixUTF16 + out.length
    lastTotalUTF16 = totalLength
    return TailUpdate(unchangedPrefixUTF16: unchangedPrefixUTF16, tail: out, totalLength: totalLength)
  }

  private func gap(_ block: MarkdownBlock, _ next: MarkdownBlock?) -> CGFloat {
    guard let next else { return 0 }
    switch (block.kind, next.kind) {
    case (_, .heading(let level, _)): return level == 1 ? 30 : level == 2 ? 26 : 22
    case (.heading(let level, _), _): return level == 1 ? 14 : level == 2 ? 13 : 12
    case (.video, _): return 12
    case (.code, _), (_, .code), (.table, _), (_, .table), (.image, _), (_, .image), (_, .video), (.math, _), (_, .math), (.rule, _), (_, .rule): return 20
    default:
      if (block.quote == 0) != (next.quote == 0) { return 20 }
      if block.quote > 0 && next.quote > 0 { return 14 }
      if block.list.isEmpty || next.list.isEmpty { return 20 }
      // Returning from a nested sub-list to a higher-level bullet starts a new section: give it clear separation.
      if block.list.count > next.list.count { return 18 }
      // Stepping from a parent bullet into its first child stays tightly grouped.
      if block.list.count < next.list.count { return 10 }
      return block.list.count == 1 ? 15 : 14
    }
  }

  private func piece(_ block: MarkdownBlock, at index: Int, appearance: NSAppearance?) -> NSMutableAttributedString {
    let out = NSMutableAttributedString()
    if block.leadsItem, let item = block.list.last {
      let marker: String
      let markerFont: NSFont
      if item.ordered {
        marker = "\(item.ordinal)."
        markerFont = Typesetter.markerOrderedFont
      } else {
        let depth = block.list.count
        marker = depth == 1 ? "•" : depth == 2 ? "◦" : "–"
        markerFont = depth == 1 ? Typesetter.markerBulletTopFont : Typesetter.markerBulletSubFont
      }
      let markerInk = Typesetter.nsInk3
      out.append(NSAttributedString(string: "\t\(marker)\t", attributes: [
        .font: markerFont,
        .foregroundColor: markerInk,
        .proseInk: markerInk,
      ]))
    }
    switch block.kind {
    case .paragraph(let text):
      out.append(inline(text, size: Typesetter.size, weight: .regular, tracking: Metrics.bodyTracking, color: block.quote > 0 ? Palette.ink2 : Palette.inkBody, strongColor: block.quote > 0 ? Palette.ink2 : Palette.inkBody, appearance: appearance))
    case .heading(let level, let text):
      let idx = min(max(level, 1), 4) - 1
      let size = Typesetter.headingSizes[idx, default: Typesetter.size]
      let tracking = Typesetter.headingTracking[idx, default: 0]
      out.append(inline(text, size: size, weight: .semibold, tracking: tracking, color: Palette.inkBody, strongColor: Palette.inkBody, appearance: appearance))
    case .rule:
      out.append(NSAttributedString(string: " ", attributes: [.proseRule: true, .font: Typesetter.ruleFont]))
    case .code(let language, let text):
      out.append(attachment(.code(language: language, text: text), at: index))
    case .table(let table):
      out.append(attachment(.table(table), at: index))
    case .image(let alt, let url):
      out.append(attachment(.image(alt: alt, url: url), at: index))
    case .video(let title, let url):
      out.append(attachment(.video(title: title, url: url), at: index))
    case .math(let latex):
      out.append(attachment(.math(latex), at: index))
    }
    return out
  }

  /// A block still being written keeps its attachment, so its view is not rebuilt on every word.
  private func attachment(_ content: BlockModel.Content, at index: Int) -> NSAttributedString {
    if let kept = attachments[index], kept.model.content.sameKind(as: content) {
      if kept.model.content != content {
        kept.model.content = content
        grown.append(kept)
      }
      return NSAttributedString(attachment: kept)
    }
    let made = BlockAttachment(model: BlockModel(content: content))
    attachments[index] = made
    return NSAttributedString(attachment: made)
  }

  private static func codeEdgeGap(adjacentTo ch: unichar) -> CGFloat {
    // Space/tab already provides horizontal separation; only add a hairline so chip border clears the previous glyph.
    if ch == 0x20 || ch == 0x09 || ch == 0x0A || ch == 0x2028 { return Prose.chipSpaceGap }
    // CJK full-width punctuation carries its own built-in whitespace.
    if (0x3000...0x303F).contains(ch) || (0xFF00...0xFFEF).contains(ch)
      || ch == 0x2014 || ch == 0x2026 || ch == 0x201C || ch == 0x201D || ch == 0x2018 || ch == 0x2019 {
      return Prose.chipPunctuationGap
    }
    return Prose.chipGap
  }

  private func inline(_ text: AttributedString, size: CGFloat, weight: NSFont.Weight, tracking: CGFloat, color: Color, strongColor: Color, appearance: NSAppearance?) -> NSAttributedString {
    let out = NSMutableAttributedString()
    var hasInlineCode = false
    let baseInk = (color == Palette.ink2) ? Typesetter.nsInk2 : Typesetter.nsInkBody
    let strongInk = (strongColor == Palette.ink2) ? Typesetter.nsInk2 : Typesetter.nsInkBody
    for run in text.runs {
      let intent = run.inlinePresentationIntent ?? []
      let strong = intent.contains(.stronglyEmphasized)

      if let latex = run.inlineMath {
        let resolvedColor: Color = intent.contains(.strikethrough) ? Palette.ink3 : run.link != nil ? Palette.wisteriaInk : strong ? strongColor : color
        out.append(InlineMathAttachment.attributed(
          latex: latex, fontSize: size, codeSize: Typesetter.codeSize, lift: 0,
          color: resolvedColor, link: run.link, appearance: appearance
        ))
        continue
      }

      let code = intent.contains(.code)
      if code { hasInlineCode = true }
      let resolvedWeight: NSFont.Weight = strong ? (weight == .semibold ? .bold : .semibold) : weight
      let font = Typesetter.cachedFont(size: size, weight: resolvedWeight, code: code, italic: intent.contains(.emphasized))
      let ink: NSColor = intent.contains(.strikethrough)
        ? Typesetter.nsInk3
        : run.link != nil ? Typesetter.nsWisteriaInk
        : code ? Typesetter.nsCodeInk
        : strong ? strongInk : baseInk
      var attributes: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: ink,
        .proseInk: ink,
        .kern: code ? 0 : tracking,
      ]
      if code { attributes[.proseCode] = true }
      if intent.contains(.strikethrough) {
        attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        attributes[.strikethroughColor] = Typesetter.nsInk4
      }
      if let link = run.link { attributes[.link] = link }
      let string = intent.contains(.lineBreak) ? "\u{2028}" : String(text[run.range].characters)
      out.append(NSAttributedString(string: string, attributes: attributes))
    }

    if hasInlineCode {
      // Room for the code chip: adaptive kerning so spaces don't double-gap while CJK stays clear.
      let ns = out.string as NSString
      out.enumerateAttribute(.proseCode, in: NSRange(0..<out.length)) { value, range, _ in
        guard value != nil, range.length > 0 else { return }
        let endIdx = NSMaxRange(range)
        if endIdx < ns.length {
          let afterGap = Typesetter.codeEdgeGap(adjacentTo: ns.character(at: endIdx))
          out.addAttribute(.kern, value: afterGap, range: NSRange(location: endIdx - 1, length: 1))
        }
        if range.location > 0 {
          let beforeGap = Typesetter.codeEdgeGap(adjacentTo: ns.character(at: range.location - 1))
          out.addAttribute(.kern, value: beforeGap, range: NSRange(location: range.location - 1, length: 1))
        }
      }
    }
    return out
  }
}

private extension Array {
  subscript(index: Int, default fallback: Element) -> Element { indices.contains(index) ? self[index] : fallback }
}
