import Foundation
import WivynKit

/// Sample data for the settings and memory pages.
extension DesignFixtures {
  // MARK: Models

  static let models = ModelStatusValue(
    providers: [
      ProviderStatus(id: "anthropic", name: "Anthropic", api: .anthropicMessages, baseUrl: "https://api.anthropic.com", enabled: true, models: [
        ConfiguredModel(id: "claude-fable-5-2", label: "Fable 5.2", contextWindow: 1_000_000, maxTokens: 64_000, reasoning: true, thinking: .medium, images: true),
        ConfiguredModel(id: "claude-opus-5-5", label: "Opus 5.5", contextWindow: 200_000, maxTokens: 32_000, reasoning: true, thinking: .high, images: true),
        ConfiguredModel(id: "claude-haiku-5-5", label: "Haiku 5.5", contextWindow: 200_000, maxTokens: 16_384, reasoning: false, images: true),
      ], configured: true),
      ProviderStatus(id: "openai", name: "OpenAI", api: .openaiResponses, baseUrl: "https://api.openai.com/v1", enabled: true, models: [
        ConfiguredModel(id: "gpt-5", label: "GPT-5", contextWindow: 400_000, maxTokens: 32_000, reasoning: true, thinking: .medium, images: true),
      ], configured: true),
      ProviderStatus(id: "deepseek", name: "DeepSeek", api: .openaiCompletions, baseUrl: "https://api.deepseek.com/v1", enabled: true, models: [
        ConfiguredModel(id: "deepseek-reasoner", label: "DeepSeek R1", contextWindow: 64_000, maxTokens: 8_192, reasoning: true, thinking: .max, images: false),
      ], configured: false),
      ProviderStatus(id: "ollama", name: "本机 Ollama", api: .openaiCompletions, baseUrl: "http://localhost:11434/v1", enabled: false, models: [
        ConfiguredModel(id: "qwen3-coder", contextWindow: 256_000, maxTokens: 16_384, reasoning: false, images: false),
      ], configured: true),
    ],
    defaultModel: DefaultModelRef(provider: "anthropic", modelId: "claude-opus-5-5"),
    compaction: CompactionPreference(enabled: true, thresholdPercent: .v85),
    configured: true
  )

  /// What a provider says it offers, by its address.
  static func discovered(_ baseUrl: String) -> [String] {
    if baseUrl.contains("deepseek") { return ["deepseek-chat", "deepseek-reasoner"] }
    if baseUrl.contains("anthropic") { return ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] }
    if baseUrl.contains("openai.com") { return ["gpt-5", "gpt-5-mini", "gpt-5-nano", "gpt-4.1", "gpt-4.1-mini", "o3", "o4-mini", "gpt-4o", "gpt-4o-mini", "codex-mini-latest", "text-embedding-3-large", "whisper-1"] }
    return ["qwen3-coder", "qwen3-max", "kimi-k2", "glm-4.6", "deepseek-r1", "gemini-2.5-pro", "gemini-2.5-flash", "grok-4", "llama-4-70b", "mistral-large", "codestral-latest", "minimax-m2"]
  }

  // MARK: Skills and MCP

  static let skillFiles: [FileSkill] = [
    FileSkill(name: "release", description: "按这个仓库的规矩发版：跑四项检查、改 STATUS、打 tag", path: "/Users/yem/Developer/Wivyn/.wivyn/skills/release/SKILL.md", scope: .project, commands: ["check", "notes"]),
    FileSkill(name: "review", description: "把改动从头到尾看一遍，挑出真问题", path: "~/.wivyn/skills/review/SKILL.md", scope: .global),
    FileSkill(name: "commit", description: "按仓库的习惯写提交信息并提交", path: "~/.wivyn/skills/commit/SKILL.md", scope: .global),
    FileSkill(name: "release-notes", description: "从提交里整理一份更新说明", path: "~/.wivyn/skills/release-notes/SKILL.md", scope: .global),
    FileSkill(name: "weekly", description: "把这一周做过的事收成周记", path: "~/.wivyn/skills/weekly/SKILL.md", scope: .global, commands: ["draft", "send"]),
    FileSkill(name: "translate", description: "中英互译，保留术语和语气", path: "~/.wivyn/skills/translate/SKILL.md", scope: .global),
  ]

  static func skillInstructions(_ name: String) -> String {
    """
    # \(name)

    在主人要求看改动、或者一段工作收尾之前用。目标是挑出**会出事**的地方，不是挑风格。

    ## 怎么看

    1. 先读 `git diff` 的全貌，弄清这次改动想做成什么。
    2. 一个文件一个文件过，每处改动问三件事：输入不对时会怎样，并发时会怎样，失败后留下什么。
    3. 只报有把握的问题。拿不准的，写成问题问主人，不要写成结论。

    ## 怎么说

    - 每个问题一句话说清：在哪、会怎样、怎么触发。
    - 按严重程度排，最要紧的放最前面。
    - 没有问题就直说没有，不要凑数。

    ```bash
    git diff --stat main...HEAD
    ```

    > 测试没覆盖到的改动，单独列出来。
    """
  }

  static let servers: [McpServer] = [
    McpServer(name: "linear", description: "读写 Linear 的 issue、项目和评论", status: .connected, tools: 42),
    McpServer(name: "github", description: "仓库、PR 和 Actions", status: .connected, tools: 31),
    McpServer(name: "notion", description: "", status: .failed, error: "spawn npx ENOENT：找不到 npx。核心启动时的 PATH 里没有 Node，把 command 换成绝对路径试试。"),
    McpServer(name: "playwright", description: "开一个浏览器，点页面、截图", status: .connected, tools: 18),
  ]

  // MARK: Memory

  private static let home = "/Users/yem/.wivyn"

  static let memoryFiles: [MemoryFile] = [
    MemoryFile(path: "\(home)/USER.md", kind: .user, name: "USER.md", size: 1_420, modified: "2026-11-08T21:14:00Z"),
    MemoryFile(path: "\(home)/MEMORY.md", kind: .memory, name: "MEMORY.md", size: 13_900, modified: "2026-11-10T08:02:00Z"),
    MemoryFile(path: "\(home)/projects/Wivyn-3f2a9c1b/MEMORY.md", kind: .project, name: "Wivyn-3f2a9c1b", project: "/Users/yem/Developer/Wivyn", size: 2_260, modified: "2026-11-09T12:40:00Z"),
    MemoryFile(path: "\(home)/projects/Snoozy-91c07be2/MEMORY.md", kind: .project, name: "Snoozy-91c07be2", project: "/Users/yem/Developer/Snoozy", size: 0),
  ] + ["2026-11-10", "2026-11-09", "2026-11-08", "2026-11-07", "2026-11-06", "2026-11-05", "2026-11-03", "2026-11-02", "2026-10-31", "2026-10-30", "2026-10-28", "2026-10-27", "2026-10-21"].map {
    MemoryFile(path: "\(home)/memory/\($0).md", kind: .note, name: $0, size: 640, modified: "\($0)T22:00:00Z")
  } + [MemoryFile(path: "\(home)/VESPER.md", kind: .vesper, name: "VESPER.md", size: 0)]

  static let memoryTexts: [String: String] = {
    var texts = [
      "\(home)/USER.md": """
      # 关于主人

      - 叫 Liu，做独立开发，主力语言 Swift 和 TypeScript。
      - 住在东京，时区 JST。工作日晚上和周末写自己的项目。
      - 说话直接，不喜欢客套和铺垫。先给结论，再给原因。
      - 中文交流；代码、命令和术语保持原文。

      ## 偏好

      - 界面要有质感：字阶克制，留白够，动效轻。反感「AI 塑料味」的渐变和发光。
      - 喜欢紫藤。Wivyn 的名字和配色都从它来。
      - 读日本文学，最近在重读川端康成。

      ## 家里

      - 妈妈的生日是 11 月 23 日，喜欢茶具和围巾。
      """,
      "\(home)/MEMORY.md": """
      # 长期记忆

      ## 做事的规矩

      - 提交前跑完四项检查：`pnpm typecheck && pnpm test && pnpm build && pnpm run docs`。
      - 直接在 `main` 上干活，提交信息里带 Linear 的编号。
      - 不确定的设计先在样例数据上画出来给主人看，不要先写一堆逻辑。

      ## 学到的事

      - 主人不要「小藤团子」这个形象了，品牌只留紫藤本身。
      - 暗色主题不要发光和高饱和靛蓝，要像漆器一样沉。
      - 回答里的 Markdown 标题不要放大，和正文一个字号最舒服。

      ## 常用的东西

      | 东西 | 在哪 |
      | --- | --- |
      | Node | fnm 固定的 22.22.3 |
      | 数据目录 | 仓库里的 `data/` |
      | 设计样例 | `-design YES` |

      """ + (1...150).map { "- 第 \($0) 条零碎的记录：某次对话里顺手记下的一个小事实，留着以后可能用得上，占了这个文件不少地方。" }.joined(separator: "\n"),
      "\(home)/projects/Wivyn-3f2a9c1b/MEMORY.md": """
      # Wivyn

      原生 macOS app（SwiftUI）加一个 Node 核心，核心作为子进程，走 stdio。

      ## 约定

      - 颜色和尺寸全部来自 `Theme.swift`，不在视图里写死。
      - 协议改了要跑 `pnpm swift` 重新生成 Swift 类型。
      - 不引第三方 Swift 包，除非主人点头。

      ## 踩过的坑

      - `NavigationSplitView` 的玻璃侧栏会把画布切成几块，所以侧栏是自己画的。
      - SwiftUI 的 `preferredColorScheme` 设过之后回不到跟随系统，主题要设在 `NSApplication` 上。
      """,
    ]
    for file in memoryFiles where file.kind == .note {
      texts[file.path] = """
      # \(file.name)

      - 上午把侧边栏改成了「项目 + 最近」，主人说紫藤背景的摆法先这样，回头再看。
      - 主人提到周末想去镰仓，查了江之电的时刻表。
      - 核心换成 stdio 之后，启动比原来快了一截。
      """
    }
    return texts
  }()

  /// A search over the sample: lines of the sample files that hold the query, and two conversations that would.
  static func memoryHits(_ query: String, in texts: [String: String]) -> (memory: [MemoryHit], sessions: [SessionHit]) {
    let memory = texts.sorted { $0.key < $1.key }.flatMap { path, text in
      text.split(separator: "\n", omittingEmptySubsequences: false).enumerated()
        .filter { $0.element.localizedCaseInsensitiveContains(query) }
        .prefix(2).map { MemoryHit(path: path, line: $0.offset + 1, snippet: String($0.element)) }
    }
    let said = [
      (4, SessionHit.Role.owner, "想挑一条\(query)色的围巾，她一直喜欢这个颜色。"),
      (2, .wivyn, "《雪国》里没有写到\(query)，不过川端在《古都》里写过一棵老树上的花。"),
    ]
    let sessions = memory.isEmpty ? [] : said.map { index, role, snippet in
      SessionHit(conversationId: conversations[index].conversationId, title: conversations[index].title, role: role, at: conversations[index].updatedAt, snippet: snippet)
    }
    return (Array(memory.prefix(8)), sessions)
  }
}
