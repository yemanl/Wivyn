import Foundation
import WivynKit

/// Sample data for the settings pages.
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

}
