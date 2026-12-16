import WivynKit

/// Design QA fixtures for long code blocks, wide tables and inline `<br>` rendering.
/// Launch with `-design YES -qaFixture YES -conversation 13|14|15`.
enum DesignFixturesQA {
  static let metadatas: [ConversationMetadata] = [
    ConversationMetadata(
      conversationId: "00000000-0000-4000-8000-000000000013",
      title: "长代码块横向滚动与选中",
      createdAt: "2026-12-16T00:00:00Z",
      updatedAt: "2026-12-16T00:00:00Z",
      archived: false,
      project: nil
    ),
    ConversationMetadata(
      conversationId: "00000000-0000-4000-8000-000000000014",
      title: "表格与 br 换行检查",
      createdAt: "2026-12-16T00:00:00Z",
      updatedAt: "2026-12-16T00:00:00Z",
      archived: false,
      project: nil
    ),
    ConversationMetadata(
      conversationId: "00000000-0000-4000-8000-000000000015",
      title: "宽表格排版检查",
      createdAt: "2026-12-16T00:00:00Z",
      updatedAt: "2026-12-16T00:00:00Z",
      archived: false,
      project: nil
    ),
    ConversationMetadata(
      conversationId: "00000000-0000-4000-8000-000000000016",
      title: "Trace 展开动画检查",
      createdAt: "2026-12-16T00:00:00Z",
      updatedAt: "2026-12-16T00:00:00Z",
      archived: false,
      project: nil
    ),
  ]

  static func conversation(for index: Int) -> Conversation {
    let items: [TranscriptItem]
    switch index {
    case 13: items = codeItems
    case 14: items = tableItems
    case 15: items = wideTableItems
    default: items = traceItems
    }
    return Conversation(items: items, turns: [Turn(requestId: "r1", message: "", status: .answered)])
  }

  private static let traceItems: [TranscriptItem] = [
    .message(.init(seq: 1, live: false, role: .owner, text: "帮我检查一下 trace 展开的动画和顺序。")),
    .reasoning(.init(seq: 2, requestId: "r1", live: false, text: "先看一下项目结构，再定位具体文件。")),
    .tool(.init(seq: 3, requestId: "r1", live: false, callId: "qa-1", name: "read", arguments: .object(["path": .string("apps/core/src/runtime/serve.ts")]), status: .done, output: "line 1\nline 2\nline 3", truncated: false, details: nil, contentType: .file)),
    .tool(.init(seq: 4, requestId: "r1", live: false, callId: "qa-2", name: "grep", arguments: .object(["pattern": .string("console\\.log")]), status: .done, output: "apps/core/src/main.ts:12: console.log(...)", truncated: false, details: nil, contentType: .search)),
    .tool(.init(seq: 5, requestId: "r1", live: false, callId: "qa-3", name: "edit", arguments: .object(["path": .string("apps/core/src/main.ts")]), status: .done, output: "Successfully replaced 1 block(s).", truncated: false, details: .object(["diff": .string(" 1 import { serve }\n+2 // stdout\n-3 // TODO\n 4 ")]), contentType: .diff)),
    .tool(.init(seq: 6, requestId: "r1", live: false, callId: "qa-4", name: "bash", arguments: .object(["command": .string("pnpm test --filter core")]), status: .done, output: "Tests 80 passed (80)", truncated: false, details: nil, contentType: .terminal)),
    .tool(.init(seq: 7, requestId: "r1", live: false, callId: "qa-5", name: "edit", arguments: .object(["path": .string("apps/core/src/runtime/serve.ts")]), status: .done, output: "Successfully replaced 1 block(s).", truncated: false, details: .object(["diff": .string(" 88 await pending.settled()\n-89 lock.release()\n+90 lock.release()\n 91 exit(0)")]), contentType: .diff)),
    .tool(.init(seq: 8, requestId: "r1", live: false, callId: "qa-6", name: "bash", arguments: .object(["command": .string("pnpm test --filter core")]), status: .done, output: "Tests 80 passed (80)", truncated: false, details: nil, contentType: .terminal)),
    .reasoning(.init(seq: 9, requestId: "r1", live: false, text: "都改完了，跑测试确认一下。")),
    .message(.init(seq: 10, requestId: "r1", live: false, role: .wivyn, text: "改动集中在三处，测试都过了。")),
  ]

  private static let codeItems: [TranscriptItem] = [
    .message(.init(seq: 1, live: false, role: .owner, text: "帮我看看这段特别长的单行代码怎么排版。")),
    .message(.init(seq: 2, live: false, role: .wivyn, text: """
      这段代码只有一行，应该保持单行、可以横向滚动，而不是折行：

      ```typescript
      export const createConversationGuard = (options: { maxTurns: number; idleMs: number; onIdle: (conversationId: string, lastActiveAt: number) => void }) => ({ conversationId: "00000000-0000-4000-8000-000000000013", maxTurns: options.maxTurns, idleMs: options.idleMs, createdAt: 1734307200000, updatedAt: 1734307200000 })
      ```

      就算把它拖选高亮，也应该一眼看得清选中的范围。
      """)),
  ]

  private static let tableItems: [TranscriptItem] = [
    .message(.init(seq: 1, live: false, role: .owner, text: "表格里用 `<br>` 换行，现在显示得怎么样？")),
    .message(.init(seq: 2, live: false, role: .wivyn, text: """
      段落里的换行：第一行说明<br>第二行说明，读起来应该自然断开。

      | 方案 | 适用场景 | 说明 |
      | :--- | :--- | :--- |
      | `Mutex` | 保护一小块同步状态<br>临界区里不能有 `await`<br>开销约 20 ns | 适合 `Sendable` 类里的缓存。 |
      | `actor` | 需要异步协作的状态<br>操作本身要等待网络或磁盘 | 每次调用都是挂起点，两次 `await` 之间状态可能被其他任务修改。 |
      | 普通锁 | 遗留回调接口<br>不能改 async 的调用链 | 需要自己确认没有数据竞争，也不要长时间持有。 |

      表格和段落里的 `<br>` 都应该真正换行，而不是显示字面量。
      """)),
  ]

  private static let wideTableItems: [TranscriptItem] = [
    .message(.init(seq: 1, live: false, role: .owner, text: "五列的宽表格现在排得整不整齐？")),
    .message(.init(seq: 2, live: false, role: .wivyn, text: """
      下面是一张五列表格，各列宽度应该规整、对齐稳定：

      | 项目 | 负责人 | 状态 | 截止时间 | 备注 |
      | :--- | :--- | :--- | :--- | :--- |
      | 会话缓存整理 | 阿澈 | 进行中 | 12 月 18 日 | 先补测试再改读写路径 |
      | 表格列宽重排 | 小藤 | 待开始 | 12 月 19 日 | 需要同时验证 `<br>` 换行 |
      | 长代码横向滚动 | 小藤 | 待开始 | 12 月 19 日 | 触控板双指横滑必须可用 |
      | 选中高亮对比度 | 阿澈 | 待开始 | 12 月 20 日 | 在代码块里拖选文字时清晰可见 |

      表格后面还有一段正文，用来检查块前后的留白是否舒服。
      """)),
  ]
}
