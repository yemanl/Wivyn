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

  /// Friendly display label for a node scope path; internal exploration sandboxes are labelled gracefully.
  static func scopeLabel(_ scope: String) -> String {
    if isSandboxScope(scope) { return "探索沙盒" }
    let name = URL(filePath: scope).lastPathComponent
    return name.isEmpty ? scope : name
  }

  static func isSandboxScope(_ scope: String) -> Bool {
    scope.contains("/Wivyn/sandbox/")
  }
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

  var symbol: String {
    switch self {
    case .episode: "clock"
    case .concept: "book.closed"
    case .belief: "quote.opening"
    case .procedure: "list.bullet"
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

  var symbol: String {
    switch self {
    case .value: "sparkle"
    case .taste: "leaf"
    case .habit: "arrow.triangle.2.circlepath"
    case .aversion: "minus.circle"
    }
  }

  var note: String {
    switch self {
    case .value: "做事与相处时放在心上的分寸"
    case .taste: "审美、质感与日常里的偏爱"
    case .habit: "一起磨合出来的顺手节拍"
    case .aversion: "明确避开、不愿将就的事"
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

// MARK: The core's journal, in the owner's words

/// The core journals each change with a short English line and keeps records as JSON for its own use; the page says
/// them in Chinese. Text already in Chinese (her words, or the design samples) is shown as it is.
private extension String {
  var spoken: Bool { unicodeScalars.contains { (0x4E00...0x9FFF).contains($0.value) } }

  /// The string fields of a JSON object.
  var fields: [String: String]? {
    guard let object = try? JSONSerialization.jsonObject(with: Data(utf8)) as? [String: Any] else { return nil }
    return object.compactMapValues { $0 as? String }
  }
}

extension ChangesetSummary {
  /// The core names what each changeset did; its English summary is only for the log.
  var words: String {
    switch kind {
    case .sleepConsolidate: "把白天的事理成记忆"
    case .sleepReflect: "重新想了想自己"
    case .sleepMood: "理了理心情"
    case .sleepPresence: "想好醒来要说的话"
    case .revert: "你回滚了一步"
    case .revertNight: "你退回了一夜的睡眠"
    case .revertNightPhase: "你退回了那一夜里的一步"
    case .rewind: "对话回退了，她的心智跟着退回去"
    case .rewindRevert: "随对话回退，她退回了那几轮里的变化"
    case .memoryRemember: "她记下了一件事"
    case .memoryRevise: "她改了一条记忆"
    case .ownerRevise: "你修订了一条记忆"
    case .forget:
      switch origin {
      case .owner: "你让她忘了一件事"
      case .rewind: "随对话回退，她忘了那几轮里的事"
      default: "她忘了一件事"
      }
    case .releaseConcern: "你让她放下了一件心事"
    case .viewPresence: "你看到了她醒来时的那句话"
    case .explorationBudget: "你调整了她的探索预算"
    case .introspect: "她回想了刚才的对话"
    case .settle: "她的心情随刚才的对话落定了"
    case .introspectionTruncated: "她回想刚才的对话时没想完，没有采用"
    case .introspectionMalformed: "她回想刚才的对话时出了岔子，没有采用"
    case .weaveCues: "她把相近的记忆连在了一起"
    case .pruneCues: "她清掉了过时的联想"
    case .skillDraft: "她在探索里写了一个 Skill 草稿，想给你看"
    case .curiosityOpen: "她出门那趟被打断了，问题先留着"
    case .curiosityExploring: "她出门去弄明白一件事"
    case .curiosityAnswered: "她弄明白了想弄明白的事"
    }
  }
}

extension OpView {
  private static let things = [
    "nodes": "一条记忆", "edges": "一处联系", "triggers": "一条想起的线索", "evidence": "一段原话", "tombstones": "一处遗忘",
    "mood": "心情", "appraisals": "一次感受", "concerns": "一件心事", "narrative": "她的自述", "autobiography": "她的经历",
    "dispositions": "一种性情", "stances": "一个看法", "expectations": "一个期待", "relationship": "你们的关系",
    "relationship_events": "你们之间的一件事", "presence": "醒来时的那句话", "curiosities": "一个想弄明白的问题",
    "workspace": "眼前的事", "exploration_settings": "探索预算",
  ]
  /// The fields that say what a record is, in the order they are looked for.
  private static let heads = ["title", "summary", "statement", "text", "felt", "position", "claim", "question", "quote", "term", "scene"]

  /// What the op did: 添了一条记忆, 改了她的自述.
  var words: String {
    if summary.spoken { return summary }
    return (before == nil ? "添了" : after == nil ? "去掉了" : "改了") + (Self.things[op] ?? module.word + "里的一处记录")
  }

  /// The conversation of an exploration this op moved, for a curiosity she went out on.
  var exploration: ConversationId? { op == "curiosities" ? after?.fields?["exploration"] : nil }

  var beforeText: String? { Self.text(before) }
  var afterText: String? { Self.text(after) }
  /// Whether there is anything in it for the owner to read: links and indexes carry no words.
  var readable: Bool { beforeText != nil || afterText != nil }

  private static func text(_ value: String?) -> String? {
    guard let value else { return nil }
    guard let fields = value.fields else { return value.spoken ? value : nil }
    return heads.lazy.compactMap { fields[$0] }.first { !$0.isEmpty } ?? fields["content"]
  }
}

extension RejectedOpView {
  /// Why a check turned it away, or why a revert left it.
  var because: String {
    if reason.spoken { return reason }
    return switch reason {
    case "changed_after_changeset": "之后又有改动用上了它，留着没动。"
    case "later_dependent_object": "后来的记录靠着它，留着没动。"
    case "state_differs": "它现在的样子和当时不一样了，没有硬改。"
    case "rewound": "那几轮对话已经回退了。"
    case "temperament_requires_sleep", "sensitivity_requires_sleep": "性情上的变化要等她睡一觉再定。"
    case "atomic_group_partial", "relationship_group_rejected": "同一组里有别的没过，这条也一起不要了。"
    case "expired": "已经过期了。"
    case "participant_unavailable": "那一部分当时没在运转。"
    case "model_output_truncated": "模型的回答被截断了。"
    case "presence_requires_worthy_source": "醒来要说的话得有值得说的由头。"
    case "summary_requires_underlying_evidence", "episode_not_listed_as_support": "找不到撑得住它的经历。"
    case "reflection_requires_independent_episodes": "得从不止一回的经历里才能得出。"
    case "reverted_reflection": "这个结论你修掉过。"
    default: "没过校验。"
    }
  }
}

extension VisibilityEvent {
  /// What happened beyond its kind, in a sentence, when the core said more.
  var account: String? {
    guard let fields = detail.fields else { return detail.spoken ? detail : nil }
    switch kind {
    case .tamper:
      if let module = fields["module"].flatMap(MindModule.init(rawValue:)) { return "「\(module.word)」的内容和她最后一次记下的对不上。" }
      return "她的变更记录前后接不上了。"
    case .escape:
      return fields["project"].map { "那次探索期间，项目「\(URL(fileURLWithPath: $0).lastPathComponent)」里的文件变了。" }
    case .forgetUnreachable: return "那段对话压缩过，压缩后的摘要里还留着这件事，摘不掉。"
    default: return nil
    }
  }

  /// The conversation it happened in, for the events that name one.
  var conversationId: ConversationId? {
    guard [.escape, .forgetUnreachable].contains(kind) else { return nil }
    return detail.fields?["conversationId"]
  }
}
