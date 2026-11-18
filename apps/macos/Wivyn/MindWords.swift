import Foundation
import WivynKit

/// The words the mind page speaks in. The page carries no figures at all (no counts, scores or clock times), so
/// days are named the way one names them aloud — 今天, 前天, 星期二, 十一月九日 — and times by the part of the day.
enum MindWords {
  private static let calendar = Calendar.current
  private static let digits = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"]
  private static let weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"]

  /// A local calendar date (`2026-11-18`) or an instant.
  static func date(_ text: String) -> Date? {
    if text.count == 10 {
      let parts = text.split(separator: "-").compactMap { Int($0) }
      guard parts.count == 3 else { return nil }
      return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }
    return (try? Date(text, strategy: .iso8601)) ?? (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
  }

  static func day(_ text: String, now: Date = .now) -> String { date(text).map { day($0, now: now) } ?? "" }

  static func day(_ date: Date, now: Date = .now) -> String {
    let from = calendar.startOfDay(for: date), today = calendar.startOfDay(for: now)
    let gap = calendar.dateComponents([.day], from: from, to: today).day ?? 0
    switch gap {
    case 0: return "今天"
    case 1: return "昨天"
    case 2: return "前天"
    case 3..<7: return weekdays[calendar.component(.weekday, from: date) - 1]
    default:
      let parts = calendar.dateComponents([.year, .month, .day], from: date)
      let monthDay = number(parts.month ?? 1) + "月" + number(parts.day ?? 1) + "日"
      return parts.year == calendar.component(.year, from: now) ? monthDay : year(parts.year ?? 0) + "年" + monthDay
    }
  }

  /// The part of the day an instant fell in.
  static func time(_ text: String) -> String {
    guard let date = date(text) else { return "" }
    return switch calendar.component(.hour, from: date) {
    case 0..<5: "凌晨"
    case 5..<8: "清晨"
    case 8..<11: "上午"
    case 11..<13: "中午"
    case 13..<17: "下午"
    case 17..<19: "傍晚"
    case 19..<23: "夜里"
    default: "深夜"
    }
  }

  /// When she last slept, as one says it: 昨夜, 今天清晨, 星期二夜里.
  static func slept(_ text: String, now: Date = .now) -> String {
    guard let date = date(text) else { return "" }
    let named = day(date, now: now), part = time(text)
    if named == "昨天", ["夜里", "深夜", "凌晨"].contains(part) { return "昨夜" }
    return named + part
  }

  /// One to ninety-nine in characters: 九, 十, 十一, 二十, 三十一.
  static func number(_ value: Int) -> String {
    switch value {
    case 0..<10: digits[value]
    case 10: "十"
    case 11..<20: "十" + digits[value % 10]
    default: digits[value / 10] + "十" + (value % 10 == 0 ? "" : digits[value % 10])
    }
  }

  private static func year(_ value: Int) -> String { String(value).compactMap(\.wholeNumberValue).map { digits[$0] }.joined() }
}

extension NodeKind {
  var word: String {
    switch self {
    case .episode: "经历"
    case .concept: "认识"
    case .belief: "看法"
    case .procedure: "做法"
    }
  }
}

extension NodeSource {
  /// Where a node came from, said to the owner.
  var word: String {
    switch self {
    case .told: "你告诉她的"
    case .observed: "她看到的"
    case .inferred: "她推断的"
    case .reflected: "她在睡眠里想通的"
    }
  }
}

extension EdgeKind {
  /// How the other node stands to this one.
  func word(outgoing: Bool) -> String {
    switch (self, outgoing) {
    case (.evokes, true): "让她想起"
    case (.evokes, false): "由它想起"
    case (.causedBy, true): "起因是"
    case (.causedBy, false): "引出了"
    case (.refines, true): "细化了"
    case (.refines, false): "被细化为"
    case (.contradicts, _): "和它相抵"
    case (.relatesTo, _): "相关"
    case (.similarCue, _): "想起的时机相近"
    case (.coActivated, _): "常一起想起"
    }
  }
}

extension ChangesetOrigin {
  var word: String {
    switch self {
    case .turn: "回合"
    case .sleep: "睡眠"
    case .tool: "工具"
    case .owner: "你"
    case .rewind: "回退"
    case .explore: "探索"
    }
  }

  var symbol: String {
    switch self {
    case .turn: "bubble.left"
    case .sleep: "moon"
    case .tool: "pencil.line"
    case .owner: "person"
    case .rewind: "arrow.uturn.backward"
    case .explore: "binoculars"
    }
  }
}

extension MindModule {
  var word: String {
    switch self {
    case .memory: "记忆"
    case .emotion: "心境"
    case .`self`: "自我"
    case .pulse: "脉搏"
    }
  }
}

extension ConcernView.Status {
  var word: String {
    switch self {
    case .open: "惦记着"
    case .surfaced: "提起过"
    case .resolved: "了结了"
    case .released: "放下了"
    case .dormant: "先搁着"
    }
  }
}

extension DispositionView.Kind {
  var word: String {
    switch self {
    case .taste: "喜欢"
    case .habit: "习惯"
    case .value: "在意"
    case .aversion: "不喜欢"
    }
  }
}

extension MindDay.Tone {
  var word: String {
    switch self {
    case .low: "低落"
    case .even: "平静"
    case .bright: "明朗"
    }
  }
}

extension VisibilityEvent.Kind {
  var word: String {
    switch self {
    case .tamper: "心智库在 Wivyn 之外被改过"
    case .escape: "探索越出了她的沙盒"
    case .mindBackoff: "内省一直没成，先歇一会儿再试"
    case .mindRecovered: "内省恢复了"
    case .compactionDegraded: "压缩上下文时没等到模型，用了本地摘要"
    case .forgetUnreachable: "有一段已压缩的上下文里，这次遗忘摘不掉"
    }
  }

  var symbol: String {
    switch self {
    case .tamper: "exclamationmark.shield"
    case .escape: "rectangle.portrait.and.arrow.right"
    case .mindBackoff: "pause"
    case .mindRecovered: "checkmark"
    case .compactionDegraded: "rectangle.compress.vertical"
    case .forgetUnreachable: "eye.slash"
    }
  }

  /// Tampering and escape are what the owner must see; the rest is weather.
  var alarming: Bool { self == .tamper || self == .escape }
}
