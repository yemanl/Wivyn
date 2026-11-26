import Foundation

/// Custom `AttributedString` attribute carrying raw LaTeX for inline math spans (`$...$` / `\(...\)`).
public enum InlineMathAttribute: AttributedStringKey {
  public typealias Value = String
  public static let name = "WivynInlineMath"
}

public extension AttributeScopes {
  struct WivynMarkdownAttributes: AttributeScope {
    public let inlineMath: InlineMathAttribute
  }
  var wivynMarkdown: WivynMarkdownAttributes.Type { WivynMarkdownAttributes.self }
}

public extension AttributeDynamicLookup {
  subscript<T: AttributedStringKey>(dynamicMember keyPath: KeyPath<AttributeScopes.WivynMarkdownAttributes, T>) -> T {
    self[T.self]
  }
}

/// One block of a reply, flattened: a list item or a quoted paragraph is a paragraph that carries where it sits.
public struct MarkdownBlock: Hashable, Sendable {
  public enum Kind: Hashable, Sendable {
    case paragraph(AttributedString)
    case heading(Int, AttributedString)
    case code(language: String?, text: String)
    case table(MarkdownTable)
    case image(alt: String, url: URL)
    case video(title: String, url: URL)
    case math(String)
    case rule
  }

  public struct Item: Hashable, Sendable {
    public let ordered: Bool
    public let ordinal: Int
  }

  public var kind: Kind
  /// How many quotes enclose it.
  public var quote = 0
  /// The list items that enclose it, outermost first.
  public var list: [Item] = []
  /// The first block of its item, the one the marker stands beside.
  public var leadsItem = false
}

public struct MarkdownTable: Hashable, Sendable {
  public enum Alignment: Hashable, Sendable { case leading, center, trailing }
  public var alignments: [Alignment]
  public var header: [AttributedString]
  public var rows: [[AttributedString]]
}

/// Markdown read by Foundation (CommonMark with tables and strikethrough) into blocks a typesetter can lay out.
/// Inline styling stays on the `AttributedString`s as `inlinePresentationIntent` and `link`.
public enum Markdown {
  /// `live` text is still arriving: its unfinished emphasis, code and links are closed so they do not flash as symbols.
  public static func parse(_ text: String, live: Bool = false) -> [MarkdownBlock] {
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible)
    let mended = live ? mend(text) : text
    let extracted = extractMath(mended)
    let prepared = normalizeEmphasisBoundaries(normalizeEmptyImageAlt(extracted.text))
    guard let parsed = try? AttributedString(markdown: prepared, options: options) else {
      return [MarkdownBlock(kind: .paragraph(AttributedString(text)))]
    }

    var blocks: [MarkdownBlock] = []
    var led: Set<Int> = []
    var openTable: Int?

    for (intent, range) in parsed.runs[\.presentationIntent] {
      guard let intent, let leaf = intent.components.first else { continue }
      var block = MarkdownBlock(kind: .rule)
      var ordinal = 1
      var item: Int?
      var table: (identity: Int, columns: [PresentationIntent.TableColumn])?
      var row: Int?
      for component in intent.components.dropFirst() {
        switch component.kind {
        case .blockQuote: block.quote += 1
        case .listItem(let value):
          ordinal = value
          item = item ?? component.identity
        case .orderedList: block.list.insert(.init(ordered: true, ordinal: ordinal), at: 0)
        case .unorderedList: block.list.insert(.init(ordered: false, ordinal: ordinal), at: 0)
        case .table(let columns): table = (component.identity, columns)
        case .tableHeaderRow: row = 0
        case .tableRow(let index): row = index
        default: break
        }
      }
      if let item { block.leadsItem = led.insert(item).inserted }

      switch leaf.kind {
      case .header(let level): block.kind = .heading(level, inline(parsed[range], inlineMath: extracted.inline))
      case .codeBlock(let hint):
        var code = String(parsed[range].characters)
        if code.hasSuffix("\n") { code.removeLast() }
        let language = hint?.split(separator: " ").first.map(String.init)
        block.kind = .code(language: language, text: code)
      case .thematicBreak: block.kind = .rule
      case .tableCell(let column):
        guard let table, let row else { continue }
        if openTable != table.identity {
          let alignments = table.columns.map { column -> MarkdownTable.Alignment in
            switch column.alignment {
            case .center: .center
            case .right: .trailing
            default: .leading
            }
          }
          block.kind = .table(.init(alignments: alignments, header: [], rows: []))
          blocks.append(block)
          openTable = table.identity
        }
        guard case .table(var value) = blocks[blocks.count - 1].kind else { continue }
        // Empty cells have no run, so a cell lands by its indexes and the gaps are filled.
        let cell = inline(parsed[range], inlineMath: extracted.inline)
        if row == 0 {
          value.header += Array(repeating: AttributedString(), count: max(0, column - value.header.count)) + [cell]
        } else {
          while value.rows.count < row { value.rows.append([]) }
          value.rows[row - 1] += Array(repeating: AttributedString(), count: max(0, column - value.rows[row - 1].count)) + [cell]
        }
        blocks[blocks.count - 1].kind = .table(value)
        continue
      default:
        let split = paragraphBlocks(parsed[range], template: block, inlineMath: extracted.inline, blockMath: extracted.block)
        openTable = nil
        blocks.append(contentsOf: split)
        continue
      }
      openTable = nil
      blocks.append(block)
    }

    return blocks.map { block in
      guard case .table(var table) = block.kind else { return block }
      let columns = table.alignments.count
      let fill = { (cells: [AttributedString]) in cells + Array(repeating: AttributedString(), count: max(0, columns - cells.count)) }
      table.header = fill(table.header)
      table.rows = table.rows.map(fill)
      var block = block
      block.kind = .table(table)
      return block
    }
  }

  /// Splits a paragraph containing Markdown images (`![alt](url)`), inline videos (`![title](...mp4)` or standalone
  /// `[title](...mp4)`), or display math placeholders into standalone blocks.
  private static func paragraphBlocks(
    _ slice: AttributedSubstring,
    template: MarkdownBlock,
    inlineMath: [String],
    blockMath: [String]
  ) -> [MarkdownBlock] {
    let rawPlain = String(slice.characters).trimmingCharacters(in: .whitespacesAndNewlines)
    if let blockIdx = parseBlockMathToken(rawPlain), blockMath.indices.contains(blockIdx) {
      var mathBlock = template
      mathBlock.kind = .math(blockMath[blockIdx])
      return [mathBlock]
    }

    // Standalone Markdown link pointing to a video file (`[demo.mp4](file:///.../demo.mp4)`) becomes an inline video block.
    if let standalone = standaloneVideoLink(in: slice) {
      var videoBlock = template
      videoBlock.kind = .video(title: standalone.title, url: standalone.url)
      return [videoBlock]
    }

    let hasBlockTokens = !blockMath.isEmpty && rawPlain.contains(mathTokenStart)
    guard slice.runs.contains(where: { $0.imageURL != nil }) || hasBlockTokens else {
      var single = template
      single.kind = .paragraph(inline(slice, inlineMath: inlineMath))
      return [single]
    }
    var out: [MarkdownBlock] = []
    var current = AttributedString()
    var first = true

    func flushText() {
      let trimmed = String(current.characters).trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty else {
        current = AttributedString()
        return
      }
      var block = template
      block.leadsItem = first ? template.leadsItem : false
      block.kind = .paragraph(current)
      out.append(block)
      current = AttributedString()
      first = false
    }

    for run in slice.runs {
      if let rawURL = run.imageURL, let resolved = resolveMediaURL(rawURL) {
        flushText()
        let alt = String(slice[run.range].characters)
          .replacingOccurrences(of: "\u{200B}", with: "")
          .trimmingCharacters(in: .whitespacesAndNewlines)
        var block = template
        block.leadsItem = first ? template.leadsItem : false
        block.kind = isVideoURL(resolved) ? .video(title: alt, url: resolved) : .image(alt: alt, url: resolved)
        out.append(block)
        first = false
      } else if run.inlinePresentationIntent?.contains(.softBreak) == true {
        let characters = slice.characters
        let before = run.range.lowerBound > slice.startIndex ? characters[characters.index(before: run.range.lowerBound)] : nil
        let after = run.range.upperBound < slice.endIndex ? characters[run.range.upperBound] : nil
        if !wide(before) && !wide(after) { current.append(AttributedString(" ")) }
      } else {
        var piece = AttributedString(slice[run.range])
        piece.presentationIntent = nil
        stripBoundarySentinels(from: &piece)
        let pieces = splitBlockMathTokens(in: piece, blockMath: blockMath)
        for segment in pieces {
          switch segment {
          case .text(let attr):
            current.append(expandInlineMath(attr, inlineMath: inlineMath))
          case .mathBlock(let latex):
            flushText()
            var block = template
            block.leadsItem = first ? template.leadsItem : false
            block.kind = .math(latex)
            out.append(block)
            first = false
          }
        }
      }
    }
    flushText()
    return out
  }

  private static let videoExtensions: Set<String> = ["mp4", "mov", "m4v", "webm"]

  /// Whether a resolved media URL points to a video asset suitable for inline playback.
  public static func isVideoURL(_ url: URL) -> Bool {
    videoExtensions.contains(url.pathExtension.lowercased())
  }

  /// Detects a paragraph consisting solely of a single Markdown link to a video file (`[label](url.mp4)`).
  private static func standaloneVideoLink(in slice: AttributedSubstring) -> (title: String, url: URL)? {
    var linkURL: URL?
    var titleParts: [String] = []
    for run in slice.runs {
      let text = String(slice[run.range].characters)
      if let rawLink = run.link {
        guard let resolved = resolveMediaURL(rawLink), isVideoURL(resolved) else { return nil }
        if let existing = linkURL, existing != resolved { return nil }
        linkURL = resolved
        titleParts.append(text)
      } else if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return nil
      }
    }
    guard let url = linkURL else { return nil }
    let joined = titleParts.joined().trimmingCharacters(in: .whitespacesAndNewlines)
    let title = (joined == url.absoluteString || joined == url.path(percentEncoded: false)) ? "" : joined
    return (title: title, url: url)
  }

  private static func resolveMediaURL(_ raw: URL) -> URL? {
    if let scheme = raw.scheme?.lowercased() {
      if scheme == "http" || scheme == "https" || scheme == "file" { return raw }
      return nil
    }
    let path = raw.path(percentEncoded: false)
    if path.hasPrefix("/") { return URL(filePath: path) }
    if path.hasPrefix("~/") { return URL(filePath: (path as NSString).expandingTildeInPath) }
    return nil
  }

  /// Foundation's Markdown parser drops `![](url)` runs when alt text is empty; insert a zero-width placeholder
  /// outside fenced code blocks and strip it back out when building `.image` blocks.
  private static func normalizeEmptyImageAlt(_ text: String) -> String {
    guard text.contains("![](") else { return text }
    var inFence = false
    return text.split(separator: "\n", omittingEmptySubsequences: false).map { line -> String in
      let str = String(line)
      if str.trimmingCharacters(in: .whitespaces).hasPrefix("```") {
        inFence.toggle()
        return str
      }
      return inFence ? str : str.replacingOccurrences(of: "![](" , with: "![\u{200B}](")
    }.joined(separator: "\n")
  }


  /// A line break inside a paragraph reads as a space in Latin text, and as nothing next to a Chinese character.
  private static func inline(_ slice: AttributedSubstring, inlineMath: [String]) -> AttributedString {
    var out = AttributedString()
    for run in slice.runs {
      guard run.inlinePresentationIntent?.contains(.softBreak) == true else {
        var piece = AttributedString(slice[run.range])
        piece.presentationIntent = nil
        stripBoundarySentinels(from: &piece)
        out.append(expandInlineMath(piece, inlineMath: inlineMath))
        continue
      }
      let characters = slice.characters
      let before = run.range.lowerBound > slice.startIndex ? characters[characters.index(before: run.range.lowerBound)] : nil
      let after = run.range.upperBound < slice.endIndex ? characters[run.range.upperBound] : nil
      if !wide(before) && !wide(after) { out.append(AttributedString(" ")) }
    }
    return out
  }

  static func wide(_ character: Character?) -> Bool {
    guard let value = character?.unicodeScalars.first?.value else { return false }
    return (0x2E80...0x9FFF).contains(value) || (0xF900...0xFAFF).contains(value) || (0xFF00...0xFFEF).contains(value)
  }

  /// Closes what the last paragraph of arriving text has left open.
  static func mend(_ text: String) -> String {
    // An open code fence already runs to the end of the text.
    if text.components(separatedBy: "```").count % 2 == 0 { return text }
    var out = text
    while out.hasSuffix("*") { out.removeLast() }
    let tail = { (text: String) in text[(text.range(of: "\n\n", options: .backwards)?.upperBound ?? text.startIndex)...] }

    if let open = out.range(of: #"!\[([^\]\n]*)\]\([^)\n]*$"#, options: .regularExpression) {
      out.removeSubrange(open)
    } else if let open = out.range(of: #"\[([^\]\n]*)\]\([^)\n]*$"#, options: .regularExpression) {
      let label = out[open].dropFirst().prefix { $0 != "]" }
      out.replaceSubrange(open, with: label)
    }
    if tail(out).count(where: { $0 == "`" }) % 2 == 1 {
      if out.hasSuffix("`") { out.removeLast() } else { out += "`" }
    }
    if tail(out).components(separatedBy: "**").count % 2 == 0 { out += "**" }
    return out
  }
}
