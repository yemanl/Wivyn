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
  state.reconcile(items: [.tool(settledTool)], turns: [], plan: nil)
  #expect(state.confirmedAnswers.isEmpty)
}

@Test func planInteractionPinsRequestIdAcrossLostAckAndDistinguishesSupersededPlans() throws {
  let convId = "conv-plan"
  var interaction = ConversationInteractionState()
  var submission = ConversationSubmissionState()

  let plan1 = TranscriptItem.Tool(
    seq: 1,
    requestId: "r1",
    live: false,
    callId: "plan-1",
    name: "plan_ready",
    arguments: .object(["plan": .string("旧计划"), "steps": .array([.string("第一步")])]),
    status: .done,
    output: "ok",
    truncated: false,
    contentType: .text
  )
  let adjustMsg = TranscriptItem.Message(seq: 2, requestId: "r2", live: false, role: .owner, text: "把第二步补上")
  let plan2 = TranscriptItem.Tool(
    seq: 3,
    requestId: "r2",
    live: false,
    callId: "plan-2",
    name: "plan_ready",
    arguments: .object(["plan": .string("新计划"), "steps": .array([.string("第一步"), .string("第二步")])]),
    status: .done,
    output: "ok",
    truncated: false,
    contentType: .text
  )
  let readyPlanState = PlanState(conversationId: convId, on: true, ready: "plan-2")

  // Only plan-2 (Core's `ready`) is actionable; older plan-1 is settled and was NOT started.
  #expect(interaction.isPlanActionable(callId: "plan-1", plan: readyPlanState) == false)
  #expect(interaction.isPlanActionable(callId: "plan-2", plan: readyPlanState) == true)

  let firstAttemptOpt = interaction.beginPlanExecution(callId: "plan-2")
  let firstAttempt = try #require(firstAttemptOpt)

  // Suppose `plan.set(on: false)` succeeded in Core, so `plan` is now `{ on: false, ready: nil }`,
  // and then `conversations.submit` lost its ACK (`core_exited`).
  let exitedPlanState = PlanState(conversationId: convId, on: false, ready: nil)
  let subAttempt1Opt = submission.beginPlanExecution(
    conversationId: convId,
    callId: "plan-2",
    requestId: firstAttempt.requestId
  )
  let subAttempt1 = try #require(subAttempt1Opt)
  submission.markUncertain(subAttempt1, coreLost: true)
  interaction.failPlanExecution(callId: "plan-2", message: "连接中断")

  // `plan-2` remains actionable so the owner is never stranded with planning off and no started run,
  // and retrying reuses the exact same `requestId`!
  #expect(interaction.isPlanActionable(callId: "plan-2", plan: exitedPlanState) == true)
  let retryAttemptOpt = interaction.beginPlanExecution(callId: "plan-2")
  let retryAttempt = try #require(retryAttemptOpt)
  #expect(retryAttempt.requestId == firstAttempt.requestId)

  // Once the turn is admitted in snapshot, reconciliation settles `plan-2` as started.
  let execMsg = TranscriptItem.Message(
    seq: 4,
    requestId: retryAttempt.requestId,
    live: false,
    role: .owner,
    text: ConversationInteractionState.planExecutionMessage
  )
  let fullItems: [TranscriptItem] = [.tool(plan1), .message(adjustMsg), .tool(plan2), .message(execMsg)]
  let turns = [
    Turn(requestId: "r1", message: "计划", status: .answered),
    Turn(requestId: "r2", message: "把第二步补上", status: .answered),
    Turn(requestId: retryAttempt.requestId, message: "按计划执行", status: .pending),
  ]
  _ = submission.reconcile(turns: turns, coreConnected: true)
  interaction.reconcile(items: fullItems, turns: turns, plan: exitedPlanState)

  #expect(interaction.isPlanActionable(callId: "plan-2", plan: exitedPlanState) == false)
  #expect(interaction.wasPlanStarted(callId: "plan-1", items: fullItems) == false)
  #expect(interaction.wasPlanStarted(callId: "plan-2", items: fullItems) == true)

  // Even a brand-new `ConversationInteractionState` after app relaunch reconstructs `wasPlanStarted` from Core items!
  let freshAfterRelaunch = ConversationInteractionState()
  #expect(freshAfterRelaunch.wasPlanStarted(callId: "plan-1", items: fullItems) == false)
  #expect(freshAfterRelaunch.wasPlanStarted(callId: "plan-2", items: fullItems) == true)
}

// MARK: - Real Core end-to-end tests (`ask`, `plan`, `todo`)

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

@Test func liveCorePlanModeExecutionUpdatesTodosIdempotentlyAndPersistsAcrossRestart() async throws {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-plan-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }

  let planArgs = #"{"plan":"先盘点文件，再输出汇总。","steps":["读取账单目录","写入月度汇总"]}"#
  let todoUpdateArgs = #"{"todos":[{"content":"读取账单目录","status":"completed"},{"content":"写入月度汇总","status":"in_progress"}]}"#

  let gateway = try LoopbackGateway(replies: [
    // Turn 1 (planning): hands in `plan_ready`, which writes pending todos and terminates the turn
    .chunks(LoopbackGateway.sseToolCall(id: "plan-live-1", name: "plan_ready", argumentsJSON: planArgs), delayMs: 40),
    // Turn 2 (execution): updates todos with `todo_write` and finishes
    .chunks(LoopbackGateway.sseToolCall(id: "todo-live-1", name: "todo_write", argumentsJSON: todoUpdateArgs)),
    LoopbackGateway.streamedAnswer("第一步已完成，第二步正在整理。"),
  ])
  defer { gateway.close() }

  let core1 = try Core(makeInteractiveCoreCommand(root: root, gateway: gateway))
  let convId = UUID().uuidString.lowercased()
  _ = try await core1.call(Modules.Conversations.Create.self, .init(conversationId: convId))

  // Turn on Plan Mode before sending the planning prompt.
  let enabledPlan = try await core1.call(Modules.Plan.Set.self, .init(conversationId: convId, on: true))
  #expect(enabledPlan == PlanState(conversationId: convId, on: true, ready: nil))

  let planTurnReqId = UUID().uuidString.lowercased()
  _ = try await core1.call(
    Modules.Conversations.Submit.self,
    .init(requestId: planTurnReqId, conversationId: convId, message: "帮我先做个计划")
  )

  // Wait for `plan_ready` to complete: `plan.ready == "plan-live-1"` and `todo.read` has the 2 pending steps!
  try await waitForInteractiveCondition {
    let snap = try await core1.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return snap.turns.first?.status == .answered
  }

  let readyPlan = try await core1.call(Modules.Plan.Read.self, .init(conversationId: convId))
  #expect(readyPlan == PlanState(conversationId: convId, on: true, ready: "plan-live-1"))

  let initialTodos = try await core1.call(Modules.Todo.Read.self, .init(conversationId: convId))
  #expect(initialTodos.todos == [
    Todo(content: "读取账单目录", status: .pending),
    Todo(content: "写入月度汇总", status: .pending),
  ])

  // Start execution via `ConversationInteractionState` + `ConversationSubmissionState`:
  // 1. Exit Plan Mode (`plan.set(on: false)`).
  // 2. Submit `"按计划执行"` twice with the pinned `requestId` to verify idempotency (no duplicate execution turn!).
  var interaction = ConversationInteractionState()
  var submission = ConversationSubmissionState()
  #expect(interaction.isPlanActionable(callId: "plan-live-1", plan: readyPlan) == true)

  let execAttemptOpt = interaction.beginPlanExecution(callId: "plan-live-1")
  let execAttempt = try #require(execAttemptOpt)

  let exitedPlan = try await core1.call(Modules.Plan.Set.self, .init(conversationId: convId, on: false))
  #expect(exitedPlan == PlanState(conversationId: convId, on: false, ready: nil))

  let subAttemptOpt = submission.beginPlanExecution(
    conversationId: convId,
    callId: "plan-live-1",
    requestId: execAttempt.requestId
  )
  let subAttempt = try #require(subAttemptOpt)

  _ = try await core1.call(Modules.Conversations.Submit.self, subAttempt.submission)
  // Duplicate submit with the exact same `requestId` (e.g. lost ACK retry) must be a safe no-op!
  _ = try await core1.call(Modules.Conversations.Submit.self, subAttempt.submission)

  // While the execution turn is pending or finishing, verify `plan.set` under a pending turn refuses with `conversation_busy`.
  let hangConvId = UUID().uuidString.lowercased()
  _ = try await core1.call(Modules.Conversations.Create.self, .init(conversationId: hangConvId))
  gateway.enqueue(.hangAfter(partialText: "思考中…"))
  let hangReqId = UUID().uuidString.lowercased()
  _ = try await core1.call(
    Modules.Conversations.Submit.self,
    .init(requestId: hangReqId, conversationId: hangConvId, message: "挂起测试")
  )
  await #expect(throws: CoreError("conversation_busy")) {
    _ = try await core1.call(Modules.Plan.Set.self, .init(conversationId: hangConvId, on: true))
  }
  _ = try await core1.call(Modules.Conversations.Cancel.self, .init(conversationId: hangConvId, requestId: hangReqId))

  try await waitForInteractiveCondition {
    let snap = try await core1.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return snap.turns.count == 2 && snap.turns.allSatisfy { $0.status == .answered }
  }

  let updatedTodos = try await core1.call(Modules.Todo.Read.self, .init(conversationId: convId))
  #expect(updatedTodos.todos == [
    Todo(content: "读取账单目录", status: .completed),
    Todo(content: "写入月度汇总", status: .inProgress),
  ])

  // Close `core1` and reopen `core2` to verify `plan`, `todo`, and started-plan derivation survive restart!
  _ = await core1.close()

  let core2 = try Core(makeInteractiveCoreCommand(root: root, gateway: gateway))
  defer { Task { _ = await core2.close() } }

  let restoredSnap = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
  let restoredPlan = try await core2.call(Modules.Plan.Read.self, .init(conversationId: convId))
  let restoredTodos = try await core2.call(Modules.Todo.Read.self, .init(conversationId: convId))

  #expect(restoredSnap.turns.count == 2)
  #expect(restoredPlan == PlanState(conversationId: convId, on: false, ready: nil))
  #expect(restoredTodos.todos == [
    Todo(content: "读取账单目录", status: .completed),
    Todo(content: "写入月度汇总", status: .inProgress),
  ])

  let restoredInteraction = ConversationInteractionState()
  #expect(restoredInteraction.isPlanActionable(callId: "plan-live-1", plan: restoredPlan) == false)
  #expect(restoredInteraction.wasPlanStarted(callId: "plan-live-1", items: restoredSnap.items) == true)

  _ = await core2.close()
}

@Test func planDetectionIgnoresInterveningBackgroundTaskReports() {
  let reportSource = MessageSource(taskId: "bg-plan-1", status: .finished)
  let planTool = TranscriptItem.tool(.init(
    seq: 1,
    requestId: "req-plan",
    live: false,
    callId: "plan-call-1",
    name: "plan_ready",
    arguments: .object([:]),
    status: .done,
    output: "Ready",
    truncated: false,
    details: .object(["ready": .bool(true)]),
    contentType: .text
  ))
  let reportItem = TranscriptItem.message(.init(
    seq: 2,
    requestId: "req-report",
    live: false,
    role: .owner,
    text: "Background task report",
    source: reportSource
  ))
  let reportReply = TranscriptItem.message(.init(
    seq: 3,
    requestId: "req-report",
    live: false,
    role: .wivyn,
    text: "Acknowledged report"
  ))
  let executeItem = TranscriptItem.message(.init(
    seq: 4,
    requestId: "req-exec",
    live: false,
    role: .owner,
    text: ConversationInteractionState.planExecutionMessage
  ))

  var interaction = ConversationInteractionState()
  _ = interaction.beginPlanExecution(callId: "plan-call-1")
  // An intervening background report before the owner starts execution must not clear pendingPlanExecution.
  interaction.reconcile(
    items: [planTool, reportItem, reportReply],
    turns: [
      Turn(requestId: "req-plan", message: "Plan it", status: .answered, placed: true),
      Turn(requestId: "req-report", message: "Background task report", status: .answered, placed: true, source: reportSource),
    ],
    plan: nil
  )
  #expect(interaction.pendingPlanExecution?.callId == "plan-call-1")

  // Once the owner sends the execution message after the report, wasPlanStarted must return true.
  let fresh = ConversationInteractionState()
  #expect(fresh.wasPlanStarted(callId: "plan-call-1", items: [planTool, reportItem, reportReply, executeItem]) == true)
  // Without the owner execution message, a report alone must not count as started.
  #expect(fresh.wasPlanStarted(callId: "plan-call-1", items: [planTool, reportItem, reportReply]) == false)
}
