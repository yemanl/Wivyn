import Foundation
import Synchronization

/// Editorial Chinese calendar & quiet-hour phrasing for transcript section headers and the StartPage resume sheet.
public enum EditorialTime {
  public struct SectionHeader: Equatable, Sendable {
    public let title: String
    public let subtitle: String?
    public let major: Bool

    public init(title: String, subtitle: String?, major: Bool) {
      self.title = title
      self.subtitle = subtitle
      self.major = major
    }
  }

  private static let chineseMonths = [
    "", "一月", "二月", "三月", "四月", "五月", "六月",
    "七月", "八月", "九月", "十月", "十一月", "十二月",
  ]

  /// Returns an editorial header for the opening turn of a conversation (`previous == nil`),
  /// whenever the conversation crosses a calendar day, moves into a new time-of-day period after >= 30 minutes,
  /// or pauses for at least two hours.
  public static func divider(
    from previous: Date?,
    to current: Date,
    calendar: Calendar = .current
  ) -> SectionHeader? {
    let period = periodWord(for: current, calendar: calendar)

    // Opening header for the very first turn of the transcript page.
    guard let previous else {
      let dayTitle = chineseDate(for: current, calendar: calendar)
      return SectionHeader(title: "\(dayTitle) · \(period)", subtitle: nil, major: true)
    }

    let delta = current.timeIntervalSince(previous)
    guard delta > 0 else { return nil }

    let sameDay = calendar.isDate(previous, inSameDayAs: current)

    if !sameDay {
      let dayTitle = chineseDate(for: current, calendar: calendar)
      let subtitle = gapNote(seconds: delta, previous: previous, current: current, calendar: calendar)
      return SectionHeader(title: "\(dayTitle) · \(period)", subtitle: subtitle, major: true)
    }

    let prevPeriod = periodWord(for: previous, calendar: calendar)
    if delta >= 2 * 3600 {
      let hours = Int((delta / 3600).rounded())
      return SectionHeader(title: "\(period) · 隔了\(chineseSmallCount(hours))小时", subtitle: nil, major: false)
    }
    if prevPeriod != period && delta >= 30 * 60 {
      let minutes = Int((delta / 60).rounded())
      let span = minutes >= 60 ? "隔了\(chineseSmallCount(Int((delta / 3600).rounded())))小时" : "隔了 \(minutes) 分钟"
      return SectionHeader(title: "\(period) · \(span)", subtitle: nil, major: false)
    }

    return nil
  }

  /// Warm time stamp for the StartPage "open page on desk corner" resume card.
  public static func resumeStamp(updatedAt iso: String, now: Date = .now, calendar: Calendar = .current) -> String {
    guard let date = parseISO(iso) else { return "上次停笔" }
    let delta = max(0, now.timeIntervalSince(date))
    let period = periodWord(for: date, calendar: calendar)
    if delta < 120 { return "刚刚停笔 · \(period)" }
    if delta < 3600 { return "\(Int(delta / 60)) 分钟前停笔 · \(period)" }
    if delta < 24 * 3600 { return "\(Int(delta / 3600)) 小时前停笔 · \(period)" }
    if calendar.isDateInYesterday(date) { return "昨\(period)停笔" }
    return "\(chineseDate(for: date, calendar: calendar)) · \(period)"
  }

  public static func periodWord(for date: Date, calendar: Calendar = .current) -> String {
    switch calendar.component(.hour, from: date) {
    case 0..<5: "深夜"
    case 5..<8: "清晨"
    case 8..<11: "上午"
    case 11..<14: "午间"
    case 14..<17: "午后"
    case 17..<20: "薄暮"
    case 20..<23: "夜里"
    default: "深夜"
    }
  }

  public static func chineseDate(for date: Date, calendar: Calendar = .current) -> String {
    let m = calendar.component(.month, from: date)
    let d = calendar.component(.day, from: date)
    let monthWord = (1...12).contains(m) ? chineseMonths[m] : "\(m)月"
    return "\(monthWord)\(chineseDay(d))"
  }

  private struct ParseCache {
    let withFrac: ISO8601DateFormatter
    let plain: ISO8601DateFormatter
    var dates: [String: Date?] = [:]

    init() {
      let f1 = ISO8601DateFormatter()
      f1.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
      self.withFrac = f1
      let f2 = ISO8601DateFormatter()
      f2.formatOptions = [.withInternetDateTime]
      self.plain = f2
    }
  }

  private static let isoCache = Mutex(ParseCache())

  public static func parseISO(_ string: String) -> Date? {
    isoCache.withLock { cache in
      if let hit = cache.dates[string] {
        return hit
      }
      let parsed = cache.withFrac.date(from: string) ?? cache.plain.date(from: string)
      if cache.dates.count >= 1024 {
        cache.dates.removeAll(keepingCapacity: true)
      }
      cache.dates[string] = parsed
      return parsed
    }
  }

  private static func gapNote(seconds: TimeInterval, previous: Date, current: Date, calendar: Calendar) -> String {
    let hours = Int((seconds / 3600).rounded())
    let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: previous), to: calendar.startOfDay(for: current)).day ?? 1
    if days == 1 {
      if hours <= 14 {
        let prevPeriod = periodWord(for: previous, calendar: calendar)
        if prevPeriod == "夜里" || prevPeriod == "深夜" {
          return "昨夜之后，隔了\(chineseSmallCount(max(1, hours)))小时"
        }
        return "隔了\(chineseSmallCount(max(1, hours)))小时再续"
      }
      return "次日\(periodWord(for: current, calendar: calendar))续写"
    }
    if days < 7 {
      return "隔了\(chineseSmallCount(days))天后再来"
    }
    return "久违重拾的一页"
  }

  private static func chineseDay(_ day: Int) -> String {
    let digits = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"]
    switch day {
    case 1...10: return day == 10 ? "初十" : "初\(digits[day])"
    case 11...19: return "十\(digits[day - 10])"
    case 20: return "二十"
    case 21...29: return "廿\(digits[day - 20])"
    case 30: return "三十"
    case 31: return "卅一"
    default: return "\(day)日"
    }
  }

  private static func chineseSmallCount(_ n: Int) -> String {
    let words = ["零", "一", "两", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二", "十三", "十四"]
    if n >= 0 && n < words.count { return words[n] }
    return "\(n)"
  }
}
