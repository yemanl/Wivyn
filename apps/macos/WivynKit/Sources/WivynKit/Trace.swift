import Foundation

/// What kind of step a tool call is in the trace. A name the app does not know (a tool added later) is `.other`.
public enum StepKind: Equatable, Sendable {
  case read, write, edit, command, process, grep, find, webSearch, webFetch, memory, todo, ask, plan, mcp, other

  public init(tool name: String) {
    switch name {
    case "read": self = .read
    case "write": self = .write
    case "edit": self = .edit
    case "bash", "powershell": self = .command
    case "process_start", "process_output", "process_kill": self = .process
    case "grep": self = .grep
    case "find": self = .find
    case "web_search": self = .webSearch
    case "web_fetch": self = .webFetch
    case "memory_search", "session_search": self = .memory
    case "todo_write": self = .todo
    case "ask_owner": self = .ask
    case "plan_ready": self = .plan
    case "tool_search", "tool_call": self = .mcp
    default: self = .other
    }
  }

  /// A question and a plan wait on the owner, so they stand as cards of their own instead of steps of a trace.
  public var isCard: Bool { self == .ask || self == .plan }
}

/// How a step stands, as far as the transcript shows.
public enum StepState: Equatable, Sendable {
  case running
  /// Wivyn waits for the owner's answer; nothing is being worked on.
  case waiting
  case done
  case failed
  /// It never finished: the turn was stopped, or the core went away, while it ran. Without this a call that lost its
  /// result would spin for ever.
  case interrupted
}

/// One piece of what a row says at its end: a count, a size, an exit code.
public struct StepMeta: Equatable, Sendable {
  public enum Tone: Equatable, Sendable { case quiet, added, removed, failed }
  public let text: String
  public let tone: Tone

  public init(_ text: String, _ tone: Tone = .quiet) {
    self.text = text
    self.tone = tone
  }
}

/// A tool call as the trace reads it: what it did, to what, how it stands, and its output in the shape it has.
public struct Step: Sendable {
  public let tool: TranscriptItem.Tool
  public let kind: StepKind

  public init(_ tool: TranscriptItem.Tool) {
    self.tool = tool
    kind = StepKind(tool: tool.name)
  }

  public var state: StepState {
    switch tool.status {
    case .done: .done
    case .error: .failed
    case .pending, .running: tool.live ? (kind == .ask ? .waiting : .running) : .interrupted
    }
  }

  /// What the step did, for a settled row.
  public var verb: String { words.done }
  /// What it is doing, for the line that shows the run while it is live.
  public var doing: String { words.doing }

  private var words: (done: String, doing: String) {
    switch kind {
    case .read: ("读取", "正在读取")
    case .write: ("写入", "正在写入")
    case .edit: ("编辑", "正在编辑")
    case .command: ("运行", "正在运行")
    case .process:
      switch tool.name {
      case "process_start": ("后台运行", "正在启动")
      case "process_kill": ("停止进程", "正在停止进程")
      default: ("查看输出", "正在等输出")
      }
    case .grep: ("搜索", "正在搜索")
    case .find: ("查找", "正在查找")
    case .webSearch: ("搜索网页", "正在搜索网页")
    case .webFetch: ("打开", "正在打开")
    case .memory: tool.name == "session_search" ? ("翻旧对话", "正在翻旧对话") : ("翻记忆", "正在翻记忆")
    case .todo: ("更新任务清单", "正在更新任务清单")
    case .ask: ("问你", "等你回答")
    case .plan: ("交出计划", "正在写计划")
    case .mcp: tool.name == "tool_search" ? ("查找工具", "正在查找工具") : ("调用", "正在调用")
    case .other: (tool.name, "正在调用 \(tool.name)")
    }
  }

  /// What the step worked on: a path, a command, a pattern, a query or an address.
  public var target: String {
    let arguments = tool.arguments
    switch kind {
    case .read, .write, .edit: return arguments["path"]?.string ?? ""
    case .command: return Step.firstLine(arguments["command"]?.string ?? "")
    case .process: return Step.firstLine(arguments["command"]?.string ?? arguments["id"]?.string ?? "")
    case .grep, .find: return arguments["pattern"]?.string ?? ""
    case .webSearch, .memory: return arguments["query"]?.string ?? ""
    case .webFetch: return Step.address(arguments["url"]?.string ?? "")
    case .mcp: return arguments["name"]?.string ?? arguments["query"]?.string ?? ""
    case .todo, .ask, .plan: return ""
    case .other:
      guard case .object(let object) = arguments else { return "" }
      return object.keys.sorted().lazy.compactMap { object[$0]?.string }.first.map(Step.firstLine) ?? ""
    }
  }

  /// The target as short as it can be and still be recognised: a file's name rather than its path.
  public var shortTarget: String {
    switch kind {
    case .read, .write, .edit: (target as NSString).lastPathComponent
    default: target
    }
  }

  /// What the row says at its end once the step has settled.
  public var meta: [StepMeta] {
    switch state {
    case .running, .waiting: return []
    case .interrupted: return [StepMeta("已中断")]
    case .failed: return [StepMeta((kind == .command ? exitCode.map { "退出 \($0)" } : nil) ?? "失败", .failed)]
    case .done: break
    }
    switch kind {
    case .read:
      let count = Step.lines(tool.output)
      return [StepMeta(count == 0 ? "空文件" : "\(count) 行")]
    case .write:
      return [StepMeta("\(Step.lines(tool.arguments["content"]?.string ?? "")) 行")]
    case .edit:
      let diff = self.diff
      guard !diff.isEmpty else { return [] }
      return [StepMeta("+\(diff.count { $0.kind == .added })", .added), StepMeta("−\(diff.count { $0.kind == .removed })", .removed)]
    case .grep, .find:
      let count = tool.details?["matches"]?.number.map(Int.init) ?? hits.files.reduce(0) { $0 + max(1, $1.lines.count) }
      return [StepMeta(count == 0 ? "无结果" : kind == .grep ? "\(count) 处" : "\(count) 个文件")]
    case .webSearch:
      let count = webResults.count
      return [StepMeta(count == 0 ? "无结果" : "\(count) 条")]
    case .todo:
      let todos = self.todos
      return todos.isEmpty ? [] : [StepMeta("\(todos.count { $0.status == .completed })/\(todos.count)")]
    default:
      return []
    }
  }

  /// A command's exit code: from its details, or from the line the shell tool reports it with.
  public var exitCode: Int? {
    if let code = tool.details?["exitCode"]?.number { return Int(code) }
    guard let match = tool.output.firstMatch(of: /exited with code (\d+)/) else { return nil }
    return Int(match.1)
  }

  // MARK: Output in its shape

  /// The numbered diff `edit` keeps in its details.
  public var diff: [DiffLine] { DiffLine.parse(tool.details?["diff"]?.string ?? "") }

  /// What `grep` or `find` found.
  public var hits: SearchHits { SearchHits.parse(tool.output) }

  public var webResults: [WebResult] {
    (JSONValue(parsing: tool.output)?["results"]?.array ?? []).compactMap { result in
      guard let url = result["url"]?.string, !url.isEmpty else { return nil }
      return WebResult(title: result["title"]?.string ?? "", url: url, snippet: result["snippet"]?.string ?? "")
    }
  }

  public var webPage: WebResult? {
    guard let page = JSONValue(parsing: tool.output), let url = page["url"]?.string else { return nil }
    return WebResult(title: page["title"]?.string ?? "", url: url, snippet: page["content"]?.string ?? "")
  }

  /// The list a `todo_write` wrote.
  public var todos: [Todo] {
    (tool.arguments["todos"]?.array ?? []).compactMap { todo in
      guard let content = todo["content"]?.string, let status = todo["status"]?.string.flatMap(Todo.Status.init(rawValue:)) else { return nil }
      return Todo(content: content, status: status)
    }
  }

  /// What `ask_owner` asks, and the answer once there is one.
  public var question: Question {
    let arguments = tool.arguments
    let options = (arguments["options"]?.array ?? []).compactMap { option in
      option["label"]?.string.map { Question.Option(label: $0, description: option["description"]?.string) }
    }
    return Question(
      text: arguments["question"]?.string ?? "", detail: arguments["detail"]?.string, options: options,
      allowsText: options.isEmpty || arguments["allowText"]?.bool != false, answer: tool.details?["answer"]?.string
    )
  }

  /// The plan `plan_ready` handed in, in Markdown, and its steps.
  public var plan: (text: String, steps: [String]) {
    (tool.arguments["plan"]?.string ?? "", (tool.arguments["steps"]?.array ?? []).compactMap(\.string))
  }

  // MARK: A run of steps

  /// What a settled run did, in one line, by what was done in order of first appearance:
  /// "读了 3 个文件，改了 1 个文件，运行了 2 条命令". Only steps that finished count, so the line never claims a read
  /// that failed. Reasoning alone is "思考了一下".
  public static func summary(_ items: [TranscriptItem]) -> String {
    var order: [String] = []
    var seen: [String: Set<String>] = [:]
    func count(_ phrase: String, _ key: String) {
      if seen[phrase] == nil { order.append(phrase) }
      seen[phrase, default: []].insert(key)
    }
    for item in items {
      guard case .tool(let tool) = item else { continue }
      let step = Step(tool), key = String(tool.seq)
      guard step.state == .done else { continue }
      switch step.kind {
      case .read: count("读了 %d 个文件", step.target)
      case .write, .edit: count("改了 %d 个文件", step.target)
      case .command: count("运行了 %d 条命令", key)
      case .process: if tool.name == "process_start" { count("运行了 %d 条命令", key) }
      case .grep, .find, .webSearch, .memory: count("搜索了 %d 次", key)
      case .webFetch: count("看了 %d 个网页", step.target)
      case .todo: count("更新了任务清单", "")
      case .mcp: count(tool.name == "tool_search" ? "搜索了 %d 次" : "用了 %d 个工具", key)
      case .other: count("用了 %d 个工具", key)
      case .ask, .plan: break
      }
    }
    guard !order.isEmpty else {
      let tried = items.count { if case .tool = $0 { true } else { false } }
      return tried == 0 ? "思考了一下" : "试了 \(tried) 步"
    }
    return order.map { String(format: $0, seen[$0]?.count ?? 0) }.joined(separator: "，")
  }

  // MARK: Helpers

  static func firstLine(_ text: String) -> String {
    String(text.prefix { $0 != "\n" })
  }

  static func lines(_ text: String) -> Int {
    guard !text.isEmpty else { return 0 }
    return text.split(separator: "\n", omittingEmptySubsequences: false).count - (text.hasSuffix("\n") ? 1 : 0)
  }

  /// An address without its scheme, `www.` or query: "example.com/guide/kamakura".
  public static func address(_ url: String) -> String {
    guard let parts = URLComponents(string: url), let host = parts.host else { return url }
    let path = parts.path == "/" ? "" : parts.path
    return (host.hasPrefix("www.") ? String(host.dropFirst(4)) : host) + path
  }
}

public struct Question: Equatable, Sendable {
  public struct Option: Equatable, Sendable {
    public let label: String
    public let description: String?
  }

  public let text: String
  public let detail: String?
  public let options: [Option]
  /// Whether the owner may answer in their own words rather than with one of the options.
  public let allowsText: Bool
  public let answer: String?
}

public struct WebResult: Equatable, Sendable {
  public let title: String
  public let url: String
  /// A search result's snippet, or the text of a fetched page.
  public let snippet: String
}

/// One line of the numbered diff `edit` keeps in its details: `+12 text`, `-12 text`, ` 12 text`, and a gap line
/// (`   ...`) where unchanged lines are left out.
public struct DiffLine: Equatable, Sendable {
  public enum Kind: Equatable, Sendable { case added, removed, context, gap }
  public let kind: Kind
  /// The line's number: in the new file for an added or unchanged line, in the old one for a removed line.
  public let number: Int?
  public let text: String

  public static func parse(_ diff: String) -> [DiffLine] {
    guard !diff.isEmpty else { return [] }
    return diff.split(separator: "\n", omittingEmptySubsequences: false).map { line in
      let kind: Kind = line.hasPrefix("+") ? .added : line.hasPrefix("-") ? .removed : .context
      let rest = line.first.map { "+- ".contains($0) } == true ? line.dropFirst() : line[...]
      let unpadded = rest.drop { $0 == " " }
      let digits = unpadded.prefix { $0.isASCII && $0.isNumber }
      guard !digits.isEmpty else {
        return unpadded == "..." ? DiffLine(kind: .gap, number: nil, text: "") : DiffLine(kind: kind, number: nil, text: String(rest))
      }
      var text = unpadded.dropFirst(digits.count)
      if text.first == " " { text = text.dropFirst() }
      return DiffLine(kind: kind, number: Int(digits), text: String(text))
    }
  }
}

/// What `grep` (`path:line: text`) or `find` (one path a line) returned, by file in the order found.
public struct SearchHits: Equatable, Sendable {
  public struct Line: Equatable, Sendable {
    public let number: Int
    public let text: String
  }

  public struct File: Equatable, Sendable {
    public let path: String
    public var lines: [Line]
  }

  public var files: [File] = []
  /// What was left out, when the search found more than it lists.
  public var more: String?

  public static func parse(_ output: String) -> SearchHits {
    var hits = SearchHits()
    for line in output.split(separator: "\n") {
      if let match = line.wholeMatch(of: /…and (\d+) more (lines|files).*/) {
        hits.more = match.2 == "lines" ? "还有 \(match.1) 处没有列出" : "还有 \(match.1) 个文件没有列出"
      } else if line.hasPrefix("No lines match") || line.hasPrefix("No files match") {
        continue
      } else if let match = line.wholeMatch(of: /(.+?):(\d+): ?(.*)/), let number = Int(match.2) {
        let entry = Line(number: number, text: String(match.3))
        if hits.files.last?.path == String(match.1) { hits.files[hits.files.count - 1].lines.append(entry) } else { hits.files.append(File(path: String(match.1), lines: [entry])) }
      } else {
        hits.files.append(File(path: String(line), lines: []))
      }
    }
    return hits
  }
}
