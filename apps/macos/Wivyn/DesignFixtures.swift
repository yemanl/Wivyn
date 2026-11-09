import Foundation
import WivynKit

/// Sample data for designing without a model: launch with `-design YES`. Nothing here reaches the core.
enum DesignFixtures {
  static let conversations: [ConversationMetadata] = [
    ("把核心换成 stdio", "2026-11-09T12:40:00Z", "/Users/yem/Developer/Wivyn"),
    ("周末去镰仓的路线", "2026-11-09T09:12:00Z", nil),
    ("读完《雪国》之后", "2026-11-08T22:05:00Z", nil),
    ("Swift 并发里的 Mutex", "2026-11-08T15:30:00Z", "/Users/yem/Developer/Wivyn"),
    ("给妈妈挑生日礼物", "2026-11-07T19:48:00Z", nil),
    ("整理 11 月的账单", "2026-11-06T10:02:00Z", nil),
  ].enumerated().map { index, entry in
    ConversationMetadata(
      conversationId: "00000000-0000-4000-8000-00000000000\(index)", title: entry.0,
      createdAt: entry.1, updatedAt: entry.1, archived: false,
      project: entry.2.map { ConversationProject(cwd: $0, branch: "main") }
    )
  }

  static let transcript: [TranscriptItem] = {
    var seq = 0
    func next() -> Int { seq += 1; return seq }
    let tool = { (name: String, path: String, status: TranscriptItem.Tool.Status, output: String, type: ToolContentType) in
      TranscriptItem.tool(.init(seq: next(), live: status == .running, callId: UUID().uuidString, name: name,
        arguments: .object(["path": .string(path)]), status: status, output: output, truncated: false, contentType: type))
    }
    return [
      .message(.init(seq: next(), live: false, role: .owner, text: "核心现在走的是 IPC 通道，我想换成 stdio，原生 app 直接把它当子进程起。帮我看看要改哪些地方，顺便把关闭流程理一下。")),
      .reasoning(.init(seq: next(), live: false, text: "先看 serve.ts 和 channel 的入口，确认现在谁在写 stdout。日志如果也走 stdout，协议行会被污染，得先把 console 全部改到 stderr。")),
      tool("read", "apps/core/src/runtime/serve.ts", .done, "142 行", .file),
      tool("grep", "console.log", .done, "7 处，都在模块启动日志里", .search),
      tool("bash", "pnpm test", .done, "80 passed", .terminal),
      .message(.init(seq: next(), live: false, role: .wivyn, text: "改动集中在三处，不大：\n\n1. `main.ts` 在加载核心之前把 `console.log` 指到 stderr。stdout 只留给协议，哪个库启动时多嘴一句都不会弄坏通道。\n2. 新增 `channel.ts`：一行一个 JSON，按行读调用、按行写回复和事件。超过上限的调用直接回 `call_too_large`，不硬解析。\n3. 关闭顺序：stdin 关闭或收到信号后，先等在跑的调用结束，再关运行时、释放锁，最后退出码 0。\n\n测试都过了。你那个“顺便理一下关闭流程”，其实是整件事里最容易出错的部分，下次别说得这么轻描淡写。")),
      .message(.init(seq: next(), live: false, role: .owner, text: "好，那 app 那边怎么找到 node？")),
      .reasoning(.init(seq: next(), live: true, text: "开发期可以直接用 fnm 固定的版本……")),
      tool("read", "apps/macos/Wivyn/CoreCommand.swift", .running, "", .file),
    ]
  }()
}
