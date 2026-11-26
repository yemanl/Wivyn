import AppKit
import SwiftUI
import WivynKit

/// Blocks to one attributed string. The reading sizes and the space between blocks are decided here.
@MainActor final class Typesetter {
  nonisolated static let quoteIndent: CGFloat = 14
  private static let size = Metrics.body
  private static let codeSize = Metrics.body - 1.5
  private static let headingSizes: [CGFloat] = [15.5, 14.0, 13.25]
  private static let headingLineSpacing: [CGFloat] = [5.5, 5.5, 5.5]
  private static let headingTracking: [CGFloat] = [-0.20, -0.10, 0]

  private struct BlockCacheKey: Equatable {
    let block: MarkdownBlock
    let prevQuote: Int
    let nextQuote: Int
    let hasNext: Bool
    let spacing: CGFloat
    let appearanceName: String
  }

  private var attachments: [Int: BlockAttachment] = [:]
  private var blockCache: [(key: BlockCacheKey, rendered: NSAttributedString)] = []
  /// Attachments kept from the last pass whose content changed in this one.
  private(set) var grown: [BlockAttachment] = []

  func set(_ blocks: [MarkdownBlock], appearance: NSAppearance? = nil) -> NSAttributedString {
    grown = []
    let appearanceName = appearance?.name.rawValue ?? ""
    var nextCache: [(key: BlockCacheKey, rendered: NSAttributedString)] = []
    nextCache.reserveCapacity(blocks.count)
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
        out.append(cached.rendered)
        continue
      }

      let piece = self.piece(block, at: index, appearance: appearance)

      let levels = block.list.map { $0.ordered ? 24.0 : 20.0 }
      let indent = CGFloat(block.quote) * Typesetter.quoteIndent + levels.reduce(0, +)
      let style = NSMutableParagraphStyle()
      style.headIndent = indent
      style.firstLineHeadIndent = block.leadsItem ? indent - (levels.last ?? 0) : indent
      if block.quote > 0 { style.tailIndent = -10 }
      // The marker ends just before the text, so "9." and "10." share a right edge.
      style.tabStops = [NSTextTab(textAlignment: .right, location: indent - 7), NSTextTab(textAlignment: .left, location: indent)]
      style.paragraphSpacing = spacing
      switch block.kind {
      case .paragraph:
        style.lineSpacing = Prose.readingLineSpacing
      case .heading(let level, _):
        style.lineSpacing = Typesetter.headingLineSpacing[min(max(level, 1), 4) - 1, default: Prose.readingLineSpacing]
      case .rule:
        style.minimumLineHeight = 9
        style.maximumLineHeight = 9
      case .code, .table, .image, .video, .math: break
      }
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
    return out
  }

  private func gap(_ block: MarkdownBlock, _ next: MarkdownBlock?) -> CGFloat {
    guard let next else { return 0 }
    switch (block.kind, next.kind) {
    case (_, .heading(let level, _)): return level == 1 ? 24 : level == 2 ? 20 : 16
    case (.heading(let level, _), _): return level == 1 ? 11 : level == 2 ? 10 : 9
    case (.video, _): return 10
    case (.code, _), (_, .code), (.table, _), (_, .table), (.image, _), (_, .image), (_, .video), (.math, _), (_, .math), (.rule, _), (_, .rule): return 16
    default:
      if (block.quote == 0) != (next.quote == 0) { return 16 }
      if block.quote > 0 && next.quote > 0 { return 12 }
      if block.list.isEmpty || next.list.isEmpty { return 16 }
      // Returning from a nested sub-list to a higher-level bullet starts a new section: give it clear separation.
      if block.list.count > next.list.count { return 16 }
      // Stepping from a parent bullet into its first child stays tightly grouped.
      if block.list.count < next.list.count { return 9 }
      return block.list.count == 1 ? 12 : 11
    }
  }

  private func piece(_ block: MarkdownBlock, at index: Int, appearance: NSAppearance?) -> NSMutableAttributedString {
    let out = NSMutableAttributedString()
    if block.leadsItem, let item = block.list.last {
      let marker: String
      let markerFont: NSFont
      if item.ordered {
        marker = "\(item.ordinal)."
        markerFont = NSFont.monospacedDigitSystemFont(ofSize: Typesetter.size - 0.5, weight: .medium)
      } else {
        let depth = block.list.count
        marker = depth == 1 ? "•" : depth == 2 ? "◦" : "–"
        markerFont = NSFont.systemFont(ofSize: depth == 1 ? Typesetter.size : Typesetter.size - 0.5, weight: .regular)
      }
      let markerInk = NSColor(Palette.ink3)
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
      out.append(NSAttributedString(string: " ", attributes: [.proseRule: true, .font: NSFont.systemFont(ofSize: 4)]))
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
      let resolvedWeight: NSFont.Weight = strong ? (weight == .semibold ? .bold : .semibold) : weight
      var font = code ? NSFont.monospacedSystemFont(ofSize: Typesetter.codeSize, weight: resolvedWeight) : NSFont.systemFont(ofSize: size, weight: resolvedWeight)
      if intent.contains(.emphasized) { font = NSFontManager.shared.convert(font, toHaveTrait: .italicFontMask) }
      let resolvedColor: Color = intent.contains(.strikethrough) ? Palette.ink3 : run.link != nil ? Palette.wisteriaInk : code ? Palette.codeInk : strong ? strongColor : color
      let ink = NSColor(resolvedColor)
      var attributes: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: ink,
        .proseInk: ink,
        .kern: code ? 0 : tracking,
      ]
      if code { attributes[.proseCode] = true }
      if intent.contains(.strikethrough) {
        attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        attributes[.strikethroughColor] = NSColor(Palette.ink4)
      }
      if let link = run.link { attributes[.link] = link }
      let string = intent.contains(.lineBreak) ? "\u{2028}" : String(text[run.range].characters)
      out.append(NSAttributedString(string: string, attributes: attributes))
    }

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
    return out
  }
}

private extension Array {
  subscript(index: Int, default fallback: Element) -> Element { indices.contains(index) ? self[index] : fallback }
}
