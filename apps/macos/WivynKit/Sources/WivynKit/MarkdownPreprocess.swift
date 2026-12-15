import Foundation

/// Lexical preprocessors that run before Foundation's CommonMark parser:
/// 1) CJK punctuation flanking sentinels for `**`, `*`, `~~`;
/// 2) Inline (`$...$`, `\(...\)`) and display (`$$...$$`, `\[...\]`) LaTeX math extraction & restoration.
extension Markdown {
  static let boundarySentinel: Character = "\u{E000}"
  static let mathTokenStart: Character = "\u{E001}"
  static let mathTokenEnd: Character = "\u{E002}"

  struct ExtractedMath {
    var text: String
    var inline: [String]
    var block: [String]
  }

  enum ParagraphPiece {
    case text(AttributedString)
    case mathBlock(String)
  }

  /// Inserts invisible sentinels inside punctuation-adjacent emphasis delimiters outside code spans/fences and URLs.
  static func normalizeEmphasisBoundaries(_ text: String) -> String {
    normalizeEmphasisBoundariesFast(text).text
  }

  static func normalizeEmphasisBoundariesFast(_ text: String) -> (text: String, insertedSentinels: Bool) {
    guard text.utf8.contains(0x2A) || text.utf8.contains(0x7E) else { return (text, false) }
    var out = ""
    out.reserveCapacity(text.utf8.count + 16)
    var insertedSentinels = false

    let chars = Array(text)
    let n = chars.count
    var i = 0
    var atLineStart = true
    var inFence: Character? = nil
    var fenceLen = 0
    var inlineCodeTicks = 0

    while i < n {
      let ch = chars[i]

      if atLineStart && inlineCodeTicks == 0 {
        if let nextIdx = consumeFenceLine(chars: chars, from: i, inFence: &inFence, fenceLen: &fenceLen, out: &out) {
          i = nextIdx
          atLineStart = true
          continue
        }
      }

      if inFence != nil {
        out.append(ch)
        atLineStart = (ch == "\n")
        i += 1
        continue
      }

      if ch == "`" {
        i = consumeInlineCodeTicks(chars: chars, from: i, inlineCodeTicks: &inlineCodeTicks, out: &out)
        atLineStart = false
        continue
      }

      if inlineCodeTicks > 0 {
        out.append(ch)
        atLineStart = (ch == "\n")
        i += 1
        continue
      }

      if ch == "\\" && i + 1 < n {
        out.append(ch)
        out.append(chars[i + 1])
        atLineStart = false
        i += 2
        continue
      }

      if ch == "]" && i + 1 < n && chars[i + 1] == "(" {
        i = consumeLinkDestination(chars: chars, from: i, out: &out)
        atLineStart = false
        continue
      }

      if ch == "*" || ch == "~" {
        var k = i
        while k < n && chars[k] == ch { k += 1 }
        let count = k - i
        let isValidRun = (ch == "*" && (1...3).contains(count)) || (ch == "~" && count == 2)
        if isValidRun {
          let prev: Character? = i > 0 ? chars[i - 1] : nil
          let next: Character? = k < n ? chars[k] : nil
          let prevPunct = isMarkdownPunctuation(prev)
          let nextPunct = isMarkdownPunctuation(next)
          let prevWord = isNonSpaceNonPunct(prev)
          let nextWord = isNonSpaceNonPunct(next)
          let allowSingleStar = count > 1 || ch == "~" || isWideOrCJKPunctuation(prev) || isWideOrCJKPunctuation(next)

          if allowSingleStar && prevPunct && nextWord {
            out.append(boundarySentinel)
            out.append(contentsOf: chars[i..<k])
            insertedSentinels = true
          } else if allowSingleStar && prevWord && nextPunct {
            out.append(contentsOf: chars[i..<k])
            out.append(boundarySentinel)
            insertedSentinels = true
          } else {
            out.append(contentsOf: chars[i..<k])
          }
          atLineStart = false
          i = k
          continue
        }
      }

      out.append(ch)
      atLineStart = (ch == "\n")
      i += 1
    }

    return (insertedSentinels ? out : text, insertedSentinels)
  }

  static func stripBoundarySentinels(from text: inout AttributedString) {
    while let idx = text.characters.firstIndex(of: boundarySentinel) {
      let next = text.characters.index(after: idx)
      text.removeSubrange(idx..<next)
    }
  }

  static func parseBlockMathToken(_ raw: String) -> Int? {
    guard raw.first == mathTokenStart, raw.last == mathTokenEnd else { return nil }
    let inner = raw.dropFirst().dropLast()
    guard inner.first == "B" else { return nil }
    return Int(inner.dropFirst())
  }

  static func splitBlockMathTokens(in attr: AttributedString, blockMath: [String]) -> [ParagraphPiece] {
    guard !blockMath.isEmpty else { return [.text(attr)] }
    guard String(attr.characters).contains(mathTokenStart) else { return [.text(attr)] }

    var result: [ParagraphPiece] = []
    var cursor = attr.startIndex
    while cursor < attr.endIndex {
      guard let start = attr.characters[cursor...].firstIndex(of: mathTokenStart),
            let end = attr.characters[start...].firstIndex(of: mathTokenEnd) else {
        result.append(.text(AttributedString(attr[cursor..<attr.endIndex])))
        break
      }
      let afterEnd = attr.characters.index(after: end)
      let token = String(attr.characters[start..<afterEnd])
      if let idx = parseBlockMathToken(token), blockMath.indices.contains(idx) {
        if cursor < start {
          result.append(.text(AttributedString(attr[cursor..<start])))
        }
        result.append(.mathBlock(blockMath[idx]))
        cursor = afterEnd
      } else {
        result.append(.text(AttributedString(attr[cursor..<afterEnd])))
        cursor = afterEnd
      }
    }
    return result
  }

  static func expandInlineMath(_ attr: AttributedString, inlineMath: [String]) -> AttributedString {
    guard !inlineMath.isEmpty else { return attr }
    guard String(attr.characters).contains(mathTokenStart) else { return attr }

    var out = AttributedString()
    var cursor = attr.startIndex
    while cursor < attr.endIndex {
      guard let start = attr.characters[cursor...].firstIndex(of: mathTokenStart),
            let end = attr.characters[start...].firstIndex(of: mathTokenEnd) else {
        out.append(AttributedString(attr[cursor..<attr.endIndex]))
        break
      }
      let afterEnd = attr.characters.index(after: end)
      let inner = String(attr.characters[attr.characters.index(after: start)..<end])
      if inner.first == "I", let idx = Int(inner.dropFirst()), inlineMath.indices.contains(idx) {
        if cursor < start {
          out.append(AttributedString(attr[cursor..<start]))
        }
        var mathPiece = AttributedString(inlineMath[idx])
        let container = attr[start..<afterEnd].runs.first?.attributes ?? AttributeContainer()
        mathPiece.mergeAttributes(container)
        mathPiece.inlineMath = inlineMath[idx]
        out.append(mathPiece)
        cursor = afterEnd
      } else {
        out.append(AttributedString(attr[cursor..<afterEnd]))
        cursor = afterEnd
      }
    }
    return out
  }

  /// Extracts `$$...$$`, `\[...\]`, `$...$`, and `\(...\)` outside code fences, code spans and URLs.
  static func extractMath(_ text: String) -> ExtractedMath {
    guard text.contains("$") || text.contains("\\(") || text.contains("\\[") else {
      return ExtractedMath(text: text, inline: [], block: [])
    }

    var out = ""
    out.reserveCapacity(text.count)
    var inlineFormulas: [String] = []
    var blockFormulas: [String] = []

    let chars = Array(text)
    let n = chars.count
    var i = 0
    var atLineStart = true
    var inFence: Character? = nil
    var fenceLen = 0
    var inlineCodeTicks = 0

    func appendBlockToken(_ latex: String) {
      let trimmed = latex.trimmingCharacters(in: .whitespacesAndNewlines)
      let idx = blockFormulas.count
      blockFormulas.append(trimmed)
      if !out.isEmpty && !out.hasSuffix("\n") { out.append("\n") }
      out.append("\(mathTokenStart)B\(idx)\(mathTokenEnd)")
    }

    while i < n {
      let ch = chars[i]

      if atLineStart && inlineCodeTicks == 0 {
        if let nextIdx = consumeFenceLine(chars: chars, from: i, inFence: &inFence, fenceLen: &fenceLen, out: &out) {
          i = nextIdx
          atLineStart = true
          continue
        }
      }

      if inFence != nil {
        out.append(ch)
        atLineStart = (ch == "\n")
        i += 1
        continue
      }

      if ch == "`" {
        i = consumeInlineCodeTicks(chars: chars, from: i, inlineCodeTicks: &inlineCodeTicks, out: &out)
        atLineStart = false
        continue
      }

      if inlineCodeTicks > 0 {
        out.append(ch)
        atLineStart = (ch == "\n")
        i += 1
        continue
      }

      if ch == "]" && i + 1 < n && chars[i + 1] == "(" {
        i = consumeLinkDestination(chars: chars, from: i, out: &out)
        atLineStart = false
        continue
      }

      if ch == "\\" && i + 1 < n && chars[i + 1] == "[" {
        var j = i + 2
        var found: Int? = nil
        while j + 1 < n {
          if chars[j] == "\\" && chars[j + 1] == "]" { found = j; break }
          j += 1
        }
        if let close = found {
          let content = String(chars[(i + 2)..<close])
          if !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            appendBlockToken(content)
            i = close + 2
            atLineStart = false
            continue
          }
        }
      }

      if ch == "\\" && i + 1 < n && chars[i + 1] == "(" {
        var j = i + 2
        var found: Int? = nil
        while j + 1 < n {
          if chars[j] == "\n" && j + 1 < n && chars[j + 1] == "\n" { break }
          if chars[j] == "\\" && chars[j + 1] == ")" { found = j; break }
          j += 1
        }
        if let close = found {
          let content = String(chars[(i + 2)..<close]).trimmingCharacters(in: .whitespacesAndNewlines)
          if !content.isEmpty {
            let idx = inlineFormulas.count
            inlineFormulas.append(content)
            out.append("\(mathTokenStart)I\(idx)\(mathTokenEnd)")
            i = close + 2
            atLineStart = false
            continue
          }
        }
      }

      if ch == "\\" && i + 1 < n && chars[i + 1] == "$" {
        out.append("\\")
        out.append("$")
        atLineStart = false
        i += 2
        continue
      }

      if ch == "$" && i + 1 < n && chars[i + 1] == "$" {
        var j = i + 2
        var found: Int? = nil
        while j + 1 < n {
          if chars[j] == "\\" && j + 1 < n { j += 2; continue }
          if chars[j] == "$" && chars[j + 1] == "$" { found = j; break }
          j += 1
        }
        if let close = found {
          let content = String(chars[(i + 2)..<close])
          if !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            appendBlockToken(content)
            i = close + 2
            atLineStart = false
            continue
          }
        }
      }

      if ch == "$" && i + 1 < n && chars[i + 1] != "$" && !chars[i + 1].isWhitespace && !chars[i + 1].isNewline {
        var j = i + 1
        var found: Int? = nil
        while j < n {
          let c = chars[j]
          if c == "\n" && j + 1 < n && chars[j + 1] == "\n" { break }
          if c == "\\" && j + 1 < n { j += 2; continue }
          if c == "$" {
            let prev = chars[j - 1]
            let next: Character? = j + 1 < n ? chars[j + 1] : nil
            let nextIsDigit = next?.isASCII == true && next?.isNumber == true
            if !prev.isWhitespace && !prev.isNewline && !nextIsDigit && next != "$" {
              found = j
              break
            }
          }
          j += 1
        }
        if let close = found {
          let content = String(chars[(i + 1)..<close])
          if !content.isEmpty {
            let idx = inlineFormulas.count
            inlineFormulas.append(content)
            out.append("\(mathTokenStart)I\(idx)\(mathTokenEnd)")
            i = close + 1
            atLineStart = false
            continue
          }
        }
      }

      out.append(ch)
      atLineStart = (ch == "\n")
      i += 1
    }

    return ExtractedMath(text: out, inline: inlineFormulas, block: blockFormulas)
  }

  // MARK: Shared scanner helpers

  private static func consumeFenceLine(
    chars: [Character],
    from i: Int,
    inFence: inout Character?,
    fenceLen: inout Int,
    out: inout String
  ) -> Int? {
    let n = chars.count
    var j = i
    var spaces = 0
    while j < n && chars[j] == " " && spaces < 4 { j += 1; spaces += 1 }
    guard spaces < 4 && j < n && (chars[j] == "`" || chars[j] == "~") else { return nil }
    let marker = chars[j]
    var k = j
    while k < n && chars[k] == marker { k += 1 }
    let count = k - j
    guard count >= 3 else { return nil }

    if let active = inFence {
      if active == marker && count >= fenceLen {
        var tail = k
        while tail < n && (chars[tail] == " " || chars[tail] == "\t") { tail += 1 }
        if tail == n || chars[tail] == "\n" {
          inFence = nil
          fenceLen = 0
        }
      }
    } else {
      inFence = marker
      fenceLen = count
    }
    var lineEnd = k
    while lineEnd < n && chars[lineEnd] != "\n" { lineEnd += 1 }
    if lineEnd < n { lineEnd += 1 }
    out.append(contentsOf: chars[i..<lineEnd])
    return lineEnd
  }

  private static func consumeInlineCodeTicks(
    chars: [Character],
    from i: Int,
    inlineCodeTicks: inout Int,
    out: inout String
  ) -> Int {
    let n = chars.count
    var k = i
    while k < n && chars[k] == "`" { k += 1 }
    let count = k - i
    if inlineCodeTicks == 0 {
      inlineCodeTicks = count
    } else if inlineCodeTicks == count {
      inlineCodeTicks = 0
    }
    out.append(contentsOf: chars[i..<k])
    return k
  }

  private static func consumeLinkDestination(chars: [Character], from i: Int, out: inout String) -> Int {
    let n = chars.count
    out.append("]")
    out.append("(")
    var idx = i + 2
    var depth = 1
    while idx < n && depth > 0 {
      let c = chars[idx]
      out.append(c)
      if c == "\\" && idx + 1 < n {
        idx += 1
        out.append(chars[idx])
      } else if c == "(" {
        depth += 1
      } else if c == ")" {
        depth -= 1
      } else if c == "\n" {
        depth = 0
      }
      idx += 1
    }
    return idx
  }

  private static func isMarkdownPunctuation(_ ch: Character?) -> Bool {
    guard let ch else { return false }
    return ch.unicodeScalars.allSatisfy { scalar in
      switch scalar.properties.generalCategory {
      case .connectorPunctuation, .dashPunctuation, .openPunctuation, .closePunctuation,
           .initialPunctuation, .finalPunctuation, .otherPunctuation,
           .mathSymbol, .currencySymbol, .modifierSymbol, .otherSymbol:
        return true
      default:
        return false
      }
    }
  }

  private static func isNonSpaceNonPunct(_ ch: Character?) -> Bool {
    guard let ch else { return false }
    if ch.isWhitespace || ch.isNewline { return false }
    return !isMarkdownPunctuation(ch)
  }

  private static func isWideOrCJKPunctuation(_ ch: Character?) -> Bool {
    guard let value = ch?.unicodeScalars.first?.value else { return false }
    return wide(ch) || (0x2018...0x2027).contains(value) || (0x3000...0x303F).contains(value)
  }
}
