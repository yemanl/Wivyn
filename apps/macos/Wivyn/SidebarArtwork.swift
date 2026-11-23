import AppKit
import SwiftUI

struct Seal: View {
  let name: String
  var body: some View {
    let hue = Palette.seal(name)
    // A seal pressed lightly: the initial in the italic voice inside a hairline frame, the ink barely on the paper.
    Initial(letter: String(name.prefix(1).uppercased()), font: Typeface.italicFont(11.5))
      .fill(hue)
      .frame(width: 18, height: 18)
      .background(hue.opacity(0.1), in: .rect(cornerRadius: 5))
      .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(hue.opacity(0.55), lineWidth: 0.75))
      .accessibilityHidden(true)
  }
}

/// A letter drawn from its glyph's outline and centred on its ink. Set as text it is centred on its advance, and an
/// italic letter leans out past that to the right, so it would sit visibly off the middle of its seal.
private struct Initial: Shape {
  /// The letter's outline, its ink centred on the origin.
  private let outline: Path

  init(letter: String, font: NSFont) {
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: letter, attributes: [.font: font]))
    let glyphs = CGMutablePath()
    for run in CTLineGetGlyphRuns(line) as? [CTRun] ?? [] {
      // A Chinese initial comes from the cascade, so each run draws with its own font.
      guard let rawFont = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName],
            CFGetTypeID(rawFont as CFTypeRef) == CTFontGetTypeID()
      else { continue }
      let runFont = unsafeBitCast(rawFont as CFTypeRef, to: CTFont.self)
      let count = CTRunGetGlyphCount(run)
      var ids = [CGGlyph](repeating: 0, count: count), positions = [CGPoint](repeating: .zero, count: count)
      CTRunGetGlyphs(run, CFRange(location: 0, length: count), &ids)
      CTRunGetPositions(run, CFRange(location: 0, length: count), &positions)
      for (glyph, position) in zip(ids, positions) {
        if let path = CTFontCreatePathForGlyph(runFont, glyph, nil) {
          glyphs.addPath(path, transform: CGAffineTransform(translationX: position.x, y: position.y))
        }
      }
    }
    // Glyphs are drawn y-up; the view is y-down.
    let flipped = Path(glyphs).applying(CGAffineTransform(scaleX: 1, y: -1))
    let ink = flipped.boundingRect
    outline = flipped.applying(CGAffineTransform(translationX: -ink.midX, y: -ink.midY))
  }

  func path(in rect: CGRect) -> Path { outline.applying(CGAffineTransform(translationX: rect.midX, y: rect.midY)) }
}

/// A conversation title, its woven vine while Wivyn works on it, and a menu on hover or keyboard focus.

@MainActor enum RelativeTime {
  private static var cachedDay: Int?
  private static var cache: [String: String] = [:]

  static func short(_ iso: String) -> String {
    let calendar = Calendar.current
    let day = calendar.ordinality(of: .day, in: .era, for: Date()) ?? 0
    if cachedDay != day {
      cachedDay = day
      cache.removeAll(keepingCapacity: true)
    }
    if let hit = cache[iso] { return hit }
    guard let date = try? Date(iso, strategy: .iso8601) else {
      cache[iso] = ""
      return ""
    }
    let formatted: String
    if calendar.isDateInToday(date) {
      formatted = date.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute())
    } else if calendar.isDateInYesterday(date) {
      formatted = "昨天"
    } else {
      formatted = date.formatted(.dateTime.month(.defaultDigits).day())
    }
    if cache.count >= 512 { cache.removeAll(keepingCapacity: true) }
    cache[iso] = formatted
    return formatted
  }
}
