import Foundation

/// Splits a single Wivyn reply into one or more consecutive chat bubbles using standalone `[[next]]` markers.
///
/// Design invariants:
/// - Markers inside fenced code blocks (`` ``` `` or `~~~`) are never treated as bubble boundaries.
/// - While `live == true`, an incomplete trailing marker prefix on the final line (e.g. `\n[[ne`) is withheld so the
///   user never sees half a delimiter flash at the bottom of a streaming bubble.
/// - Empty bubbles caused by leading/trailing/repeated markers are dropped; an all-empty input yields `[]`.
public enum WivynBubbleSplitter {
  public static let marker = "[[next]]"

  public static func split(_ text: String, live: Bool = false) -> [String] {
    guard !text.isEmpty else { return [] }

    let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
    var bubbles: [String] = []
    var current: [Substring] = []
    var fenceChar: Character?
    var fenceLength = 0

    for (index, line) in lines.enumerated() {
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      let isLastLine = index == lines.count - 1

      if let activeFence = fenceChar {
        if isClosingFence(trimmed, char: activeFence, minLength: fenceLength) {
          fenceChar = nil
          fenceLength = 0
        }
        current.append(line)
        continue
      }

      if let opening = openingFence(trimmed) {
        fenceChar = opening.char
        fenceLength = opening.length
        current.append(line)
        continue
      }

      if trimmed == marker {
        flush(&current, into: &bubbles)
        continue
      }

      // While streaming, hold back a partial standalone `[[next]]` prefix on the trailing line so it never flickers.
      if live && isLastLine && isPartialMarkerPrefix(trimmed) {
        continue
      }

      current.append(line)
    }

    flush(&current, into: &bubbles)
    return bubbles
  }

  /// Strips `[[next]]` markers cleanly into paragraph breaks for plain-text copy, quoting, or bookmarks.
  public static func plainText(_ text: String) -> String {
    let parts = split(text, live: false)
    return parts.isEmpty ? text.trimmingCharacters(in: .whitespacesAndNewlines) : parts.joined(separator: "\n\n")
  }

  private static func flush(_ lines: inout [Substring], into bubbles: inout [String]) {
    let joined = lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    lines.removeAll(keepingCapacity: true)
    if !joined.isEmpty {
      bubbles.append(joined)
    }
  }

  private static func isPartialMarkerPrefix(_ trimmed: String) -> Bool {
    guard !trimmed.isEmpty, trimmed.count < marker.count else { return false }
    return marker.hasPrefix(trimmed)
  }

  private static func openingFence(_ trimmed: String) -> (char: Character, length: Int)? {
    guard let first = trimmed.first, first == "`" || first == "~" else { return nil }
    let count = trimmed.prefix(while: { $0 == first }).count
    guard count >= 3 else { return nil }
    // Backtick info strings cannot contain backticks in CommonMark.
    if first == "`", trimmed.dropFirst(count).contains("`") { return nil }
    return (first, count)
  }

  private static func isClosingFence(_ trimmed: String, char: Character, minLength: Int) -> Bool {
    guard trimmed.first == char else { return false }
    let count = trimmed.prefix(while: { $0 == char }).count
    return count >= minLength && trimmed.dropFirst(count).isEmpty
  }
}
