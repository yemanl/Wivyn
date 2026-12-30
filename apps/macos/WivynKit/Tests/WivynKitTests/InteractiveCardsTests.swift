import Foundation
import Testing
import WivynKit

private let interactiveRepoRoot = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../..").standardized

private func makeInteractiveCoreCommand(root: URL, gateway: LoopbackGateway) -> Core.Command {
  var environment = ProcessInfo.processInfo.environment
  environment["WIVYN_HOME"] = root.appending(path: "home").path
  environment["WIVYN_DATA_DIRECTORY"] = root.appending(path: "data").path
  environment["WIVYN_MODEL_ENABLED"] = "1"
  environment["WIVYN_MODEL_BASE_URL"] = gateway.baseUrl
  environment["WIVYN_MODEL_ID"] = "offline"
  environment["WIVYN_MODEL_API_KEY"] = "offline-test-key"
  let entry = interactiveRepoRoot.appending(path: "apps/core/dist/main.js").path
  return Core.Command(
    executable: URL(filePath: "/usr/bin/env"),
    arguments: ["node", entry],
    environment: environment,
    directory: root.deletingLastPathComponent()
  )
}

nonisolated(nonsending)
private func waitForInteractiveCondition(
  timeoutMs: Int = 10_000,
  _ predicate: () async throws -> Bool
) async throws {
  let attempts = max(1, timeoutMs / 25)
  for _ in 0..<attempts {
    if try await predicate() { return }
    try await Task.sleep(for: .milliseconds(25))
  }
  Issue.record("Timed out waiting after \(timeoutMs)ms")
}

// MARK: - Native state mapping & validation unit tests

@Test func askInteractionStateEnforcesOptionsAllowTextLengthAndConfirmation() {
  let optionsOnlyTool = TranscriptItem.Tool(
    seq: 1,
    requestId: "req-1",
    live: true,
    callId: "ask-1",
    name: "ask_owner",
    arguments: .object([
      "question": .string("选哪个方案？"),
      "options": .array([
        .object(["label": .string("方案 A")]),
        .object(["label": .string("方案 B")]),
      ]),
      "allowText": .bool(false),
    ]),
    status: .running,
    output: "",
    truncated: false,
    contentType: .text
  )
  let items: [TranscriptItem] = [.tool(optionsOnlyTool)]

  var state = ConversationInteractionState()
  let waiting = WaitingAsk.current(in: items, confirmedAnswers: state.confirmedAnswers)
  #expect(waiting?.callId == "ask-1")
  #expect(waiting?.question.allowsText == false)

  if let question = waiting?.question {
    let invalidFreeText = state.beginAnswer(callId: "ask-1", rawAnswer: "自己写一个方案 C", question: question)
    #expect(invalidFreeText == nil)
    #expect(state.askError?.callId == "ask-1")

    let tooLong = state.beginAnswer(
      callId: "ask-1",
      rawAnswer: String(repeating: "A", count: 4_001),
      question: Step(TranscriptItem.Tool(
        seq: 2,
        requestId: "req-1",
        live: true,
        callId: "ask-1",
        name: "ask_owner",
        arguments: .object(["question": .string("自由回答")]),
        status: .running,
        output: "",
        truncated: false,
        contentType: .text
      )).question
    )
    #expect(tooLong == nil)

    let validChoice = state.beginAnswer(callId: "ask-1", rawAnswer: "  方案 A  ", question: question)
    #expect(validChoice == "方案 A")
    #expect(state.answeringCallId == "ask-1")

    // Double-click while in flight is rejected.
    let duplicateClick = state.beginAnswer(callId: "ask-1", rawAnswer: "方案 B", question: question)
    #expect(duplicateClick == nil)

    state.confirmAnswer(callId: "ask-1", answer: "方案 A")
    #expect(state.answeringCallId == nil)
    #expect(WaitingAsk.current(in: items, confirmedAnswers: state.confirmedAnswers) == nil)
  }

  // Once snapshot lands with `details.answer`, temporary cache is pruned cleanly.
  var settledTool = optionsOnlyTool
  settledTool.live = false
  settledTool.status = .done
  settledTool.details = .object(["answer": .string("方案 A")])
  state.reconcile(items: [.tool(settledTool)], turns: [])
  #expect(state.confirmedAnswers.isEmpty)
}

// MARK: - Real Core end-to-end tests (`ask`, `todo`)

@Test func liveCoreAskOwnerHandlesOptionsFreeTextIdempotencyConflictsCancelAndRestart() async throws {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-ask-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }

  let ask1Args = #"{"question":"周六几点出门？","detail":"早去清静","options":[{"label":"七点出门","description":"清静"},{"label":"九点出门","description":"睡饱"}],"allowText":false}"#
  let ask2Args = #"{"question":"晚饭想吃什么？","allowText":true}"#
  let ask3Args = #"{"question":"还要顺路买咖啡吗？","options":[{"label":"买"},{"label":"不买"}]}"#

  let gateway = try LoopbackGateway(replies: [
    // Turn 1: options-only `ask_owner` -> answered -> final reply
    .chunks(LoopbackGateway.sseToolCall(id: "ask-opt", name: "ask_owner", argumentsJSON: ask1Args)),
    LoopbackGateway.streamedAnswer("好，那就七点出门。"),
    // Turn 2: free-text `ask_owner` across Core restart -> answered -> final reply
    .chunks(LoopbackGateway.sseToolCall(id: "ask-restart", name: "ask_owner", argumentsJSON: ask2Args)),
    LoopbackGateway.streamedAnswer("收到，晚饭吃荞麦面。"),
    // Turn 3: `ask_owner` cancelled by owner
    .chunks(LoopbackGateway.sseToolCall(id: "ask-cancel", name: "ask_owner", argumentsJSON: ask3Args)),
  ])
  defer { gateway.close() }

  let core1 = try Core(makeInteractiveCoreCommand(root: root, gateway: gateway))
  let convId = UUID().uuidString.lowercased()
  _ = try await core1.call(Modules.Conversations.Create.self, .init(conversationId: convId))

  // 1. Options-only ask (`allowText: false`)
  _ = try await core1.call(
    Modules.Conversations.Submit.self,
    .init(requestId: UUID().uuidString.lowercased(), conversationId: convId, message: "帮我定出发时间")
  )
  try await waitForInteractiveCondition {
    let snap = try await core1.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return WaitingAsk.current(in: snap.items)?.callId == "ask-opt"
  }

  // Non-option text is rejected with `invalid_answer` while keeping the ask open.
  await #expect(throws: CoreError("invalid_answer")) {
    _ = try await core1.call(
      Modules.Ask.Answer.self,
      .init(conversationId: convId, callId: "ask-opt", answer: "十一点再走")
    )
  }

  // Valid option answer wakes the turn; repeating the same answer is idempotent; a different answer conflicts.
  let answered1 = try await core1.call(
    Modules.Ask.Answer.self,
    .init(conversationId: convId, callId: "ask-opt", answer: "七点出门")
  )
  #expect(answered1.answer == "七点出门")

  let repeated1 = try await core1.call(
    Modules.Ask.Answer.self,
    .init(conversationId: convId, callId: "ask-opt", answer: "七点出门")
  )
  #expect(repeated1.answer == "七点出门")

  await #expect(throws: CoreError("answer_conflict")) {
    _ = try await core1.call(
      Modules.Ask.Answer.self,
      .init(conversationId: convId, callId: "ask-opt", answer: "九点出门")
    )
  }

  try await waitForInteractiveCondition {
    let snap = try await core1.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return snap.turns.first?.status == .answered
  }
  let settledSnap1 = try await core1.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
  let settledAsk1 = settledSnap1.items.compactMap { item -> Step? in
    if case .tool(let tool) = item, tool.callId == "ask-opt" { return Step(tool) }
    return nil
  }.first
  #expect(settledAsk1?.question.answer == "七点出门")
  #expect(WaitingAsk.current(in: settledSnap1.items) == nil)

  // 2. Unanswered `ask_owner` survives Core close + restart and resumes on free-text answer!
  _ = try await core1.call(
    Modules.Conversations.Submit.self,
    .init(requestId: UUID().uuidString.lowercased(), conversationId: convId, message: "晚饭呢？")
  )
  try await waitForInteractiveCondition {
    let snap = try await core1.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return WaitingAsk.current(in: snap.items)?.callId == "ask-restart"
  }

  _ = await core1.close()

  let core2 = try Core(makeInteractiveCoreCommand(root: root, gateway: gateway))
  defer { Task { _ = await core2.close() } }

  // Wait for Pi Durable to resume the interrupted `ask_owner` tool call in `core2`, then answer in free text.
  var resumedAnswer: Modules.Ask.Answer.Output?
  try await waitForInteractiveCondition {
    let snap = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    guard WaitingAsk.current(in: snap.items)?.callId == "ask-restart" else { return false }
    do {
      resumedAnswer = try await core2.call(
        Modules.Ask.Answer.self,
        .init(conversationId: convId, callId: "ask-restart", answer: "荞麦面")
      )
      return true
    } catch let error as CoreError where error.code == "unknown_ask" {
      return false
    }
  }
  #expect(resumedAnswer?.answer == "荞麦面")

  try await waitForInteractiveCondition {
    let snap = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return snap.turns.count == 2 && snap.turns.allSatisfy { $0.status == .answered }
  }

  // 3. Cancelling a waiting `ask_owner` closes it unanswered (`state == .interrupted`) and refuses late `ask.answer`.
  let cancelReqId = UUID().uuidString.lowercased()
  _ = try await core2.call(
    Modules.Conversations.Submit.self,
    .init(requestId: cancelReqId, conversationId: convId, message: "咖啡？")
  )
  try await waitForInteractiveCondition {
    let snap = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return WaitingAsk.current(in: snap.items)?.callId == "ask-cancel"
  }

  _ = try await core2.call(Modules.Conversations.Cancel.self, .init(conversationId: convId, requestId: cancelReqId))
  try await waitForInteractiveCondition {
    let snap = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return snap.turns.last?.status == .cancelled
  }

  let cancelledSnap = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
  #expect(WaitingAsk.current(in: cancelledSnap.items) == nil)
  let cancelledStep = cancelledSnap.items.compactMap { item -> Step? in
    if case .tool(let tool) = item, tool.callId == "ask-cancel" { return Step(tool) }
    return nil
  }.first
  #expect(cancelledStep?.state != .waiting)
  #expect(cancelledStep?.state == .failed)
  #expect(cancelledStep?.question.answer == nil)

  await #expect(throws: CoreError("unknown_ask")) {
    _ = try await core2.call(
      Modules.Ask.Answer.self,
      .init(conversationId: convId, callId: "ask-cancel", answer: "买")
    )
  }

  _ = await core2.close()
}

@Test func liveCoreTodoWriteUpdatesTodosAndPersistsAcrossRestart() async throws {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-todo-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }

  let todoUpdateArgs = #"{"todos":[{"content":"读取账单目录","status":"completed"},{"content":"写入月度汇总","status":"in_progress"}]}"#

  let gateway = try LoopbackGateway(replies: [
    .chunks(LoopbackGateway.sseToolCall(id: "todo-live-1", name: "todo_write", argumentsJSON: todoUpdateArgs)),
    LoopbackGateway.streamedAnswer("第一步已完成，第二步正在整理。"),
  ])
  defer { gateway.close() }

  let core1 = try Core(makeInteractiveCoreCommand(root: root, gateway: gateway))
  let convId = UUID().uuidString.lowercased()
  _ = try await core1.call(Modules.Conversations.Create.self, .init(conversationId: convId))

  let reqId = UUID().uuidString.lowercased()
  let submission = Submission(requestId: reqId, conversationId: convId, message: "整理账单并记录任务进度")
  _ = try await core1.call(Modules.Conversations.Submit.self, submission)
  // Duplicate submit with the exact same `requestId` (e.g. lost ACK retry) must be a safe no-op!
  _ = try await core1.call(Modules.Conversations.Submit.self, submission)

  try await waitForInteractiveCondition {
    let snap = try await core1.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return snap.turns.count == 1 && snap.turns.allSatisfy { $0.status == .answered }
  }

  let updatedTodos = try await core1.call(Modules.Todo.Read.self, .init(conversationId: convId))
  #expect(updatedTodos.todos == [
    Todo(content: "读取账单目录", status: .completed),
    Todo(content: "写入月度汇总", status: .inProgress),
  ])

  _ = await core1.close()

  let core2 = try Core(makeInteractiveCoreCommand(root: root, gateway: gateway))
  defer { Task { _ = await core2.close() } }

  let restoredSnap = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
  let restoredTodos = try await core2.call(Modules.Todo.Read.self, .init(conversationId: convId))

  #expect(restoredSnap.turns.count == 1)
  #expect(restoredTodos.todos == [
    Todo(content: "读取账单目录", status: .completed),
    Todo(content: "写入月度汇总", status: .inProgress),
  ])

  _ = await core2.close()
}
