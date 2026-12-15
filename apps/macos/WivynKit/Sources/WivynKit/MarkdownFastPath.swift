import Darwin
import Foundation

extension Markdown {
  /// Fast raw-byte check for CommonMark link reference definitions (`]:`).
  @inline(__always)
  static func containsRefLinkDef(_ text: String) -> Bool {
    let fast: Bool? = text.utf8.withContiguousStorageIfAvailable { buf in
      guard let base = buf.baseAddress else { return false }
      let n = buf.count
      var i = 0
      while i + 1 < n {
        if base[i] == 0x5D && base[i + 1] == 0x3A { return true }
        i += 1
      }
      return false
    }
    return fast ?? text.contains("]:")
  }

  /// Verifies the suffix starting at `offset` begins a safe independent block (not a list/quote/table continuation).
  static func isSafeSuffixBoundary(_ text: String, atByteOffset offset: Int) -> Bool {
    let fast: Bool? = text.utf8.withContiguousStorageIfAvailable { buf in
      guard let base = buf.baseAddress, offset < buf.count else { return false }
      let first = base[offset]
      if first == 0x20 || first == 0x09 || first == 0x0A || first == 0x0D { return false }
      if first == 0x3E || first == 0x7C { return false }
      if first == 0x2D || first == 0x2A || first == 0x2B {
        if offset + 1 < buf.count && (base[offset + 1] == 0x20 || base[offset + 1] == 0x09) { return false }
      }
      if first >= 0x30 && first <= 0x39 {
        var d = offset + 1
        while d < buf.count && base[d] >= 0x30 && base[d] <= 0x39 { d += 1 }
        if d < buf.count && (base[d] == 0x2E || base[d] == 0x29) { return false }
      }
      return true
    }
    return fast ?? false
  }

  /// Splits Markdown into independent top-level UTF-8 byte ranges separated by blank lines outside code fences,
  /// display math, lists, blockquotes, and tables. Zero `String` copies during scanning.
  static func splitSafeTopLevelRanges(_ text: String) -> [(start: Int, end: Int)]? {
    var owned = text
    return owned.withUTF8 { buf -> [(start: Int, end: Int)]? in
      guard let base = buf.baseAddress else { return nil }
      let end = buf.count
      var segStart = 0
      var lineStart = 0
      var inFenceMarker: UInt8 = 0
      var fenceLen = 0
      var inDollarMath = false
      var inBracketMath = false
      var prevWasBlank = false
      var prevEndedParagraph = false
      var ranges: [(start: Int, end: Int)] = []

      while lineStart < end {
        let lineEnd: Int
        if let nlPtr = memchr(base + lineStart, 0x0A, end - lineStart) {
          lineEnd = UnsafePointer(nlPtr.assumingMemoryBound(to: UInt8.self)) - base
        } else {
          lineEnd = end
        }
        let nextLineStart = lineEnd < end ? lineEnd + 1 : end

        var p = lineStart
        var leadSpaces = 0
        while p < lineEnd && base[p] == 0x20 { p += 1; leadSpaces += 1 }
        var q = p
        var isBlank = true
        while q < lineEnd {
          let b = base[q]
          if b != 0x20 && b != 0x09 && b != 0x0D { isBlank = false; break }
          q += 1
        }

        if !isBlank {
          let first = base[p]
          if prevWasBlank && prevEndedParagraph && inFenceMarker == 0 && !inDollarMath && !inBracketMath && leadSpaces == 0 {
            var isListOrQuoteOrTable = false
            if first == 0x3E || first == 0x7C || first == 0x09 {
              isListOrQuoteOrTable = true
            } else if first == 0x2D || first == 0x2A || first == 0x2B {
              if p + 1 < lineEnd && (base[p + 1] == 0x20 || base[p + 1] == 0x09) { isListOrQuoteOrTable = true }
            } else if first >= 0x30 && first <= 0x39 {
              var d = p + 1
              while d < lineEnd && base[d] >= 0x30 && base[d] <= 0x39 { d += 1 }
              if d < lineEnd && (base[d] == 0x2E || base[d] == 0x29) { isListOrQuoteOrTable = true }
            }
            if !isListOrQuoteOrTable && lineStart > segStart {
              ranges.append((segStart, lineStart))
              segStart = lineStart
            }
          }

          if leadSpaces <= 3 && (first == 0x60 || first == 0x7E) {
            var k = p
            while k < lineEnd && base[k] == first { k += 1 }
            let run = k - p
            if run >= 3 {
              if inFenceMarker == 0 {
                inFenceMarker = first
                fenceLen = run
              } else if inFenceMarker == first && run >= fenceLen {
                var tail = k
                var onlySpace = true
                while tail < lineEnd {
                  let b = base[tail]
                  if b != 0x20 && b != 0x09 && b != 0x0D { onlySpace = false; break }
                  tail += 1
                }
                if onlySpace { inFenceMarker = 0; fenceLen = 0 }
              }
            }
          } else if inFenceMarker == 0 {
            if first == 0x24 && p + 1 < lineEnd && base[p + 1] == 0x24 {
              var tail = p + 2
              var onlySpace = true
              while tail < lineEnd {
                let b = base[tail]
                if b != 0x20 && b != 0x09 && b != 0x0D { onlySpace = false; break }
                tail += 1
              }
              if onlySpace { inDollarMath.toggle() }
            } else if first == 0x5C && p + 1 < lineEnd {
              if base[p + 1] == 0x5B { inBracketMath = true }
              else if base[p + 1] == 0x5D { inBracketMath = false }
            }
          }

          prevWasBlank = false
          prevEndedParagraph = (inFenceMarker == 0 && !inDollarMath && !inBracketMath)
        } else {
          prevWasBlank = true
        }

        lineStart = nextLineStart
      }

      if ranges.isEmpty { return nil }
      if segStart < end { ranges.append((segStart, end)) }
      return ranges
    }
  }

  /// Pure-Swift zero-Foundation fast path for headings, fenced code, display math, rules, simple lists,
  /// simple blockquotes, simple GFM tables, and paragraphs. Falls back to Foundation on any edge case.
  static func tryParseSimpleSingleBlock(_ text: String, live: Bool) -> [MarkdownBlock]? {
    var owned = text
    return owned.withUTF8 { buf -> [MarkdownBlock]? in
      guard let base = buf.baseAddress else { return nil }
      let n = buf.count
      if n == 0 { return [] }

      var start = 0
      while start < n && (base[start] == 0x20 || base[start] == 0x09 || base[start] == 0x0A || base[start] == 0x0D) {
        start += 1
      }
      if start == n { return [] }
      var end = n
      while end > start && (base[end - 1] == 0x20 || base[end - 1] == 0x09 || base[end - 1] == 0x0A || base[end - 1] == 0x0D) {
        end -= 1
      }
      let len = end - start
      if len == 0 { return [] }

      let first = base[start]

      // Fast path 1: Standalone ATX heading (`# ` .. `###### `), single line.
      if first == 0x23 {
        var hashes = 0
        while start + hashes < end && base[start + hashes] == 0x23 && hashes <= 6 { hashes += 1 }
        if hashes >= 1 && hashes <= 6 && start + hashes < end && base[start + hashes] == 0x20 {
          var contentStart = start + hashes + 1
          while contentStart < end && base[contentStart] == 0x20 { contentStart += 1 }
          if contentStart < end && base[end - 1] != 0x23 {
            if !hasAnyInlineSpecialOrNewline(base, contentStart, end) {
              let s = decodeUTF8(base, contentStart, end)
              return [MarkdownBlock(kind: .heading(hashes, AttributedString(s)))]
            }
            if let attr = tryParseSimpleInline(base, contentStart, end, live: live) {
              return [MarkdownBlock(kind: .heading(hashes, attr))]
            }
          }
        }
        return nil
      }

      // Fast path 2: Standalone fenced code block (` ```lang\n...\n``` `).
      if first == 0x60 && start + 2 < end && base[start + 1] == 0x60 && base[start + 2] == 0x60 {
        return tryParseFencedCode(base, start, end)
      }

      // Fast path 3: Standalone display math block (`$$\n...\n$$`).
      if first == 0x24 && start + 3 < end && base[start + 1] == 0x24 && base[end - 1] == 0x24 && base[end - 2] == 0x24 {
        let innerStart = start + 2
        let innerEnd = end - 2
        // Reject if another `$$` occurs inside.
        var scan = innerStart
        var hasInner = false
        while scan + 1 < innerEnd {
          if base[scan] == 0x24 && base[scan + 1] == 0x24 { hasInner = true; break }
          scan += 1
        }
        if !hasInner {
          let latex = decodeUTF8(base, innerStart, innerEnd).trimmingCharacters(in: .whitespacesAndNewlines)
          if !latex.isEmpty { return [MarkdownBlock(kind: .math(latex))] }
        }
        return nil
      }

      // Fast path 4: Simple GFM table (`| a | b |\n|---|---|\n| c | d |`).
      if first == 0x7C {
        return tryParseSimpleTable(base, start, end, live: live)
      }

      // Fast path 5: Simple blockquote (`> ...`).
      if first == 0x3E {
        return tryParseSimpleBlockquote(base, start, end, live: live)
      }

      // Fast path 6: Simple single-level or 2-space nested unordered/ordered list.
      if first == 0x2D || first == 0x2A || first == 0x2B {
        if start + 1 < end && base[start + 1] == 0x20 {
          return tryParseSimpleList(base, start, end, live: live)
        }
        // Thematic break (`---` or `***`).
        if len >= 3 && (first == 0x2D || first == 0x2A) {
          var ok = true
          var k = start
          while k < end {
            if base[k] != first && base[k] != 0x20 { ok = false; break }
            k += 1
          }
          if ok { return [MarkdownBlock(kind: .rule)] }
        }
        return nil
      }
      if first >= 0x30 && first <= 0x39 {
        var d = start + 1
        while d < end && base[d] >= 0x30 && base[d] <= 0x39 { d += 1 }
        if d < end && base[d] == 0x2E && d + 1 < end && base[d + 1] == 0x20 {
          return tryParseSimpleList(base, start, end, live: live)
        }
        if d < end && (base[d] == 0x2E || base[d] == 0x29) { return nil }
      }

      // Reject HTML or tilde fences.
      if first == 0x3C || first == 0x7E { return nil }

      // Fast path 7: Plain single-line paragraph with zero markdown metacharacters.
      if !hasAnyInlineSpecialOrNewline(base, start, end) {
        return [MarkdownBlock(kind: .paragraph(AttributedString(decodeUTF8(base, start, end))))]
      }

      // Fast path 8: Single-line paragraph with simple inline styling (`**bold**`, `` `code` ``, `~~strike~~`, `[link](url)`).
      if let attr = tryParseSimpleInline(base, start, end, live: live) {
        return [MarkdownBlock(kind: .paragraph(attr))]
      }
      return nil
    }
  }

  @inline(__always)
  private static func decodeUTF8(_ base: UnsafePointer<UInt8>, _ start: Int, _ end: Int) -> String {
    decodeUTF8Bytes(base, start, end)
  }

  @inline(__always)
  private static func trimSpaces(_ base: UnsafePointer<UInt8>, _ start: Int, _ end: Int) -> (Int, Int) {
    var s = start
    var e = end
    while s < e && (base[s] == 0x20 || base[s] == 0x09 || base[s] == 0x0D) { s += 1 }
    while e > s && (base[e - 1] == 0x20 || base[e - 1] == 0x09 || base[e - 1] == 0x0D) { e -= 1 }
    return (s, e)
  }

  private static func tryParseFencedCode(_ base: UnsafePointer<UInt8>, _ start: Int, _ end: Int) -> [MarkdownBlock]? {
    var fenceEnd = start + 3
    while fenceEnd < end && base[fenceEnd] == 0x60 { fenceEnd += 1 }
    let fLen = fenceEnd - start
    guard let nlPtr = memchr(base + fenceEnd, 0x0A, end - fenceEnd) else { return nil }
    let firstNL = UnsafePointer(nlPtr.assumingMemoryBound(to: UInt8.self)) - base
    var p = fenceEnd
    while p < firstNL {
      if base[p] == 0x60 { return nil }
      p += 1
    }
    var bodyStart = firstNL + 1
    var cur = bodyStart
    var closeStart: Int?
    var afterClose: Int?
    while cur < end {
      let lineEnd: Int
      if let nextNL = memchr(base + cur, 0x0A, end - cur) {
        lineEnd = UnsafePointer(nextNL.assumingMemoryBound(to: UInt8.self)) - base
      } else {
        lineEnd = end
      }
      var q = cur
      var sp = 0
      while q < lineEnd && base[q] == 0x20 && sp < 4 { q += 1; sp += 1 }
      if sp < 4 && q < lineEnd && base[q] == 0x60 {
        var k = q
        while k < lineEnd && base[k] == 0x60 { k += 1 }
        if k - q >= fLen {
          var tail = k
          var onlyWs = true
          while tail < lineEnd {
            let b = base[tail]
            if b != 0x20 && b != 0x09 && b != 0x0D { onlyWs = false; break }
            tail += 1
          }
          if onlyWs {
            closeStart = cur
            afterClose = lineEnd < end ? lineEnd + 1 : end
            break
          }
        }
      }
      cur = lineEnd < end ? lineEnd + 1 : end
    }
    let codeEnd: Int
    if let cs = closeStart, let ac = afterClose {
      var rem = ac
      while rem < end {
        let b = base[rem]
        if b != 0x20 && b != 0x09 && b != 0x0A && b != 0x0D { return nil }
        rem += 1
      }
      codeEnd = cs > bodyStart && base[cs - 1] == 0x0A ? cs - 1 : cs
    } else {
      codeEnd = end
    }
    let rawInfo = decodeUTF8(base, fenceEnd, firstNL).trimmingCharacters(in: .whitespacesAndNewlines)
    let lang = rawInfo.isEmpty ? nil : rawInfo.split(separator: " ").first.map(String.init)
    if bodyStart > codeEnd { bodyStart = codeEnd }
    return [MarkdownBlock(kind: .code(language: lang, text: decodeUTF8(base, bodyStart, codeEnd)))]
  }

  private static func tryParseSimpleBlockquote(_ base: UnsafePointer<UInt8>, _ start: Int, _ end: Int, live: Bool) -> [MarkdownBlock]? {
    var blocks: [MarkdownBlock] = []
    var cur = start
    var pendingText: AttributedString?
    while cur < end {
      let lineEnd: Int
      if let nlPtr = memchr(base + cur, 0x0A, end - cur) {
        lineEnd = UnsafePointer(nlPtr.assumingMemoryBound(to: UInt8.self)) - base
      } else {
        lineEnd = end
      }
      var p = cur
      while p < lineEnd && base[p] == 0x20 { p += 1 }
      guard p < lineEnd && base[p] == 0x3E else { return nil }
      p += 1
      if p < lineEnd && base[p] == 0x20 { p += 1 }
      // Nested quotes or block starters inside quote fall back to Foundation.
      let (ts, te) = trimSpaces(base, p, lineEnd)
      if ts == te {
        if let pending = pendingText {
          blocks.append(MarkdownBlock(kind: .paragraph(pending), quote: 1))
          pendingText = nil
        }
      } else {
        let f = base[ts]
        if f == 0x3E || f == 0x23 || f == 0x60 || f == 0x2D || f == 0x2A || f == 0x7C { return nil }
        // Multi-line wrapped paragraphs inside blockquote fall back so softBreak CJK rules match exactly.
        if pendingText != nil { return nil }
        guard let attr = tryParseSimpleInline(base, ts, te, live: live) else { return nil }
        pendingText = attr
      }
      cur = lineEnd < end ? lineEnd + 1 : end
    }
    if let pending = pendingText {
      blocks.append(MarkdownBlock(kind: .paragraph(pending), quote: 1))
    }
    return blocks.isEmpty ? nil : blocks
  }

  private static func tryParseSimpleList(_ base: UnsafePointer<UInt8>, _ start: Int, _ end: Int, live: Bool) -> [MarkdownBlock]? {
    var blocks: [MarkdownBlock] = []
    var cur = start
    var topOrdered: Bool?
    var topOrdinal = 0
    var subOrdinal = 0

    while cur < end {
      let lineEnd: Int
      if let nlPtr = memchr(base + cur, 0x0A, end - cur) {
        lineEnd = UnsafePointer(nlPtr.assumingMemoryBound(to: UInt8.self)) - base
      } else {
        lineEnd = end
      }
      var p = cur
      var indent = 0
      while p < lineEnd && base[p] == 0x20 { p += 1; indent += 1 }
      // Blank lines (loose list) or deep indentation (>2 spaces) fall back to Foundation.
      if p == lineEnd || (indent != 0 && indent != 2) { return nil }

      var isOrdered = false
      var parsedOrdinal = 1
      let b = base[p]
      if (b == 0x2D || b == 0x2A || b == 0x2B) && p + 1 < lineEnd && base[p + 1] == 0x20 {
        p += 2
      } else if b >= 0x30 && b <= 0x39 {
        var d = p
        var val = 0
        while d < lineEnd && base[d] >= 0x30 && base[d] <= 0x39 {
          val = val * 10 + Int(base[d] - 0x30)
          d += 1
        }
        guard d < lineEnd && base[d] == 0x2E && d + 1 < lineEnd && base[d + 1] == 0x20 else { return nil }
        isOrdered = true
        parsedOrdinal = val
        p = d + 2
      } else {
        return nil
      }

      let (ts, te) = trimSpaces(base, p, lineEnd)
      guard ts < te else { return nil }
      guard let attr = tryParseSimpleInline(base, ts, te, live: live) else { return nil }

      if indent == 0 {
        if let existing = topOrdered, existing != isOrdered { return nil }
        topOrdered = isOrdered
        topOrdinal = isOrdered ? (topOrdinal == 0 ? parsedOrdinal : topOrdinal + 1) : topOrdinal + 1
        subOrdinal = 0
        blocks.append(MarkdownBlock(
          kind: .paragraph(attr),
          list: [.init(ordered: isOrdered, ordinal: topOrdinal)],
          leadsItem: true
        ))
      } else {
        guard let parentOrdered = topOrdered, topOrdinal > 0, !isOrdered else { return nil }
        subOrdinal += 1
        blocks.append(MarkdownBlock(
          kind: .paragraph(attr),
          list: [
            .init(ordered: parentOrdered, ordinal: topOrdinal),
            .init(ordered: false, ordinal: subOrdinal),
          ],
          leadsItem: true
        ))
      }
      cur = lineEnd < end ? lineEnd + 1 : end
    }
    return blocks.isEmpty ? nil : blocks
  }

  private static func splitTableCells(_ base: UnsafePointer<UInt8>, _ lineStart: Int, _ lineEnd: Int) -> [(Int, Int)]? {
    let (s, e) = trimSpaces(base, lineStart, lineEnd)
    guard s < e, base[s] == 0x7C, base[e - 1] == 0x7C else { return nil }
    var cells: [(Int, Int)] = []
    var cellStart = s + 1
    var i = s + 1
    while i < e {
      let b = base[i]
      if b == 0x5C { return nil } // escaped pipe -> fall back
      if b == 0x7C {
        cells.append(trimSpaces(base, cellStart, i))
        cellStart = i + 1
      }
      i += 1
    }
    return cells.isEmpty ? nil : cells
  }

  private static func tryParseSimpleTable(_ base: UnsafePointer<UInt8>, _ start: Int, _ end: Int, live: Bool) -> [MarkdownBlock]? {
    var lineRanges: [(Int, Int)] = []
    var cur = start
    while cur < end {
      let lineEnd: Int
      if let nlPtr = memchr(base + cur, 0x0A, end - cur) {
        lineEnd = UnsafePointer(nlPtr.assumingMemoryBound(to: UInt8.self)) - base
      } else {
        lineEnd = end
      }
      lineRanges.append((cur, lineEnd))
      cur = lineEnd < end ? lineEnd + 1 : end
    }
    guard lineRanges.count >= 2 else { return nil }
    guard let headerCells = splitTableCells(base, lineRanges[0].0, lineRanges[0].1),
          let delimCells = splitTableCells(base, lineRanges[1].0, lineRanges[1].1),
          headerCells.count == delimCells.count
    else { return nil }

    let colCount = headerCells.count
    var alignments: [MarkdownTable.Alignment] = []
    alignments.reserveCapacity(colCount)
    for (ds, de) in delimCells {
      guard de > ds else { return nil }
      let leftColon = base[ds] == 0x3A
      let rightColon = base[de - 1] == 0x3A
      let dashStart = leftColon ? ds + 1 : ds
      let dashEnd = rightColon ? de - 1 : de
      guard dashEnd > dashStart else { return nil }
      for k in dashStart..<dashEnd where base[k] != 0x2D { return nil }
      if leftColon && rightColon { alignments.append(.center) }
      else if rightColon { alignments.append(.trailing) }
      else { alignments.append(.leading) }
    }

    var header: [AttributedString] = []
    header.reserveCapacity(colCount)
    for (cs, ce) in headerCells {
      if cs == ce { header.append(AttributedString()) }
      else {
        guard let attr = tryParseSimpleInline(base, cs, ce, live: live) else { return nil }
        header.append(attr)
      }
    }

    var rows: [[AttributedString]] = []
    rows.reserveCapacity(max(0, lineRanges.count - 2))
    for rowIdx in 2..<lineRanges.count {
      guard let rawCells = splitTableCells(base, lineRanges[rowIdx].0, lineRanges[rowIdx].1) else { return nil }
      var row: [AttributedString] = []
      row.reserveCapacity(colCount)
      for c in 0..<colCount {
        if c < rawCells.count {
          let (cs, ce) = rawCells[c]
          if cs == ce { row.append(AttributedString()) }
          else {
            guard let attr = tryParseSimpleInline(base, cs, ce, live: live) else { return nil }
            row.append(attr)
          }
        } else {
          row.append(AttributedString())
        }
      }
      rows.append(row)
    }
    return [MarkdownBlock(kind: .table(MarkdownTable(alignments: alignments, header: header, rows: rows)))]
  }
}
