import Foundation

extension Markdown {
  /// Returns true if bytes `[start..<end)` contain any Markdown inline metacharacter or newline/tab.
  @inline(__always)
  static func hasAnyInlineSpecialOrNewline(_ base: UnsafePointer<UInt8>, _ start: Int, _ end: Int) -> Bool {
    var i = start
    while i < end {
      switch base[i] {
      case 0x0A, 0x0D, 0x09,
           0x2A, 0x5F, 0x60, 0x5B, 0x5D, 0x3C, 0x5C, 0x7E, 0x24, 0x26, 0x21, 0x7C:
        return true
      case 0x3A:
        if i + 2 < end && base[i + 1] == 0x2F && base[i + 2] == 0x2F { return true }
      default:
        break
      }
      i += 1
    }
    return false
  }

  private static let boldContainer: AttributeContainer = {
    var c = AttributeContainer(); c.inlinePresentationIntent = .stronglyEmphasized; return c
  }()
  private static let codeContainer: AttributeContainer = {
    var c = AttributeContainer(); c.inlinePresentationIntent = .code; return c
  }()
  private static let boldCodeContainer: AttributeContainer = {
    var c = AttributeContainer(); c.inlinePresentationIntent = [.stronglyEmphasized, .code]; return c
  }()
  private static let strikeContainer: AttributeContainer = {
    var c = AttributeContainer(); c.inlinePresentationIntent = .strikethrough; return c
  }()

  @inline(__always)
  static func decodeUTF8Bytes(_ base: UnsafePointer<UInt8>, _ start: Int, _ end: Int) -> String {
    String(decoding: UnsafeBufferPointer(start: base + start, count: end - start), as: UTF8.self)
  }

  /// Parses a single line containing plain text + non-nested `` `code` ``, `**bold**`, `~~strike~~`, and `[label](url)`
  /// links directly into an `AttributedString` without invoking Foundation's CommonMark parser.
  static func tryParseSimpleInline(
    _ base: UnsafePointer<UInt8>,
    _ start: Int,
    _ end: Int,
    live: Bool
  ) -> AttributedString? {
    // Reject newlines, tabs, underscores, angle brackets, escapes, math, HTML entities, images, pipes.
    var i = start
    while i < end {
      switch base[i] {
      case 0x0A, 0x0D, 0x09, 0x5F, 0x3C, 0x5C, 0x24, 0x26, 0x21, 0x7C:
        return nil
      default:
        break
      }
      i += 1
    }

    var out = AttributedString()
    var segStart = start
    var boldOpen = false
    var p = start

    func flushPlain(_ stop: Int) {
      guard stop > segStart else { return }
      let s = decodeUTF8Bytes(base, segStart, stop)
      out.append(boldOpen ? AttributedString(s, attributes: boldContainer) : AttributedString(s))
    }

    while p < end {
      let b = base[p]
      if b == 0x60 { // '`'
        if p + 1 < end && base[p + 1] == 0x60 { return nil }
        var close = p + 1
        while close < end && base[close] != 0x60 { close += 1 }
        if close == end {
          if !live { return nil }
          flushPlain(p)
          if p + 1 < end {
            out.append(AttributedString(decodeUTF8Bytes(base, p + 1, end), attributes: boldOpen ? boldCodeContainer : codeContainer))
          }
          segStart = end
          p = end
          break
        }
        if close == p + 1 || base[p + 1] == 0x20 || base[close - 1] == 0x20 { return nil }
        flushPlain(p)
        out.append(AttributedString(decodeUTF8Bytes(base, p + 1, close), attributes: boldOpen ? boldCodeContainer : codeContainer))
        p = close + 1
        segStart = p
        continue
      }
      if b == 0x2A { // '*'
        guard p + 1 < end && base[p + 1] == 0x2A else { return nil }
        if p + 2 < end && base[p + 2] == 0x2A { return nil }
        if live && p + 2 == end && !boldOpen { return nil }
        if !boldOpen {
          if p + 2 >= end || base[p + 2] == 0x20 { return nil }
        } else if p > start && base[p - 1] == 0x20 {
          return nil
        }
        flushPlain(p)
        boldOpen.toggle()
        p += 2
        segStart = p
        continue
      }
      if b == 0x7E { // '~' -> only non-nested `~~text~~`
        guard !boldOpen, p + 1 < end && base[p + 1] == 0x7E else { return nil }
        if p + 2 < end && base[p + 2] == 0x7E { return nil }
        var close = p + 2
        while close + 1 < end && !(base[close] == 0x7E && base[close + 1] == 0x7E) {
          if base[close] == 0x2A || base[close] == 0x60 || base[close] == 0x5B { return nil }
          close += 1
        }
        guard close + 1 < end && base[close] == 0x7E && base[close + 1] == 0x7E && close > p + 2 else { return nil }
        if base[p + 2] == 0x20 || base[close - 1] == 0x20 { return nil }
        flushPlain(p)
        out.append(AttributedString(decodeUTF8Bytes(base, p + 2, close), attributes: strikeContainer))
        p = close + 2
        segStart = p
        continue
      }
      if b == 0x5B { // '[' -> simple `[label](https://...)` link
        guard !boldOpen else { return nil }
        var closeBr = p + 1
        while closeBr < end && base[closeBr] != 0x5D {
          if base[closeBr] == 0x5B || base[closeBr] == 0x2A || base[closeBr] == 0x60 || base[closeBr] == 0x7E { return nil }
          closeBr += 1
        }
        guard closeBr + 1 < end && base[closeBr] == 0x5D && base[closeBr + 1] == 0x28 else { return nil }
        var closePar = closeBr + 2
        while closePar < end && base[closePar] != 0x29 {
          if base[closePar] == 0x20 || base[closePar] == 0x28 { return nil }
          closePar += 1
        }
        guard closePar < end && base[closePar] == 0x29 else { return nil }
        let urlStr = decodeUTF8Bytes(base, closeBr + 2, closePar)
        guard let url = URL(string: urlStr), url.scheme != nil, !isVideoURL(url) else { return nil }
        flushPlain(p)
        var linkContainer = AttributeContainer()
        linkContainer.link = url
        out.append(AttributedString(decodeUTF8Bytes(base, p + 1, closeBr), attributes: linkContainer))
        p = closePar + 1
        segStart = p
        continue
      }
      if b == 0x5D { return nil }
      if b == 0x3A && p + 2 < end && base[p + 1] == 0x2F && base[p + 2] == 0x2F { return nil }
      p += 1
    }
    if boldOpen && !live { return nil }
    flushPlain(end)
    return out
  }

  private static let videoExtensions: Set<String> = ["mp4", "mov", "m4v", "webm"]

  /// Whether a resolved media URL points to a video asset suitable for inline playback.
  public static func isVideoURL(_ url: URL) -> Bool {
    videoExtensions.contains(url.pathExtension.lowercased())
  }

  /// Detects a paragraph consisting solely of a single Markdown link to a video file (`[label](url.mp4)`).
  static func standaloneVideoLink(in slice: AttributedSubstring) -> (title: String, url: URL)? {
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

  static func resolveMediaURL(_ raw: URL) -> URL? {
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
  static func normalizeEmptyImageAlt(_ text: String) -> String {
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

  /// Whether a parsed run is an inline HTML line break (`<br>`, `<br/>`, `<br />`), never an inline code span.
  static func isHTMLBreak(_ text: String, intent: InlinePresentationIntent?) -> Bool {
    guard let intent, !intent.contains(.code) else { return false }
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard trimmed.hasPrefix("<br"), trimmed.hasSuffix(">") else { return false }
    let inner = trimmed.dropFirst(3).dropLast().replacingOccurrences(of: " ", with: "")
    return inner.isEmpty || inner == "/"
  }

  static func lineBreakRun() -> AttributedString {
    var br = AttributedString("\u{2028}")
    br.inlinePresentationIntent = .lineBreak
    return br
  }

  /// A line break inside a paragraph reads as a space in Latin text, and as nothing next to a Chinese character.
  static func inline(_ slice: AttributedSubstring, inlineMath: [String], hasSentinels: Bool = true) -> AttributedString {
    var out = AttributedString()
    for run in slice.runs {
      let intent = run.inlinePresentationIntent
      if isHTMLBreak(String(slice[run.range].characters), intent: intent) {
        out.append(lineBreakRun())
        continue
      }
      guard intent?.contains(.softBreak) == true else {
        var piece = AttributedString(slice[run.range])
        piece.presentationIntent = nil
        if hasSentinels { stripBoundarySentinels(from: &piece) }
        if !inlineMath.isEmpty {
          out.append(expandInlineMath(piece, inlineMath: inlineMath))
        } else {
          out.append(piece)
        }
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

  private static func countOccurrences(of needle: String, in text: Substring) -> Int {
    var count = 0
    var cursor = text.startIndex
    while let range = text.range(of: needle, range: cursor..<text.endIndex) {
      count += 1
      cursor = range.upperBound
    }
    return count
  }

  /// Closes what the last paragraph of arriving text has left open.
  static func mend(_ text: String) -> String {
    if countOccurrences(of: "```", in: text[...]) % 2 == 1 { return text }
    var out = text
    while out.hasSuffix("*") { out.removeLast() }

    let lastLineStart = out.lastIndex(of: "\n").map { out.index(after: $0) } ?? out.startIndex
    let lastLine = out[lastLineStart...]
    if let parenOpen = lastLine.lastIndex(of: "("),
       !lastLine[parenOpen...].contains(")"),
       parenOpen > lastLineStart,
       out[out.index(before: parenOpen)] == "]"
    {
      let closeBracket = out.index(before: parenOpen)
      if let openBracket = lastLine[..<closeBracket].lastIndex(of: "[") {
        let isImage = openBracket > lastLineStart && out[out.index(before: openBracket)] == "!"
        if isImage {
          out.removeSubrange(out.index(before: openBracket)..<out.endIndex)
        } else {
          let label = String(out[out.index(after: openBracket)..<closeBracket])
          out.replaceSubrange(openBracket..<out.endIndex, with: label)
        }
      }
    }

    let tailStart = out.range(of: "\n\n", options: .backwards)?.upperBound ?? out.startIndex
    var tailSlice = out[tailStart...]
    var ticks = 0
    for b in tailSlice.utf8 where b == 0x60 { ticks += 1 }
    if ticks % 2 == 1 {
      if out.hasSuffix("`") { out.removeLast() } else { out += "`" }
      let newTailStart = out.range(of: "\n\n", options: .backwards)?.upperBound ?? out.startIndex
      tailSlice = out[newTailStart...]
    }
    if countOccurrences(of: "**", in: tailSlice) % 2 == 1 { out += "**" }
    return out
  }
}
