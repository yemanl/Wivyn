import AppKit
import WivynKit

/// Sample data for designing without a model: launch with `-design YES`. Nothing here reaches the core.
enum DesignFixtures {
  static let conversations: [ConversationMetadata] = [
    ("把核心换成 stdio", "2026-11-09T12:40:00Z", "/Users/yem/Developer/Wivyn"),
    ("周末去西山徒步的路线", "2026-11-09T09:12:00Z", nil),
    ("读完《瓦尔登湖》之后", "2026-11-08T22:05:00Z", nil),
    ("Swift 并发里的 Mutex", "2026-11-08T15:30:00Z", "/Users/yem/Developer/Wivyn"),
    ("给妈妈挑生日礼物", "2026-11-07T19:48:00Z", nil),
    ("整理 11 月的账单", "2026-11-06T10:02:00Z", nil),
    (UserDefaults.standard.string(forKey: "videoFixture") != nil ? "内嵌视频播放组件演示" : "续签公寓的租约条款", "2026-11-03T08:20:00Z", nil),
    ("WWDC 笔记：SwiftUI 新布局", "2026-10-21T14:10:00Z", nil),
    ("旧版 Electron 外壳的退役清单", "2026-10-12T11:00:00Z", "/Users/yem/Developer/Wivyn"),
    ("优化侧边栏的项目布局", "2026-11-09T12:00:00Z", "/Users/yem/Developer/Wivyn"),
    ("项目内新建对话", "2026-11-08T12:00:00Z", "/Users/yem/Developer/Wivyn"),
    ("重启后保留展开状态", "2026-11-07T12:00:00Z", "/Users/yem/Developer/Wivyn"),
    ("检查长标题在窄侧边栏中的截断与悬停提示", "2026-11-06T12:00:00Z", "/Users/yem/Developer/Wivyn"),
  ].enumerated().map { index, entry in
    ConversationMetadata(
      conversationId: "00000000-0000-4000-8000-\(String(format: "%012d", index))", title: entry.0,
      createdAt: entry.1, updatedAt: entry.1, archived: index == 8,
      project: entry.2.map { ConversationProject(cwd: $0, branch: "main") }
    )
  } + (UserDefaults.standard.bool(forKey: "qaFixture") ? DesignFixturesQA.metadatas : [])

  static let projects = [
    SidebarProject(cwd: "/Users/yem/Developer/Wivyn", pinned: true, lastUsedAt: "2026-11-09T12:40:00Z"),
    SidebarProject(cwd: "/Users/yem/Developer/Snoozy", pinned: false, lastUsedAt: "2026-11-08T12:40:00Z"),
  ]

  static let pins = [conversations[3].conversationId]
  /// The coding sample works while you watch; the bills sample stands for a run left going in the background.
  static let working: Set<ConversationId> = [conversations[0].conversationId, conversations[5].conversationId]

  /// One run that ended while the owner was elsewhere.
  static let finished: Set<ConversationId> = [conversations[4].conversationId]

  /// What each sample conversation opens on, and the frames that follow while you watch, if any.
  static func sample(_ index: Int) -> (first: Conversation, script: AsyncStream<Conversation>?) {
    switch index {
    case 0: (coding(stage: 0, reply: nil), codingScript())
    case 1: (Conversation(
        items: asking,
        turns: [
          Turn(requestId: "r0", message: "", createdAt: Date().addingTimeInterval(-12 * 3600).formatted(.iso8601), status: .answered),
          Turn(requestId: "r1", message: "", createdAt: Date().formatted(.iso8601), status: .pending),
        ]
      ), nil)
    case 2: (Conversation(items: diagrams, turns: [Turn(requestId: "r1", message: "", status: .answered)]), nil)
    case 3: (Conversation(items: reading), AsyncStream { continuation in
        let task = Task {
          for await item in arriving() { continuation.yield(Conversation(items: reading + [item])) }
          continuation.finish()
        }
        continuation.onTermination = { _ in task.cancel() }
      })
    case 4: (Conversation(items: failing, turns: [Turn(requestId: "r1", message: "", status: .cancelled), Turn(requestId: "r2", message: "", status: .failed)]), nil)
    case 5: (Conversation(items: todoTracking, turns: [Turn(requestId: "r1", message: "", status: .answered)],
        todos: todoSampleItems), nil)
    case 6: (Conversation(items: videoShowcase(), turns: [Turn(requestId: "r1", message: "", status: .answered)]), nil)
    case 13, 14, 15, 16: (DesignFixturesQA.conversation(for: index), nil)
    default: (Conversation(), nil)
    }
  }

  // MARK: The composer

  /// The models on offer and how full each sample's context is: roomy, about to be folded, being folded.
  static func composer(_ index: Int) -> ComposerValue {
    let models = [
      ComposerModel(id: "claude-fable-5-2", label: "Fable 5.2", provider: "anthropic", providerName: "Anthropic", contextWindow: 1_000_000, reasoning: true),
      ComposerModel(id: "claude-opus-5-5", label: "Opus 5.5", provider: "anthropic", providerName: "Anthropic", contextWindow: 200_000, reasoning: true),
      ComposerModel(id: "claude-haiku-5-5", label: "Haiku 5.5", provider: "anthropic", providerName: "Anthropic", contextWindow: 200_000, reasoning: false),
      ComposerModel(id: "gpt-5", label: "GPT-5", provider: "openai", providerName: "OpenAI", contextWindow: 400_000, reasoning: true),
      ComposerModel(id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", provider: "google", providerName: "Google", contextWindow: 1_000_000, reasoning: true),
      ComposerModel(id: "deepseek-reasoner", label: "DeepSeek R1", provider: "deepseek", providerName: "DeepSeek", contextWindow: 64_000, reasoning: true),
      ComposerModel(id: "antigravity/gemini-3.8-flash", label: "antigravity/gemini-3.8-flash", provider: "magpie", providerName: "Magpie", contextWindow: 1_000_000, reasoning: true),
      ComposerModel(id: "openrouter/anthropic/claude-3-7-sonnet-20250219:thinking", label: "openrouter/anthropic/claude-3-7-sonnet-20250219:thinking", provider: "magpie", providerName: "Magpie", contextWindow: 200_000, reasoning: true),
      ComposerModel(id: "qwen3-coder", label: "Qwen3 Coder", provider: "ollama", providerName: "本机 Ollama", contextWindow: 256_000, reasoning: false),
    ]
    let tokens = [76_400, 21_800, 0, 172_300, 9_600, 131_000][min(index, 5)]
    let context = ComposerContext(tokens: tokens, reportedTokens: tokens, estimatedTokens: tokens, limit: 200_000,
      cacheRead: index == 0 ? 72_800 : nil,
      compaction: .init(enabled: true, blockingAt: 184_000, backgroundAt: 170_000), compacting: index == 5)
    return ComposerValue(conversationId: conversations[min(index, 5)].conversationId, models: models, current: "claude-opus-5-5", currentProvider: "anthropic", thinking: .high, context: context, images: true)
  }

  /// Realistic active context & prompt cache inspection fixture for `-design YES -composer context`.
  static func contextInspection(for conversationId: ConversationId?) -> ContextInspection {
    let cid = conversationId ?? conversations[0].conversationId
    let rates: [(Double, Bool, CacheBreakReason?)] = [
      (0.08, false, nil), (0.86, false, nil), (0.91, false, nil), (0.94, false, nil),
      (0.95, false, nil), (0.96, false, nil), (0.14, true, .modelSwitch), (0.88, false, nil),
      (0.93, false, nil), (0.95, false, nil), (0.96, false, nil), (0.97, false, nil),
      (0.97, false, nil), (0.98, false, nil), (0.97, false, nil), (0.98, false, nil),
      (0.97, false, nil), (0.98, false, nil),
    ]
    let turns = rates.enumerated().map { idx, spec in
      TurnCacheMetric(
        turnIndex: idx + 1,
        entryId: 100 + idx,
        model: "claude-opus-5-5",
        provider: "anthropic",
        inputTokens: Int(Double(76_400) * (1 - spec.0)),
        outputTokens: 640,
        cacheReadTokens: Int(Double(76_400) * spec.0),
        cacheWriteTokens: idx == 0 || spec.1 ? 18_400 : 0,
        hitRate: spec.0,
        cacheBroke: spec.1,
        breakReason: spec.2
      )
    }
    return ContextInspection(
      conversationId: cid,
      observedAt: "2026-11-25T10:00:00Z",
      activeEntryCount: 177,
      totalEntryCount: 177,
      compactionCount: 0,
      breakdown: ContextBreakdown(
        systemAndTools: 28_400,
        builtinToolsCount: 24,
        mcpToolsCount: 134,
        toolSchemasTokens: 19_200,
        userMessages: 1_800,
        assistantText: 1_700,
        assistantReasoning: 3_900,
        toolCalls: 2_600,
        toolResults: 38_000,
        totalEstimatedTokens: 76_400
      ),
      topToolOutputs: [
        TopToolOutput(toolName: "bash", estimatedTokens: 12_900, entryId: 12, preview: "ok 277 - a local clock rollover in Asia/Shanghai completes without drift"),
        TopToolOutput(toolName: "bash", estimatedTokens: 12_900, entryId: 18, preview: "\\n\\ttype AuthResolutionOverrides,\\n\\tModelsErr..."),
        TopToolOutput(toolName: "bash", estimatedTokens: 10_600, entryId: 24, preview: "apps/core/node_modules/@earendil-works/pi-ai/dist/providers.js"),
        TopToolOutput(toolName: "read", estimatedTokens: 4_800, entryId: 31, preview: "apps/macos/Wivyn/ComposerPanels.swift (lines 1-420)"),
        TopToolOutput(toolName: "grep", estimatedTokens: 2_100, entryId: 39, preview: "142 matches across apps/core/src/modules/observability"),
      ],
      turns: turns,
      totalTurns: turns.count,
      totalInputTokens: 98_000,
      totalOutputTokens: 11_520,
      totalCacheReadTokens: 1_190_000,
      totalCacheWriteTokens: 36_800,
      overallCacheHitRate: 0.94,
      latestContextTokens: 76_400,
      contextWindow: 200_000,
      occupancyRatio: 0.382,
      diagnostics: [
        ObservabilityDiagnostic(
          level: .warn,
          code: "large_tool_results",
          message: "Tool outputs account for 50% of active context (~38,000 tokens). Largest output came from bash."
        ),
      ]
    )
  }

  static let skills = [
    ("review", "把改动从头到尾看一遍，挑出真问题"), ("commit", "按仓库的习惯写提交信息并提交"), ("release-notes", "从提交里整理一份更新说明"),
    ("weekly", "把这一周做过的事收成周记"), ("translate", "中英互译，保留术语和语气"),
  ].map { FileSkill(name: $0.0, description: $0.1, path: "~/.wivyn/skills/\($0.0)/SKILL.md") }

  static let files = [
    "apps/macos/Wivyn/Composer.swift", "apps/macos/Wivyn/ComposerInput.swift", "apps/macos/Wivyn/ComposerPanels.swift", "apps/macos/Wivyn/CoreCommand.swift",
    "apps/macos/Wivyn/ConversationView.swift", "apps/macos/Wivyn/Session.swift", "apps/macos/Wivyn/Theme.swift", "apps/core/src/modules/models/composer.test.ts",
    "apps/core/src/runtime/serve.ts", "packages/protocol/src/modules/models.ts", "docs/STATUS.md", "AGENTS.md",
  ]

  /// Two files and, where this Mac has them, two of the system's own pictures: the repository ships no imagery.
  @MainActor static var attachments: [Attachment] {
    let pictures = ["Big Sur Coastline", "Big Sur Aerial"].compactMap { name in
      NSImage(contentsOfFile: "/System/Library/Desktop Pictures/.thumbnails/\(name).heic").map { Attachment(name: "\(name).heic", detail: "", image: $0, symbol: "photo") }
    }
    return pictures + [
      Attachment(name: "CoreCommand.swift", detail: "1 KB", image: nil, symbol: symbol(for: "a.swift")),
      Attachment(name: "11 月账单-招商银行信用卡.csv", detail: "48 KB", image: nil, symbol: symbol(for: "a.csv")),
    ]
  }

  /// Builds items with running numbers, so a sample reads top to bottom as it is written.
  private final class Script {
    var items: [TranscriptItem] = []
    private var seq: Int { items.count + 1 }

    func owner(_ text: String, _ request: String = "r1") { items.append(.message(.init(seq: seq, requestId: request, live: false, role: .owner, text: text))) }
    func wivyn(_ text: String, _ request: String = "r1") { items.append(.message(.init(seq: seq, requestId: request, live: false, role: .wivyn, text: text))) }
    func partial(_ text: String, live: Bool, _ request: String = "r1") { items.append(.partial(.init(seq: seq, requestId: request, live: live, text: text))) }
    func think(_ text: String, live: Bool = false, _ request: String = "r1") { items.append(.reasoning(.init(seq: seq, requestId: request, live: live, text: text))) }
    func error(_ request: String) { items.append(.error(.init(seq: seq, requestId: request, live: false))) }
    func tool(
      _ name: String, _ arguments: [String: JSONValue], _ status: TranscriptItem.Tool.Status = .done, live: Bool? = nil, output: String = "",
      details: JSONValue? = nil, type: ToolContentType = .text, id: String? = nil, _ request: String = "r1"
    ) {
      items.append(.tool(.init(seq: seq, requestId: request, live: live ?? (status == .running), callId: id ?? "call-\(seq)", name: name,
        arguments: .object(arguments), status: status, output: output, truncated: false, details: details, contentType: type)))
    }
  }

  // MARK: 0, a coding run: a settled turn, then one that works while you watch

  private static let serveSource = (1...142).map { "\($0 % 9 == 0 ? "" : "  // serve.ts 第 \($0) 行")" }.joined(separator: "\n")
  private static let commandDiff = """
     8   static func development() -> Command {
     9     let root = URL(filePath: #filePath).deletingLastPathComponent()
    -10     let node = "/usr/local/bin/node"
    +10     let pinned = "\\(NSHomeDirectory())/.local/share/fnm/node-versions/v22.22.3/installation/bin/node"
    +11     let node = ProcessInfo.processInfo.environment["WIVYN_NODE"] ?? pinned
     12     return Command(executable: node, arguments: [root.appending(path: "core/dist/main.js").path])
       ...
     17   }
    -18   // TODO: find node
     19 }
    """
  private static let buildLog = [
    "Command line invoked as: xcodebuild -project apps/macos/Wivyn.xcodeproj -scheme Wivyn build",
    "Resolve Package Graph", "Build description signature: 8f2c1e0b", "SwiftDriver WivynKit normal arm64",
    "SwiftCompile normal arm64 Compiling Core.swift, Wire.swift", "SwiftDriver Wivyn normal arm64",
    "SwiftCompile normal arm64 Compiling CoreCommand.swift", "Ld Wivyn.app/Contents/MacOS/Wivyn normal",
    "CodeSign Wivyn.app", "** BUILD SUCCEEDED ** [14.2 sec]",
  ]
  private static let codingTodos = ["看 app 现在怎么起核心", "找到固定版本的 node", "改 CoreCommand.swift", "编译确认"]
  private static let codingReply = """
    改好了，现在按这个顺序找：

    1. 环境变量 `WIVYN_NODE`，想临时换版本时用。
    2. fnm 固定的 `v22.22.3`，就是 `.node-version` 里写的那个。

    两个都没有就直接报错，不去猜系统里的 `node`，免得哪天悄悄跑在一个老版本上。编译过了。正式打包时还是得把 node 放进 app 里，这只管开发期。
    """

  /// The second turn at `stage`: its tools before that are done, the one at it runs, the rest have not been called.
  private static func coding(stage: Int, reply: String?, built: Int = 0) -> Conversation {
    let s = Script()
    s.owner("核心现在走的是 IPC 通道，我想换成 stdio，原生 app 直接把它当子进程起。帮我看看要改哪些地方，顺便把关闭流程理一下。")
    s.think("先看 serve.ts 和 channel 的入口，确认现在谁在写 stdout。日志如果也走 stdout，协议行会被污染，得先把 console 全部改到 stderr。")
    s.tool("read", ["path": .string("apps/core/src/runtime/serve.ts")], output: serveSource, type: .file)
    s.tool("grep", ["pattern": .string("console\\.log")], output: """
      apps/core/src/main.ts:12: console.log(`core ${version} starting`)
      apps/core/src/runtime/runtime.ts:48:   console.log('module', module.name, 'started')
      apps/core/src/runtime/runtime.ts:91:   console.log('closing', pending.size, 'calls')
      apps/core/src/modules/mcp/index.ts:31:     console.log('mcp connected', server)
      """, details: .object(["matches": .number(7)]), type: .search)
    s.tool("edit", ["path": .string("apps/core/src/main.ts")], output: "Successfully replaced 1 block(s) in apps/core/src/main.ts.",
      details: .object(["diff": .string(" 1 import { serve } from './runtime/serve.js';\n+2 // stdout 只留给协议\n+3 console.log = console.error;\n 4 ")]), type: .diff)
    s.tool("write", ["path": .string("apps/core/src/runtime/channel.ts"), "content": .string((1...64).map { "line \($0)" }.joined(separator: "\n"))], output: "Successfully wrote 1840 bytes to apps/core/src/runtime/channel.ts")
    s.tool("bash", ["command": .string("pnpm test --filter core")], .error, output: """
       ✓ runtime/channel.test.ts (9)
       ✗ runtime/runtime.test.ts > closes after pending calls
         AssertionError: expected exit code 0, got 1
       Tests  1 failed | 79 passed (80)
      Command exited with code 1
      """, details: .object(["exitCode": .number(1)]), type: .terminal)
    s.think("关闭时锁放得比运行时早，等在跑的调用结束之后再放。")
    s.tool("edit", ["path": .string("apps/core/src/runtime/serve.ts")], output: "Successfully replaced 1 block(s).",
      details: .object(["diff": .string(" 88   await pending.settled();\n-89   lock.release();\n 90   await runtime.close();\n+91   lock.release();\n 92   process.exitCode = 0;")]), type: .diff)
    s.tool("bash", ["command": .string("pnpm test --filter core")], output: " ✓ runtime/channel.test.ts (9)\n ✓ runtime/runtime.test.ts (14)\n Tests  80 passed (80)\n", details: .object(["exitCode": .number(0)]), type: .terminal)
    s.wivyn("改动集中在三处，不大：\n\n1. `main.ts` 在加载核心之前把 `console.log` 指到 stderr。stdout 只留给协议，哪个库启动时多嘴一句都不会弄坏通道。\n2. 新增 `channel.ts`：一行一个 JSON，按行读调用、按行写回复和事件。超过上限的调用直接回 `call_too_large`，不硬解析。\n3. 关闭顺序：stdin 关闭或收到信号后，先等在跑的调用结束，再关运行时、释放锁，最后退出码 0。\n\n测试都过了。你那个“顺便理一下关闭流程”，其实是整件事里最容易出错的部分，下次别说得这么轻描淡写。")

    s.owner("好，那 app 那边怎么找到 node？", "r2")
    func status(_ at: Int) -> TranscriptItem.Tool.Status { stage > at ? .done : .running }
    s.think("开发期可以直接用 fnm 固定的版本，先看 CoreCommand 现在怎么写的。", live: stage == 0, "r2")
    if stage >= 1 {
      s.tool("read", ["path": .string("apps/macos/Wivyn/CoreCommand.swift")], status(1), output: stage > 1 ? (1...19).map { "line \($0)" }.joined(separator: "\n") : "", type: .file, "r2")
    }
    if stage >= 2 {
      s.tool("bash", ["command": .string("ls ~/.local/share/fnm/node-versions && cat .node-version")], status(2), output: stage > 2 ? "v20.18.1\nv22.22.3\n22.22.3\n" : "", details: stage > 2 ? .object(["exitCode": .number(0)]) : nil, type: .terminal, "r2")
    }
    if stage >= 3 {
      s.tool("edit", ["path": .string("apps/macos/Wivyn/CoreCommand.swift")], status(3), output: "", details: stage > 3 ? .object(["diff": .string(commandDiff)]) : nil, type: .diff, "r2")
    }
    if stage >= 4 {
      s.tool("bash", ["command": .string("xcodebuild -project apps/macos/Wivyn.xcodeproj -scheme Wivyn build")], status(4),
        output: buildLog.prefix(stage > 4 ? buildLog.count : built).joined(separator: "\n"), details: stage > 4 ? .object(["exitCode": .number(0)]) : nil, type: .terminal, "r2")
    }
    if let reply {
      if reply == codingReply { s.wivyn(reply, "r2") } else { s.partial(reply, live: true, "r2") }
    }
    let done = [0, 0, 1, 2, 3, 4][min(stage, 5)]
    let todos = codingTodos.enumerated().map { Todo(content: $1, status: $0 < done ? .completed : $0 == done && reply != codingReply ? .inProgress : .pending) }
    let sampleChanges: [String: TurnChangesSummary] = [
      "r1": TurnChangesSummary(
        requestId: "r1",
        files: [
          TurnChangedFile(path: "/Users/yem/Developer/Wivyn/apps/core/src/main.ts", displayPath: "apps/core/src/main.ts", action: .modified, addedLines: 2, removedLines: 0, viaSubagent: false, incompleteBaseline: false),
          TurnChangedFile(path: "/Users/yem/Developer/Wivyn/apps/core/src/runtime/channel.ts", displayPath: "apps/core/src/runtime/channel.ts", action: .created, addedLines: 64, removedLines: 0, viaSubagent: false, incompleteBaseline: false),
          TurnChangedFile(path: "/Users/yem/Developer/Wivyn/apps/core/src/runtime/serve.ts", displayPath: "apps/core/src/runtime/serve.ts", action: .modified, addedLines: 1, removedLines: 1, viaSubagent: false, incompleteBaseline: false),
        ],
        hasUnknownEffects: true
      ),
    ]
    let overnight = Date().addingTimeInterval(-9 * 3600).formatted(.iso8601)
    let nowIso = Date().formatted(.iso8601)
    return Conversation(items: s.items, turns: [Turn(requestId: "r1", message: "", createdAt: overnight, status: .answered), Turn(requestId: "r2", message: "", createdAt: nowIso, status: reply == codingReply ? .answered : .pending)], todos: todos, turnChanges: sampleChanges)
  }

  static func rewindPreview(conversationId: String, requestId: String) -> RewindPreview {
    RewindPreview(
      conversationId: conversationId,
      requestId: requestId,
      previewToken: "sample-preview-token-0001",
      undoneTurns: requestId == "r1" ? 2 : 1,
      files: [
        RewindPreviewFile(path: "/Users/yem/Developer/Wivyn/apps/core/src/main.ts", displayPath: "apps/core/src/main.ts", action: .restore, status: .clean),
        RewindPreviewFile(path: "/Users/yem/Developer/Wivyn/apps/core/src/runtime/channel.ts", displayPath: "apps/core/src/runtime/channel.ts", action: .delete, status: .clean),
        RewindPreviewFile(path: "/Users/yem/Developer/Wivyn/apps/macos/Wivyn/CoreCommand.swift", displayPath: "apps/macos/Wivyn/CoreCommand.swift", action: .restore, status: .conflict, reason: .externalEdit),
      ],
      hasUnknownEffects: true,
      hasRunningProcesses: false
    )
  }

  private static func codingScript() -> AsyncStream<Conversation> {
    AsyncStream { continuation in
      let task = Task {
        for stage in 1...4 {
          try? await Task.sleep(for: .seconds(stage == 1 ? 2.2 : 1.8))
          continuation.yield(coding(stage: stage, reply: nil))
        }
        for line in 1...buildLog.count {
          try? await Task.sleep(for: .milliseconds(450))
          continuation.yield(coding(stage: 4, reply: nil, built: line))
        }
        continuation.yield(coding(stage: 5, reply: nil))
        try? await Task.sleep(for: .seconds(0.9))
        var sent = codingReply.startIndex
        while sent < codingReply.endIndex, !Task.isCancelled {
          sent = codingReply.index(sent, offsetBy: Int.random(in: 2...14), limitedBy: codingReply.endIndex) ?? codingReply.endIndex
          continuation.yield(coding(stage: 5, reply: String(codingReply[..<sent]) + (sent < codingReply.endIndex ? "" : " ")))
          try? await Task.sleep(for: .milliseconds(Int.random(in: 30...110)))
        }
        continuation.yield(coding(stage: 5, reply: codingReply))
        continuation.finish()
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }

  // MARK: 1, personal daily conversation with multi-bubble rhythm, tool lookup, and ask_owner

  private static let asking: [TranscriptItem] = {
    let s = Script()
    s.owner("周六想去西山走一趟，先帮我看看天气和人少的入口。", "r0")
    s.wivyn("刚帮你看了一眼周末的天气，周六上午是多云转晴，山里风不大。", "r0")
    s.wivyn("走南侧林道往观景台那段最安静，下山刚好能在出口附近喝杯手冲。", "r0")
    s.owner("行，帮我排个不赶的半天路线，顺便查下南门的开放时间。", "r1")
    s.tool("memory_recall", ["query": .string("周末 徒步 偏好")], output: "2026-05 去过植物园，嫌周末人多；喜欢早出门。", "r1")
    s.tool("web_search", ["query": .string("西山森林公园 步道 11 月 红叶")], output: """
      {"provider":"brave","query":"西山森林公园 步道","results":[
      {"title":"西山森林公园秋景 2026：红叶观赏期与步道推荐","url":"https://parks.example.com/xishan/autumn","snippet":"11 月中旬林道红叶正盛，南门入口人流最少，北坡栈道视野开阔。"},
      {"title":"从南门林道走到北坡栈道：一条不赶的半天环线","url":"https://trail.example.com/xishan/loop","snippet":"南门进，沿林荫步道上观景台，经北坡木栈道下山，全程约 6.5 公里，坡度平缓。"},
      {"title":"西山公园开放时间与停车提示","url":"https://parks.example.com/xishan/hours","snippet":"旺季 07:30 开门，周末 09:30 后入口车位紧张。"}]}
      """, type: .json, "r1")
    s.tool("web_fetch", ["url": .string("https://trail.example.com/xishan/loop")], output: """
      {"url":"https://trail.example.com/xishan/loop","title":"从南门林道走到北坡栈道：一条不赶的半天环线","content":"南门早上七点半开门，九点之前进山基本遇不到团队。沿南侧林道缓步上行约五十分钟到观景台，歇一会儿再走北坡木栈道下山，午饭前就能回到山脚咖啡馆。"}
      """, type: .json, "r1")
    s.tool("web_fetch", ["url": .string("https://parks.example.com/xishan/autumn")], .error, output: "HTTP 503 Service Unavailable (https://parks.example.com/xishan/autumn)", "r1")
    s.wivyn("路线大致有了：南门林道进，北坡栈道出，中间翻一小段缓坡。只差一件事要你定。", "r1")
    s.tool("ask_owner", [
      "question": .string("周六几点出门？"),
      "detail": .string("南门**七点半**开门，周末团队一般九点半以后到。早去的话林道基本是空的，`西山南门` 站出来走三分钟就到。"),
      "options": .array([
        .object(["label": .string("七点出门"), "description": .string("八点前到南门，上午清静，午饭前能下山")]),
        .object(["label": .string("九点出门"), "description": .string("睡够再走，林道人多一些，下午顺路在山脚喝杯咖啡")]),
      ]),
    ], .running, id: "ask-1", "r1")
    return s.items
  }()

  // MARK: 4, a turn the owner stopped and a turn that failed

  private static let failing: [TranscriptItem] = {
    let s = Script()
    s.owner("妈妈下个月生日，帮我想想送什么。预算一千以内，她喜欢养花。")
    s.tool("web_search", ["query": .string("送妈妈 生日礼物 园艺 实用")], output: #"{"results":[{"title":"园艺爱好者会用得上的十样东西","url":"https://garden.example.com/gifts","snippet":"一把好剪刀胜过一柜子工具。"}]}"#, type: .json)
    s.tool("web_fetch", ["url": .string("https://garden.example.com/gifts")], .running, live: false)
    s.partial("养花的人最缺的往往不是花，而是趁手的工具。可以考虑一把好的修枝剪，比如", live: false)
    s.owner("等等，她已经有剪刀了。换个方向，想点不是工具的。", "r2")
    s.think("不是工具，那就往体验和消耗品上想：花苗订阅、园艺课、好的盆。", "r2")
    s.tool("web_search", ["query": .string("月季 花苗 订阅 配送")], output: #"{"results":[]}"#, type: .json, "r2")
    s.error("r2")
    return s.items
  }()

  // MARK: 5, a multi-step task tracked with todos

  private static let todoSampleItems: [Todo] = [
    Todo(content: "导出三张卡 11 月的账单为 CSV", status: .completed),
    Todo(content: "按商户合并重复扣款", status: .inProgress),
    Todo(content: "把订阅类支出单独列出来", status: .pending),
    Todo(content: "生成一页汇总，标出比 10 月多的项目", status: .pending),
  ]
  private static let todoTracking: [TranscriptItem] = {
    let s = Script()
    s.owner("帮我把 11 月的账单理一下，我想知道钱都花哪了。")
    s.tool("find", ["pattern": .string("*.csv"), "path": .string("~/Documents/账单")], output: "2026-10/招行.csv\n2026-10/汇总.md\n2026-11/招行.csv\n2026-11/中信.csv", details: .object(["matches": .number(4)]), type: .search)
    s.tool("read", ["path": .string("~/Documents/账单/2026-10/汇总.md")], output: "# 10 月\n\n餐饮 2,140\n订阅 386\n交通 512\n", type: .file)
    s.tool("todo_write", [
      "todos": .array(todoSampleItems.map { item in
        .object(["content": .string(item.content), "status": .string(item.status.rawValue)])
      }),
    ], output: "Task list updated: 1/4 done.", id: "todo-1")
    s.wivyn("照 10 月那份汇总的格式来整理，这样两个月能直接对比。\n\n- 原始 CSV 保持不动，结果写到 `2026-11/汇总.md`\n- 交通卡的账单目录里没有，需要时再补\n- 订阅类支出会单独列出，方便核对想退的两笔")
    return s.items
  }()


  /// Sample diagrams for verifying Pele inline layout and panoramic inspector (small + large architecture charts).
  static let diagrams: [TranscriptItem] = [
    .message(.init(seq: 1, live: false, role: .owner, text: "把 Wivyn 下一代常驻架构和时序交互画两张图给我看看。")),
    .message(.init(seq: 2, live: false, role: .wivyn, text: """
      先看核心四模块闭环（自动适配阅读栏宽度）：

      ```mermaid
      flowchart LR
        S["行程感知 & 时间大脑<br/>(Apple EventKit + 本地排期/精力画像)"] <--> A["常驻托付引擎<br/>(Cron + Heartbeat)"]
        A <--> Q["总控 & 离桌触达<br/>(QuickPanel 总控 + 手机通道)"]
        Q --> S
        H["工程底座护栏<br/>(Lifecycle Hooks + Context/Cache 透视)"] -.保驾护航.-> A
      ```

      再看一张横向较宽的多端时序图（保持可读字号，不压缩成蚂蚁字，可一键展开全景）：

      ```mermaid
      sequenceDiagram
        participant Owner as 主人 (macOS / 手机)
        participant App as Wivyn.app (SwiftUI)
        participant Core as Wivyn Core (Pi Durable)
        participant Mind as Mind SQLite (记忆/脉络)
        participant Hooks as Lifecycle Hooks
        participant Tools as Subagent / MCP 工具层

        Owner->>App: 发起长程任务托付
        App->>Core: JSON-RPC turn.start
        Core->>Mind: recall() 注入长期记忆与挂念
        Mind-->>Core: 返回高置信度节点
        Core->>Hooks: beforeToolCall 护栏校验
        Hooks->>Tools: 在共享工作区调度子代理与工具执行
        Tools-->>Core: 返回改动记录与实测日志
        Core-->>App: 流式推送正文与工具轨迹
        App-->>Owner: 原生桌面渲染 + 离桌通知触达
      ```
      """)),
  ]

  /// Sample conversation showcasing the inline video player when `-videoFixture <path>` is passed in `-design YES`.
  private static func videoShowcase() -> [TranscriptItem] {
    guard let path = UserDefaults.standard.string(forKey: "videoFixture"), !path.isEmpty else {
      return []
    }
    let url = URL(filePath: path).absoluteString
    return [
      .message(.init(seq: 1, live: false, role: .owner, text: "把刚才新做的组件交互完整演示录一段视频发我看看，别发多帧拼图。")),
      .message(.init(seq: 2, live: false, role: .wivyn, text: """
        录好啦，直接原地就能点开看——悬停会浮出磨砂控制条，拖进度条带磁吸时间气泡，也能切倍速、静音或者一键放大：

        ![Wivyn 主界面与心智页交互实录](\(url))

        点画面任意处秒切播放/暂停，播放时移开鼠标控制条会自动收隐，只留一条贴底的紫藤细进度线。
        """)),
    ]
  }

}
