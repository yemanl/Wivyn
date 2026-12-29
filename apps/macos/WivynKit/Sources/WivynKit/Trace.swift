import Foundation

/// What kind of step a tool call is in the trace. A name the app does not know (a tool added later) is `.other`.
public enum StepKind: Equatable, Sendable {
  case read, write, edit, command, process, grep, find, lsp, webSearch, webFetch, memory, todo, ask, plan, task, mcp, other

  public init(tool name: String) {
    switch name {
    case "read": self = .read
    case "write": self = .write
    case "edit": self = .edit
    case "bash", "powershell": self = .command
    case "process_start", "process_output", "process_kill": self = .process
    case "grep": self = .grep
    case "find": self = .find
    case "lsp": self = .lsp
    case "web_search": self = .webSearch
    case "web_fetch": self = .webFetch
    case "memory_recall", "memory_remember", "memory_revise", "session_search": self = .memory
    case "todo_write": self = .todo
    case "ask_owner": self = .ask
    case "plan_ready": self = .plan
    case "spawn_agent", "send_input", "wait_agent", "close_agent", "resume_agent", "agent_branch": self = .task
    case "tool_search", "connector_status", "connector_discover", "connector_call": self = .mcp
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
  /// What it is doing, for the line that shows the run while it is live. The words of a run are English: they sit
  /// among paths and commands, and the owner asked for them so.
  public var doing: String { words.doing }

  /// Whether this tool call is an image generation or image-generation polling step (e.g. `magpie-image`).
  public var isImageGeneration: Bool {
    imageGenerationToolName != nil
  }

  /// True when polling an in-flight image generation job rather than starting one.
  public var isImageGenerationPoll: Bool {
    imageGenerationToolName?.hasSuffix("generation_result") == true
  }

  private var imageGenerationToolName: String? {
    let candidate: String? = if tool.name == "connector_call" {
      tool.arguments["tool"]?.string
    } else {
      tool.name
    }
    guard let name = candidate?.lowercased() else { return nil }
    if name == "generate_image" || name == "generation_result"
      || name.hasSuffix("_generate_image") || name.hasSuffix("_generation_result")
      || name.hasSuffix(":generate_image") || name.hasSuffix(":generation_result")
    {
      return name
    }
    return nil
  }

  /// Prompt passed to an image generation tool, if present.
  public var imagePrompt: String? {
    guard isImageGeneration else { return nil }
    let raw = tool.arguments["arguments"]?["prompt"]?.string
      ?? tool.arguments["prompt"]?.string
    let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? nil : trimmed
  }

  /// Requested aspect ratio (e.g. `"16:9"`, `"1:1"`), if present.
  public var imageAspectRatio: String? {
    guard isImageGeneration else { return nil }
    let raw = tool.arguments["arguments"]?["aspect_ratio"]?.string
      ?? tool.arguments["aspect_ratio"]?.string
      ?? tool.arguments["arguments"]?["size"]?.string
      ?? tool.arguments["size"]?.string
    let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? nil : trimmed
  }

  private var words: (done: String, doing: String) {
    if isImageGeneration {
      return isImageGenerationPoll ? ("Fetch image", "Waiting for image") : ("Generate image", "Generating image")
    }
    return switch kind {
    case .read: ("Read", "Reading")
    case .write: ("Write", "Writing")
    case .edit: ("Edit", "Editing")
    case .command: ("Run", "Running")
    case .process:
      switch tool.name {
      case "process_start": ("Start", "Starting")
      case "process_kill": ("Stop", "Stopping")
      default: ("Check", "Checking")
      }
    case .grep: ("Search", "Searching")
    case .find: ("Find", "Finding")
    case .lsp:
      switch tool.arguments["action"]?.string {
      case "definition": ("Find definition", "Finding definition")
      case "references": ("Find references", "Finding references")
      case "symbols": ("List symbols", "Listing symbols")
      case "diagnostics": ("Check diagnostics", "Checking diagnostics")
      default: ("Inspect", "Inspecting")
      }
    case .webSearch: ("Search web", "Searching the web")
    case .webFetch: ("Open", "Opening")
    case .memory: tool.name == "session_search" ? ("Recall chats", "Recalling chats") : ("Recall", "Recalling")
    case .todo: ("Update tasks", "Updating tasks")
    case .ask: ("Ask", "Waiting for you")
    case .plan: ("Plan", "Planning")
    case .task:
      switch tool.name {
      case "spawn_agent":
        (tool.arguments["agent_type"]?.string == "explorer" || tool.details?["role"]?.string == "explorer")
          ? ("Explore", "Exploring")
          : ("Delegate", "Delegating")
      case "send_input":
        tool.arguments["interrupt"]?.bool == true
          ? ("Redirect agent", "Redirecting agent")
          : ("Message agent", "Messaging agent")
      case "wait_agent":
        (tool.arguments["targets"]?.array?.count ?? 0) > 1
          ? ("Wait for agents", "Waiting for agents")
          : ("Wait for agent", "Waiting for agent")
      case "close_agent":
        ("Close agent", "Closing agent")
      case "resume_agent":
        ("Resume agent", "Resuming agent")
      case "agent_branch":
        tool.arguments["action"]?.string == "apply"
          ? ("Apply branch", "Applying branch")
          : ("Discard branch", "Discarding branch")
      default:
        ("Delegate", "Delegating")
      }
    case .mcp:
      switch tool.name {
      case "tool_search": ("Find tools", "Finding tools")
      case "connector_status": ("Check connectors", "Checking connectors")
      case "connector_discover": ("Discover tools", "Discovering tools")
      default: ("Call", "Calling")
      }
    case .other: (tool.name, "Calling \(tool.name)")
    }
  }

  /// What the step worked on: a path, a command, a pattern, a query or an address.
  public var target: String {
    let arguments = tool.arguments
    switch kind {
    case .read, .write, .edit, .lsp: return arguments["path"]?.string ?? ""
    case .command: return Step.firstLine(arguments["command"]?.string ?? "")
    case .process: return Step.firstLine(arguments["command"]?.string ?? arguments["id"]?.string ?? "")
    case .grep, .find: return arguments["pattern"]?.string ?? ""
    case .webSearch, .memory: return arguments["query"]?.string ?? ""
    case .webFetch: return Step.address(arguments["url"]?.string ?? "")
    case .mcp:
      if isImageGeneration { return Step.firstLine(imagePrompt ?? "") }
      if tool.name == "connector_call" {
        let connector = arguments["connector"]?.string ?? ""
        let toolName = arguments["tool"]?.string ?? ""
        if !connector.isEmpty && !toolName.isEmpty { return "\(connector).\(toolName)" }
        return toolName.isEmpty ? connector : toolName
      }
      if tool.name == "connector_discover" {
        let connector = arguments["connector"]?.string ?? ""
        let toolName = arguments["tool"]?.string ?? ""
        if !connector.isEmpty && !toolName.isEmpty { return "\(connector).\(toolName)" }
        return arguments["query"]?.string ?? connector
      }
      if tool.name == "connector_status" {
        return arguments["connector"]?.string ?? ""
      }
      return arguments["query"]?.string ?? ""
    case .task:
      if tool.name == "agent_branch", let branch = arguments["branch"]?.string, !branch.isEmpty {
        return branch
      }
      if tool.name == "wait_agent", let targets = arguments["targets"]?.array {
        let ids = targets.compactMap(\.string).filter { !$0.isEmpty }
        if ids.count == 1 { return ids[0] }
        if ids.count == 2 { return "\(ids[0]) · \(ids[1])" }
        if ids.count > 2 { return "\(ids[0]) · \(ids[1]) +\(ids.count - 2)" }
      }
      if let nickname = tool.details?["nickname"]?.string, !nickname.isEmpty {
        return nickname
      }
      if let target = arguments["target"]?.string ?? arguments["id"]?.string, !target.isEmpty {
        return target
      }
      if let message = arguments["message"]?.string, !message.isEmpty {
        return Step.firstLine(message)
      }
      return ""
    case .todo, .ask, .plan: return ""
    case .other:
      guard case .object(let object) = arguments else { return "" }
      return object.keys.sorted().lazy.compactMap { object[$0]?.string }.first.map(Step.firstLine) ?? ""
    }
  }

  /// The target as short as it can be and still be recognised: a file's name rather than its path.
  public var shortTarget: String {
    switch kind {
    case .read, .write, .edit, .lsp: (target as NSString).lastPathComponent
    default: target
    }
  }

  /// What the row says at its end once the step has settled.
  public var meta: [StepMeta] {
    switch state {
    case .running, .waiting: return []
    case .interrupted: return [StepMeta("interrupted")]
    case .failed: return [StepMeta((kind == .command ? exitCode.map { "exit \($0)" } : nil) ?? "failed", .failed)]
    case .done: break
    }
    switch kind {
    case .read:
      let count = Step.lines(tool.output)
      return [StepMeta(count == 0 ? "empty" : Step.counted(count, "line"))]
    case .write:
      return [StepMeta(Step.counted(Step.lines(tool.arguments["content"]?.string ?? ""), "line"))]
    case .edit:
      let diff = self.diff
      guard !diff.isEmpty else { return [] }
      return [StepMeta("+\(diff.count { $0.kind == .added })", .added), StepMeta("−\(diff.count { $0.kind == .removed })", .removed)]
    case .grep, .find:
      let count = tool.details?["matches"]?.number.map(Int.init) ?? hits.files.reduce(0) { $0 + max(1, $1.lines.count) }
      return [StepMeta(count == 0 ? "no matches" : Step.counted(count, kind == .grep ? "match" : "file"))]
    case .lsp:
      guard let count = tool.details?["count"]?.number.map(Int.init) else { return [] }
      switch tool.arguments["action"]?.string {
      case "diagnostics":
        return [StepMeta(count == 0 ? "clean" : Step.counted(count, "issue"), count == 0 ? .quiet : .removed)]
      case "symbols":
        return [StepMeta(count == 0 ? "none" : Step.counted(count, "symbol"))]
      case "references":
        return [StepMeta(count == 0 ? "none" : Step.counted(count, "ref"))]
      case "definition":
        return [StepMeta(count == 0 ? "none" : Step.counted(count, "def"))]
      default:
        return []
      }
    case .webSearch:
      let count = webResults.count
      return [StepMeta(count == 0 ? "no results" : Step.counted(count, "result"))]
    case .todo:
      let todos = self.todos
      return todos.isEmpty ? [] : [StepMeta("\(todos.count { $0.status == .completed })/\(todos.count)")]
    case .task:
      var items: [StepMeta] = []
      if tool.name == "wait_agent", let targets = tool.arguments["targets"]?.array, targets.count > 1 {
        items.append(StepMeta(Step.counted(targets.count, "agent")))
      }
      if let role = tool.details?["role"]?.string ?? tool.arguments["agent_type"]?.string {
        items.append(StepMeta(role))
      }
      if let staged = tool.details?["stagedBranches"]?.array, !staged.isEmpty {
        items.append(StepMeta("dry run"))
      } else if tool.details?["mode"]?.string == "dry_run" || tool.arguments["mode"]?.string == "dry_run" {
        items.append(StepMeta("dry run"))
      }
      if let changed = tool.details?["changedFiles"]?.array, !changed.isEmpty {
        items.append(StepMeta(Step.counted(changed.count, "file")))
      }
      if let merged = tool.details?["mergedFiles"]?.array, !merged.isEmpty {
        items.append(StepMeta("\(merged.count) merged", .added))
      }
      if let conflicts = tool.details?["conflictFiles"]?.array, !conflicts.isEmpty {
        items.append(StepMeta(Step.counted(conflicts.count, "conflict"), .failed))
      }
      return items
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
    let rawSnippet = (page["description"]?.string).flatMap { $0.isEmpty ? nil : $0 } ?? page["content"]?.string ?? ""
    let snippet = rawSnippet
      .components(separatedBy: .newlines)
      .map { $0.trimmingCharacters(in: .whitespaces) }
      .filter { !$0.isEmpty }
      .joined(separator: "\n")
    let provider = page["provider"]?.string.flatMap { $0.isEmpty ? nil : $0 }
    return WebResult(title: page["title"]?.string ?? "", url: url, snippet: snippet, provider: provider)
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
  /// "Read 3 files, edited 1 file, ran 2 commands". Only steps that finished count, so the line never claims a read
  /// that failed. Reasoning alone is "Thought it over".
  public static func summary(_ items: [TranscriptItem]) -> String {
    var order: [String] = []
    var seen: [String: Set<String>] = [:]
    func count(_ verb: String, _ noun: String, _ key: String) {
      let phrase = verb + "|" + noun
      if seen[phrase] == nil { order.append(phrase) }
      seen[phrase, default: []].insert(key)
    }
    for item in items {
      guard case .tool(let tool) = item else { continue }
      let step = Step(tool), key = String(tool.seq)
      guard step.state == .done else { continue }
      switch step.kind {
      case .read: count("read", "file", step.target)
      case .write, .edit: count("edited", "file", step.target)
      case .command: count("ran", "command", key)
      case .process: if tool.name == "process_start" { count("ran", "command", key) }
      case .grep, .find, .webSearch, .memory: count("searched", "time", key)
      case .lsp: count("inspected", "time", key)
      case .webFetch: count("opened", "page", step.target)
      case .todo: count("updated tasks", "", "")
      case .task:
        if tool.name == "spawn_agent"
          && (tool.arguments["agent_type"]?.string == "explorer" || tool.details?["role"]?.string == "explorer")
        {
          count("explored", "time", key)
        } else if tool.name == "spawn_agent" {
          count("delegated", "agent", key)
        } else if tool.name == "agent_branch" {
          count(tool.arguments["action"]?.string == "apply" ? "applied" : "discarded", "branch", key)
        } else {
          count("managed", "agent", key)
        }
      case .mcp:
        switch tool.name {
        case "tool_search", "connector_discover": count("searched", "time", key)
        case "connector_status": count("checked", "connector", key)
        default: count("used", "tool", key)
        }
      case .other: count("used", "tool", key)
      case .ask, .plan: break
      }
    }
    guard !order.isEmpty else {
      let tried = items.count { if case .tool = $0 { true } else { false } }
      return tried == 0 ? "Thought it over" : "Tried " + counted(tried, "step")
    }
    let line = order.map { phrase in
      let parts = phrase.split(separator: "|", omittingEmptySubsequences: false)
      let count = seen[phrase]?.count ?? 0
      if parts[1].isEmpty { return String(parts[0]) }
      if parts[1] == "time", count < 3 { return parts[0] + (count == 1 ? " once" : " twice") }
      return parts[0] + " " + counted(count, String(parts[1]))
    }.joined(separator: ", ")
    return line.prefix(1).uppercased() + line.dropFirst()
  }

  // MARK: Helpers

  /// "1 file", "3 files", "2 matches".
  static func counted(_ count: Int, _ noun: String) -> String {
    "\(count) " + (count == 1 ? noun : noun.hasSuffix("ch") ? noun + "es" : noun + "s")
  }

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
  /// Extraction provider when fetched via an external service (e.g. "exa", "tavily").
  public let provider: String?

  public init(title: String, url: String, snippet: String, provider: String? = nil) {
    self.title = title
    self.url = url
    self.snippet = snippet
    self.provider = provider
  }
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
        hits.more = "\(match.1) more \(match.2 == "lines" ? "matches" : "files") not listed"
      } else if line.hasPrefix("No lines match") || line.hasPrefix("No files match") || line == "--" {
        continue
      } else if let match = line.wholeMatch(of: /(.+?):(\d+)[:\-] ?(.*)/), let number = Int(match.2) {
        let entry = Line(number: number, text: String(match.3))
        if hits.files.last?.path == String(match.1) { hits.files[hits.files.count - 1].lines.append(entry) } else { hits.files.append(File(path: String(match.1), lines: [entry])) }
      } else {
        hits.files.append(File(path: String(line), lines: []))
      }
    }
    return hits
  }
}

/// What stands in the reading column. Consecutive reasoning and tool items read as one trace between two messages; a
/// question and a plan wait on the owner, so each is a card of its own; a failed or stopped turn says so where it
/// ends. While a turn is pending (not paused on `ask_owner`, not already streaming visible reply prose), its active
/// trace stays live across pre-first-token waits, non-streamed reasoning, and inter-tool thinking gaps, keeping one
/// stable `"t<seq>"` identity so `AgentWorkClock` never resets mid-run.
public enum TranscriptBlock: Identifiable, Equatable, Sendable {
  case owner(TranscriptItem.Message)
  case report(TranscriptItem.Message)
  case wivyn(TranscriptItem.Message)
  case trace(id: String, steps: [TranscriptItem], turnThinking: Bool)
  case ask(TranscriptItem.Tool)
  case plan(TranscriptItem.Tool)
  case failed(Int, String?)
  case stopped(Int)

  public var id: String {
    switch self {
    case .owner(let message), .report(let message), .wivyn(let message): "m\(message.seq)"
    case .trace(let id, _, _): id
    case .ask(let tool), .plan(let tool): "c\(tool.callId)"
    case .failed(let seq, _): "f\(seq)"
    case .stopped(let seq): "s\(seq)"
    }
  }

  public static func group(
    _ items: [TranscriptItem],
    turns: [Turn],
    confirmedAnswers: [String: String] = [:]
  ) -> [TranscriptBlock] {
    let cancelled = Set(turns.filter { $0.status == .cancelled }.map(\.requestId))
    var blocks: [TranscriptBlock] = []
    blocks.reserveCapacity(items.count)
    var traceId: String?
    var traceSteps: [TranscriptItem] = []
    func flushTrace() {
      guard let id = traceId else { return }
      blocks.append(.trace(id: id, steps: traceSteps, turnThinking: false))
      traceId = nil
      traceSteps.removeAll(keepingCapacity: true)
    }
    for (index, item) in items.enumerated() {
      switch item {
      case .message(let m):
        flushTrace()
        if m.role == .owner {
          blocks.append(m.source != nil ? .report(m) : .owner(m))
        } else {
          blocks.append(.wivyn(m))
        }
      case .tool(let t) where StepKind(tool: t.name) == .ask: flushTrace(); blocks.append(.ask(t))
      case .tool(let t) where StepKind(tool: t.name) == .plan: flushTrace(); blocks.append(.plan(t))
      case .reasoning, .tool:
        if traceId == nil { traceId = "t\(item.seq)" }
        traceSteps.append(item)
      case .partial(let p): flushTrace(); blocks.append(.wivyn(.init(seq: p.seq, live: p.live, role: .wivyn, text: p.text)))
      case .error(let e): flushTrace(); blocks.append(.failed(e.seq, e.requestId))
      }
      if let request = item.requestId, cancelled.contains(request),
        index + 1 == items.count || items[index + 1].requestId != request
      {
        flushTrace(); blocks.append(.stopped(item.seq))
      }
    }
    flushTrace()

    if let activeTurn = turns.last(where: { $0.status == .pending }),
      items.contains(where: { $0.requestId == activeTurn.requestId }),
      WaitingAsk.current(in: items, confirmedAnswers: confirmedAnswers) == nil,
      !isStreamingVisibleReply(items.last),
      !isTerminalError(items.last)
    {
      if case .trace(let id, let steps, _) = blocks.last, steps.last?.requestId == activeTurn.requestId {
        blocks[blocks.count - 1] = .trace(id: id, steps: steps, turnThinking: true)
      } else {
        blocks.append(.trace(id: "t\((items.last?.seq ?? -1) + 1)", steps: [], turnThinking: true))
      }
    }
    return blocks
  }

  private static func isStreamingVisibleReply(_ item: TranscriptItem?) -> Bool {
    switch item {
    case .message(let message): message.role == .wivyn && message.live
    case .partial(let partial): partial.live
    default: false
    }
  }

  private static func isTerminalError(_ item: TranscriptItem?) -> Bool {
    if case .error = item { return true }
    return false
  }
}
