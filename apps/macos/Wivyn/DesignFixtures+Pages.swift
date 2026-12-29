import Foundation
import WivynKit

/// Sample data for the settings pages.
extension DesignFixtures {
  // MARK: Models

  static let models = ModelStatusValue(
    gateway: GatewayStatus(
      name: "Magpie",
      api: .openaiCompletions,
      baseUrl: "http://127.0.0.1:3425/v1",
      models: [
        GatewayModel(id: "auto/glm-5.3", label: "GLM-5.3", group: "auto", contextWindow: 1_000_000, maxTokens: 64_000, reasoning: true, thinking: .medium, images: false),
        GatewayModel(id: "codex/gpt-6.1-terra", label: "GPT-6.1 Terra", group: "codex", contextWindow: 500_000, maxTokens: 128_000, reasoning: true, thinking: .medium, images: true),
        GatewayModel(id: "agy-cli/gemini-4-hydrogen", label: "Gemini 4 Hydrogen", group: "agy-cli", contextWindow: 1_048_576, maxTokens: 65_536, reasoning: true, thinking: .medium, images: true),
        GatewayModel(id: "agy-cli/gemini-4-argon", label: "Gemini 4 Argon", group: "agy-cli", contextWindow: 1_048_576, maxTokens: 65_536, reasoning: false, images: true),
      ],
      configured: true,
      hasKey: false
    ),
    defaultModel: "agy-cli/gemini-4-hydrogen",
    compaction: CompactionPreference(enabled: true, thresholdPercent: .v85),
    configured: true
  )

  /// What the gateway says it offers, by its address.
  static func discovered(_ baseUrl: String) -> [GatewayModel] {
    models.gateway.models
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
    McpServer(name: "linear", description: "读写 Linear 的 issue、项目和评论", status: .connected, transport: .http, toolCount: 42, schemaVersion: "8a1f3c2d9b4e7012"),
    McpServer(name: "github", description: "仓库、PR 和 Actions", status: .connected, transport: .stdio, toolCount: 31, schemaVersion: "4c92a0e1b5d83f76"),
    McpServer(name: "billing", description: "账单与发票查询", status: .needsAuth, transport: .http, toolCount: 0, lastError: "Missing required credentials (${BILLING_API_KEY})", authHint: "Missing environment variable(s): BILLING_API_KEY"),
    McpServer(name: "notion", description: "", status: .error, transport: .stdio, toolCount: 0, lastError: "spawn npx ENOENT：找不到 npx。核心启动时的 PATH 里没有 Node，把 command 换成绝对路径试试。"),
    McpServer(name: "playwright", description: "开一个浏览器，点页面、截图", status: .connected, transport: .stdio, toolCount: 18, schemaVersion: "f31a98c02d74e51b"),
  ]

}
