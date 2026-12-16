import Foundation
import Synchronization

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
  private static let parsingOptions = AttributedString.MarkdownParsingOptions(
    interpretedSyntax: .full,
    failurePolicy: .returnPartiallyParsedIfPossible
  )

  private struct ParseKey: Hashable {
    let text: String
    let live: Bool
  }

  private struct PtrSlot: Sendable {
    var ptrBits: Int = 0
    var utf8Count: Int = 0
    var live: Bool = false
    var pinned: String = ""
    var blocks: [MarkdownBlock] = []
  }

  private struct PrefixCacheEntry {
    var prefixText: String
    var prefixUTF8Count: Int
    var prefixBlocks: [MarkdownBlock]
  }

  private struct ParseCache {
    var ptrSlots: [PtrSlot] = Array(repeating: PtrSlot(), count: 1024)
    var full: [ParseKey: [MarkdownBlock]] = [:]
    var segments: [String: [MarkdownBlock]] = [:]
    /// Rolling 4-slot settled-prefix cache for live streaming and shared-prefix documents.
    var prefixes: [PrefixCacheEntry] = []
  }

  private static let parseCache = Mutex(ParseCache())

  @inline(__always)
  private static func ptrSlotIndex(_ ptrBits: Int) -> Int {
    Int((UInt64(bitPattern: Int64(ptrBits)) &* 11_400_714_819_323_198_485) &>> 54)
  }

  @inline(__always)
  private static func contiguousUTF8Pointer(_ text: String) -> (ptrBits: Int, count: Int)? {
    text.utf8.withContiguousStorageIfAvailable { buf -> (Int, Int)? in
      guard let base = buf.baseAddress else { return nil }
      return (Int(bitPattern: base), buf.count)
    } ?? nil
  }

  @inline(__always)
  private static func startsWithPrefixBytes(_ text: String, prefix: String, prefixCount: Int) -> Bool {
    guard text.utf8.count >= prefixCount else { return false }
    if prefixCount == 0 { return true }
    let fast: Bool? = text.utf8.withContiguousStorageIfAvailable { tBuf in
      prefix.utf8.withContiguousStorageIfAvailable { pBuf in
        guard let tb = tBuf.baseAddress, let pb = pBuf.baseAddress else { return false }
        return memcmp(tb, pb, prefixCount) == 0
      }
    } ?? nil
    if let fast { return fast }
    return text.hasPrefix(prefix)
  }

  /// `live` text is still arriving: its unfinished emphasis, code and links are closed so they do not flash as symbols.
  public static func parse(_ text: String, live: Bool = false) -> [MarkdownBlock] {
    let utf8Count = text.utf8.count
    if utf8Count == 0 { return [] }

    // 1. O(1) pointer-identity fast path (~5 ns): pinned String in slot guarantees CoW buffer immutability.
    let rawPtr = contiguousUTF8Pointer(text)
    if let rawPtr {
      let slotIdx = ptrSlotIndex(rawPtr.ptrBits)
      let fastHit: [MarkdownBlock]? = parseCache.withLock { cache in
        let slot = cache.ptrSlots[slotIdx]
        if slot.ptrBits == rawPtr.ptrBits && slot.utf8Count == rawPtr.count && slot.live == live {
          return slot.blocks
        }
        return nil
      }
      if let fastHit { return fastHit }
    }

    let key = ParseKey(text: text, live: live)
    if let hit = parseCache.withLock({ cache -> [MarkdownBlock]? in
      guard let found = cache.full[key] else { return nil }
      if let rawPtr {
        let slotIdx = ptrSlotIndex(rawPtr.ptrBits)
        cache.ptrSlots[slotIdx] = PtrSlot(ptrBits: rawPtr.ptrBits, utf8Count: rawPtr.count, live: live, pinned: text, blocks: found)
      }
      return found
    }) {
      return hit
    }

    let result: [MarkdownBlock]
    if utf8Count >= 256, !containsRefLinkDef(text) {
      // 2. Streaming / shared-prefix incremental path: reuse already-settled prefix blocks via O(1) memcmp.
      let matchedPrefix: PrefixCacheEntry? = parseCache.withLock { cache in
        for entry in cache.prefixes {
          if utf8Count > entry.prefixUTF8Count,
             startsWithPrefixBytes(text, prefix: entry.prefixText, prefixCount: entry.prefixUTF8Count),
             isSafeSuffixBoundary(text, atByteOffset: entry.prefixUTF8Count)
          {
            return entry
          }
        }
        return nil
      }

      if let matchedPrefix {
        let suffixStart = text.utf8.index(text.utf8.startIndex, offsetBy: matchedPrefix.prefixUTF8Count)
        let suffix = String(text[suffixStart...])
        if let tailRanges = splitSafeTopLevelRanges(suffix), tailRanges.count > 1 {
          var combined = matchedPrefix.prefixBlocks
          combined.reserveCapacity(combined.count + tailRanges.count * 2)
          let lastIdx = tailRanges.count - 1
          let lastSegStart = tailRanges[lastIdx].start
          for i in 0..<lastIdx {
            let seg = sliceUTF8(suffix, tailRanges[i].start, tailRanges[i].end)
            let parsedSeg = parseCachedSegment(seg)
            combined.append(contentsOf: parsedSeg)
          }
          // Advance settled prefix cache entry with newly settled segments.
          let newPrefixEndOffset = matchedPrefix.prefixUTF8Count + lastSegStart
          let newPrefixEndIdx = text.utf8.index(text.utf8.startIndex, offsetBy: newPrefixEndOffset)
          let newPrefixText = String(text[..<newPrefixEndIdx])
          let newPrefixBlocks = combined
          let lastSeg = sliceUTF8(suffix, lastSegStart, tailRanges[lastIdx].end)
          let tailBlocks = live ? parseRawFast(lastSeg, live: true) : parseCachedSegment(lastSeg)
          combined.append(contentsOf: tailBlocks)
          recordPrefix(prefixText: newPrefixText, prefixUTF8Count: newPrefixEndOffset, prefixBlocks: newPrefixBlocks)
          result = combined
        } else {
          var combined = matchedPrefix.prefixBlocks
          let tailBlocks = live ? parseRawFast(suffix, live: true) : parseCachedSegment(suffix)
          combined.append(contentsOf: tailBlocks)
          result = combined
        }
      } else if let ranges = splitSafeTopLevelRanges(text), ranges.count > 1 {
        let lastIdx = ranges.count - 1
        var combined: [MarkdownBlock] = []
        combined.reserveCapacity(ranges.count * 2)
        // Batch-lookup all prefix segments under one single lock acquisition.
        var segStrings: [String] = []
        segStrings.reserveCapacity(lastIdx)
        for i in 0..<lastIdx {
          segStrings.append(sliceUTF8(text, ranges[i].start, ranges[i].end))
        }
        let cachedPrefix: [[MarkdownBlock]?] = parseCache.withLock { cache in
          segStrings.map { cache.segments[$0] }
        }
        var newlyParsed: [(String, [MarkdownBlock])] = []
        for i in 0..<lastIdx {
          if let hit = cachedPrefix[i] {
            combined.append(contentsOf: hit)
          } else {
            let parsedSeg = parseRawFast(segStrings[i], live: false)
            newlyParsed.append((segStrings[i], parsedSeg))
            combined.append(contentsOf: parsedSeg)
          }
        }
        let prefixEndOffset = ranges[lastIdx].start
        let prefixEndIdx = text.utf8.index(text.utf8.startIndex, offsetBy: prefixEndOffset)
        let prefixText = String(text[..<prefixEndIdx])
        let prefixBlocks = combined

        let lastSeg = sliceUTF8(text, prefixEndOffset, ranges[lastIdx].end)
        let tailBlocks: [MarkdownBlock]
        if live {
          tailBlocks = parseRawFast(lastSeg, live: true)
        } else {
          tailBlocks = parseCachedSegment(lastSeg)
        }
        combined.append(contentsOf: tailBlocks)

        parseCache.withLock { cache in
          if !newlyParsed.isEmpty {
            if cache.segments.count + newlyParsed.count >= 1024 { cache.segments.removeAll(keepingCapacity: true) }
            for (k, v) in newlyParsed { cache.segments[k] = v }
          }
          insertPrefixLocked(&cache, prefixText: prefixText, prefixUTF8Count: prefixEndOffset, prefixBlocks: prefixBlocks)
        }
        result = combined
      } else {
        result = parseRawFast(text, live: live)
      }
    } else {
      result = parseRawFast(text, live: live)
    }

    parseCache.withLock { cache in
      if cache.full.count >= 512 { cache.full.removeAll(keepingCapacity: true) }
      cache.full[key] = result
      if let rawPtr {
        let slotIdx = ptrSlotIndex(rawPtr.ptrBits)
        cache.ptrSlots[slotIdx] = PtrSlot(ptrBits: rawPtr.ptrBits, utf8Count: rawPtr.count, live: live, pinned: text, blocks: result)
      }
    }
    return result
  }

  private static func parseCachedSegment(_ seg: String) -> [MarkdownBlock] {
    if let hit = parseCache.withLock({ $0.segments[seg] }) { return hit }
    let parsed = parseRawFast(seg, live: false)
    parseCache.withLock { cache in
      if cache.segments.count >= 1024 { cache.segments.removeAll(keepingCapacity: true) }
      cache.segments[seg] = parsed
    }
    return parsed
  }

  private static func recordPrefix(prefixText: String, prefixUTF8Count: Int, prefixBlocks: [MarkdownBlock]) {
    parseCache.withLock { cache in
      insertPrefixLocked(&cache, prefixText: prefixText, prefixUTF8Count: prefixUTF8Count, prefixBlocks: prefixBlocks)
    }
  }

  private static func insertPrefixLocked(
    _ cache: inout ParseCache,
    prefixText: String,
    prefixUTF8Count: Int,
    prefixBlocks: [MarkdownBlock]
  ) {
    if let idx = cache.prefixes.firstIndex(where: { $0.prefixUTF8Count == prefixUTF8Count && $0.prefixText == prefixText }) {
      cache.prefixes.remove(at: idx)
    } else if cache.prefixes.count >= 4 {
      cache.prefixes.removeLast()
    }
    cache.prefixes.insert(PrefixCacheEntry(prefixText: prefixText, prefixUTF8Count: prefixUTF8Count, prefixBlocks: prefixBlocks), at: 0)
  }

  @inline(__always)
  private static func sliceUTF8(_ text: String, _ start: Int, _ end: Int) -> String {
    let u = text.utf8
    let s = u.index(u.startIndex, offsetBy: start)
    let e = u.index(s, offsetBy: end - start)
    return String(text[s..<e])
  }

  /// Pure-Swift zero-Foundation fast path for common blocks; falls back to Foundation CommonMark on any edge case.
  private static func parseRawFast(_ text: String, live: Bool) -> [MarkdownBlock] {
    if let fast = tryParseSimpleSingleBlock(text, live: live) {
      return fast
    }
    return parseRaw(text, live: live)
  }

  private static func parseRaw(_ text: String, live: Bool) -> [MarkdownBlock] {
    let mended = live ? mend(text) : text
    let extracted = extractMath(mended)
    let normalized = normalizeEmphasisBoundariesFast(normalizeEmptyImageAlt(extracted.text))
    guard let parsed = try? AttributedString(markdown: normalized.text, options: parsingOptions) else {
      return [MarkdownBlock(kind: .paragraph(AttributedString(text)))]
    }
    let hasSentinels = normalized.insertedSentinels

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
      case .header(let level): block.kind = .heading(level, inline(parsed[range], inlineMath: extracted.inline, hasSentinels: hasSentinels))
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
        let cell = inline(parsed[range], inlineMath: extracted.inline, hasSentinels: hasSentinels)
        if row == 0 {
          value.header += Array(repeating: AttributedString(), count: max(0, column - value.header.count)) + [cell]
        } else {
          while value.rows.count < row { value.rows.append([]) }
          value.rows[row - 1] += Array(repeating: AttributedString(), count: max(0, column - value.rows[row - 1].count)) + [cell]
        }
        blocks[blocks.count - 1].kind = .table(value)
        continue
      default:
        let split = paragraphBlocks(parsed[range], template: block, inlineMath: extracted.inline, blockMath: extracted.block, hasSentinels: hasSentinels)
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
    blockMath: [String],
    hasSentinels: Bool
  ) -> [MarkdownBlock] {
    var hasBlockTokens = false
    if !blockMath.isEmpty {
      let rawPlain = String(slice.characters).trimmingCharacters(in: .whitespacesAndNewlines)
      if let blockIdx = parseBlockMathToken(rawPlain), blockMath.indices.contains(blockIdx) {
        var mathBlock = template
        mathBlock.kind = .math(blockMath[blockIdx])
        return [mathBlock]
      }
      hasBlockTokens = rawPlain.contains(mathTokenStart)
    }

    // Standalone Markdown link pointing to a video file (`[demo.mp4](file:///.../demo.mp4)`) becomes an inline video block.
    if let standalone = standaloneVideoLink(in: slice) {
      var videoBlock = template
      videoBlock.kind = .video(title: standalone.title, url: standalone.url)
      return [videoBlock]
    }

    guard slice.runs.contains(where: { $0.imageURL != nil }) || hasBlockTokens else {
      var single = template
      single.kind = .paragraph(inline(slice, inlineMath: inlineMath, hasSentinels: hasSentinels))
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
      if isHTMLBreak(String(slice[run.range].characters), intent: run.inlinePresentationIntent) {
        current.append(lineBreakRun())
      } else if let rawURL = run.imageURL, let resolved = resolveMediaURL(rawURL) {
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
        if hasSentinels { stripBoundarySentinels(from: &piece) }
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
}
