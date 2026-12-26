import Foundation
import Testing
import WivynKit

private let repoRoot = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../..").standardized

private func startLiveCore(gateway: LoopbackGateway? = nil, root existingRoot: URL? = nil) throws -> (Core, URL) {
  let root = existingRoot ?? FileManager.default.temporaryDirectory.appending(path: "wivyn-live-\(UUID().uuidString)")
  var environment = ProcessInfo.processInfo.environment
  environment["WIVYN_HOME"] = root.appending(path: "home").path
  environment["WIVYN_DATA_DIRECTORY"] = root.appending(path: "data").path
  if let gateway {
    environment["WIVYN_MODEL_ENABLED"] = "1"
    environment["WIVYN_MODEL_BASE_URL"] = gateway.baseUrl
    environment["WIVYN_MODEL_ID"] = "offline"
    environment["WIVYN_MODEL_API_KEY"] = "offline-test-key"
  } else {
    environment["WIVYN_MODEL_ENABLED"] = "0"
  }
  let entry = repoRoot.appending(path: "apps/core/dist/main.js").path
  let core = try Core(.init(
    executable: URL(filePath: "/usr/bin/env"),
    arguments: ["node", entry],
    environment: environment,
    directory: root.deletingLastPathComponent()
  ))
  return (core, root)
}

private func waitUntil(
  timeoutMs: Int = 8_000,
  _ condition: () async throws -> Bool
) async throws {
  let attempts = max(1, timeoutMs / 25)
  for _ in 0..<attempts {
    if try await condition() { return }
    try await Task.sleep(for: .milliseconds(25))
  }
  Issue.record("Timed out waiting for condition after \(timeoutMs)ms")
}

// MARK: - Pure state machine unit tests

@Test func activityStreamTrackerValidatesSequenceAndGeneration() {
  let conversationId = UUID().uuidString.lowercased()
  var tracker = ActivityStreamTracker(conversationId: conversationId, streamId: "stream-1")

  let idleProjection = ActivityProjection(status: .idle, tools: [], requests: [], windowed: false)
  let runningProjection = ActivityProjection(
    status: .running,
    provisional: .init(text: "你好", truncated: false),
    tools: [],
    requests: [.pending(.init(requestId: UUID().uuidString.lowercased()))],
    windowed: false
  )

  // Foreign stream events are ignored.
  let ignored = tracker.apply([
    .snapshot(.init(
      conversationId: conversationId,
      streamId: "other-stream",
      snapshotGeneration: "gen-1",
      projection: idleProjection
    ))
  ])
  #expect(ignored == .unchanged)

  // Initial snapshot sets seq=1 and snapshotGeneration.
  let snapOutcome = tracker.apply([
    .snapshot(.init(
      conversationId: conversationId,
      streamId: "stream-1",
      snapshotGeneration: "gen-1",
      projection: idleProjection
    ))
  ])
  #expect(snapOutcome == .updated(idleProjection))
  #expect(tracker.lastSeq == 1)
  #expect(tracker.snapshotGeneration == "gen-1")

  // Sequential update advances seq=2.
  let updateOutcome = tracker.apply([
    .update(.init(
      conversationId: conversationId,
      streamId: "stream-1",
      seq: 2,
      snapshotGeneration: "gen-1",
      projection: runningProjection
    ))
  ])
  #expect(updateOutcome == .updated(runningProjection))
  #expect(tracker.lastSeq == 2)

  // Sequence gap triggers resyncRequired.
  let gapOutcome = tracker.apply([
    .update(.init(
      conversationId: conversationId,
      streamId: "stream-1",
      seq: 4,
      snapshotGeneration: "gen-1",
      projection: runningProjection
    ))
  ])
  #expect(gapOutcome == .resyncRequired)
  #expect(tracker.projection == nil)

  // Generation mismatch triggers resyncRequired.
  var tracker2 = ActivityStreamTracker(conversationId: conversationId, streamId: "stream-2")
  _ = tracker2.apply([
    .snapshot(.init(
      conversationId: conversationId,
      streamId: "stream-2",
      snapshotGeneration: "gen-a",
      projection: idleProjection
    ))
  ])
  let mismatch = tracker2.apply([
    .update(.init(
      conversationId: conversationId,
      streamId: "stream-2",
      seq: 2,
      snapshotGeneration: "gen-b",
      projection: runningProjection
    ))
  ])
  #expect(mismatch == .resyncRequired)
}

@Test func transcriptStateMergesProvisionalAndClearsOnSnapshotCalibration() {
  let conversationId = UUID().uuidString.lowercased()
  let req1 = UUID().uuidString.lowercased()
  var state = TranscriptState()
  let workingProgress = Snapshot.Progress(observedAt: "2026-11-12T00:00:00Z", agent: .ready, state: .working)
  let idleProgress = Snapshot.Progress(observedAt: "2026-11-12T00:00:05Z", agent: .ready, state: .idle)

  // Right after admission, before pi.user entry is placed, the owner's message is projected from turns without duplication.
  state.apply(snapshot: Snapshot(
    conversationId: conversationId,
    turns: [Turn(requestId: req1, message: "帮我检查状态", status: .pending)],
    queued: [],
    items: [],
    page: .init(before: nil),
    progress: workingProgress
  ))
  #expect(state.items.count == 1)
  #expect(state.isWorking == true)

  // Activity provisional text projects live reply while running, unless redacted.
  state.apply(activity: ActivityProjection(
    status: .running,
    provisional: .init(text: "正在查看状态…", truncated: false),
    tools: [],
    requests: [.pending(.init(requestId: req1))],
    windowed: false
  ))
  #expect(state.items.count == 2)
  if case .message(let liveReply) = state.items.last {
    #expect(liveReply.live == true)
    #expect(liveReply.role == .wivyn)
    #expect(liveReply.text == "正在查看状态…")
  } else {
    Issue.record("Expected live provisional reply")
  }

  // Redacted provisional text never overwrites unredacted snapshot text.
  state.apply(snapshot: Snapshot(
    conversationId: conversationId,
    turns: [Turn(requestId: req1, message: "帮我检查状态", status: .pending)],
    queued: [],
    items: [
      .message(.init(seq: 0, requestId: req1, live: false, role: .owner, text: "帮我检查状态")),
      .message(.init(seq: 1, requestId: req1, live: true, role: .wivyn, text: "见 /Users/demo/file.swift")),
    ],
    page: .init(before: nil),
    progress: workingProgress
  ))
  state.apply(activity: ActivityProjection(
    status: .running,
    provisional: .init(text: "见 [redacted]", truncated: false),
    tools: [],
    requests: [.pending(.init(requestId: req1))],
    windowed: false
  ))
  #expect(state.items.count == 2)
  if case .message(let preserved) = state.items.last {
    #expect(preserved.text == "见 /Users/demo/file.swift")
  }

  // Settled snapshot calibrates committed items and clears all provisional state with zero duplicates.
  state.apply(snapshot: Snapshot(
    conversationId: conversationId,
    turns: [Turn(requestId: req1, message: "帮我检查状态", status: .answered)],
    queued: [],
    items: [
      .message(.init(seq: 0, requestId: req1, live: false, role: .owner, text: "帮我检查状态")),
      .message(.init(seq: 1, requestId: req1, live: false, role: .wivyn, text: "见 /Users/demo/file.swift，一切正常。")),
    ],
    page: .init(before: nil),
    progress: idleProgress
  ))
  #expect(state.isWorking == false)
  #expect(state.activity == nil)
  #expect(state.items.count == 2)
}

@Test func submissionStateDeduplicatesPreservesDraftAndPinsUncertainRetry() throws {
  let conversationId = UUID().uuidString.lowercased()
  var submission = ConversationSubmissionState()
  submission.setDraftText("  第一条消息  ")

  let firstOpt = submission.beginSend(conversationId: conversationId)
  let first = try #require(firstOpt)
  #expect(first.submission.message == "第一条消息")
  #expect(submission.isSubmitting == true)
  // Anti-double-submit: rapid second click returns nil while inFlight.
  let duplicateOpt = submission.beginSend(conversationId: conversationId)
  #expect(duplicateOpt == nil)
  // Draft stays intact until durable admission is confirmed.
  #expect(submission.draftText == "  第一条消息  ")

  // Simulate lost ACK: markUncertain preserves draft and pins requestId.
  submission.markUncertain(first, coreLost: false)
  #expect(submission.isSubmitting == false)
  #expect(submission.draftText == "  第一条消息  ")
  #expect(submission.notice?.action == .retrySend)

  // Retrying with unchanged message reuses exact requestId.
  let retriedOpt = submission.beginSend(conversationId: conversationId)
  let retried = try #require(retriedOpt)
  #expect(retried.requestId == first.requestId)
  #expect(retried.submission == first.submission)

  // Suppose owner starts typing a new draft BEFORE late ACK arrives: late ACK must not clobber the new draft!
  submission.setDraftText("已经开始写下一条")
  submission.confirmAdmission(retried)
  #expect(submission.draftText == "已经开始写下一条")

  // Refusal keeps draft and surfaces actionable notice.
  let refusedOpt = submission.beginSend(conversationId: conversationId)
  let refusedAttempt = try #require(refusedOpt)
  submission.refuse(refusedAttempt, code: "agent_not_configured", readiness: .notConfigured)
  #expect(submission.draftText == "已经开始写下一条")
  #expect(submission.notice?.action == .configureModel)

  // Active retry of a failed turn uses a fresh requestId and leaves composer draft untouched.
  let failedId = UUID().uuidString.lowercased()
  let activeRetryOpt = submission.beginRetryFailedTurn(
    conversationId: conversationId,
    failedRequestId: failedId,
    message: "之前失败的问题"
  )
  let activeRetry = try #require(activeRetryOpt)
  #expect(activeRetry.requestId != failedId)
  #expect(activeRetry.clearsDraft == false)
  submission.confirmAdmission(activeRetry)
  #expect(submission.draftText == "已经开始写下一条")
}

// MARK: - Real Core integration tests over stdio

@Test func realCoreTwoConsecutiveTurnsWithStreamingAndToolExecution() async throws {
  let projectDir = FileManager.default.temporaryDirectory.appending(path: "wivyn-proj-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: projectDir, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: projectDir) }
  let noteFile = projectDir.appending(path: "hello.txt")
  try "WIVYN_TOOL_PAYLOAD_42".write(to: noteFile, atomically: true, encoding: .utf8)

  let gateway = try LoopbackGateway(replies: [
    // Turn 1, step 1: model calls `read` tool on hello.txt
    .chunks(
      [LoopbackGateway.sseReasoning("先读一下 hello.txt")]
        + LoopbackGateway.sseToolCall(id: "call_read_1", name: "read", argumentsJSON: #"{"path":"hello.txt"}"#),
      delayMs: 15
    ),
    // Turn 1, step 2: model answers after seeing tool output
    LoopbackGateway.streamedAnswer("文件里写着：", "WIVYN_TOOL_PAYLOAD_42。", delayMs: 20),
    // Turn 2: consecutive second turn
    LoopbackGateway.streamedAnswer("第二轮回复", "也顺利完成。", delayMs: 15),
  ])
  defer { gateway.close() }

  let (core, root) = try startLiveCore(gateway: gateway)
  defer { try? FileManager.default.removeItem(at: root) }

  #expect(try await core.call(Modules.Models.Readiness.self) == .ready)
  let conv = try await core.call(
    Modules.Conversations.Create.self,
    .init(conversationId: UUID().uuidString.lowercased(), cwd: projectDir.path)
  )
  let attached = try await core.call(Modules.Activity.Attach.self, .init(conversationId: conv.conversationId))
  var tracker = ActivityStreamTracker(conversationId: conv.conversationId, streamId: attached.streamId)
  var transcript = TranscriptState()

  // Turn 1
  let req1 = UUID().uuidString.lowercased()
  let admission1 = try await core.call(
    Modules.Conversations.Submit.self,
    Submission(requestId: req1, conversationId: conv.conversationId, message: "读一下 hello.txt")
  )
  #expect(admission1.requestId == req1)

  var sawActivityUpdate = false
  try await waitUntil {
    let events = try await core.call(Modules.Activity.Poll.self, .init(streamId: attached.streamId))
    if case .updated(let proj) = tracker.apply(events) {
      sawActivityUpdate = true
      transcript.apply(activity: proj)
    }
    let snap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: conv.conversationId))
    transcript.apply(snapshot: snap)
    return snap.turns.first(where: { $0.requestId == req1 })?.status == .answered
  }
  #expect(sawActivityUpdate == true)

  let snapAfter1 = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: conv.conversationId))
  let readTool = snapAfter1.items.compactMap { item -> TranscriptItem.Tool? in
    if case .tool(let tool) = item { return tool }
    return nil
  }.first
  #expect(readTool?.name == "read")
  #expect(readTool?.status == .done)
  #expect(readTool?.output.contains("WIVYN_TOOL_PAYLOAD_42") == true)

  // Turn 2
  let req2 = UUID().uuidString.lowercased()
  _ = try await core.call(
    Modules.Conversations.Submit.self,
    Submission(requestId: req2, conversationId: conv.conversationId, message: "继续说第二句")
  )
  try await waitUntil {
    let snap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: conv.conversationId))
    transcript.apply(snapshot: snap)
    return snap.turns.first(where: { $0.requestId == req2 })?.status == .answered
  }

  #expect(transcript.isWorking == false)
  #expect(transcript.turns.map(\.status) == [.answered, .answered])
  let wivynTexts = transcript.items.compactMap { item -> String? in
    if case .message(let msg) = item, msg.role == .wivyn { return msg.text }
    return nil
  }
  #expect(wivynTexts == ["文件里写着：WIVYN_TOOL_PAYLOAD_42。", "第二轮回复也顺利完成。"])

  _ = try await core.call(Modules.Activity.Detach.self, .init(streamId: attached.streamId))
  await #expect(throws: CoreError("unknown_stream")) {
    _ = try await core.call(Modules.Activity.Poll.self, .init(streamId: attached.streamId))
  }
  #expect(await core.close() == 0)
}

@Test func realCoreCancelLongStreamThenSendNextTurn() async throws {
  let gateway = try LoopbackGateway(replies: [
    .hangAfter(partialText: "这段长回复只写到一半…"),
    LoopbackGateway.streamedAnswer("停止之后的新一轮正常回复。"),
  ])
  defer { gateway.close() }

  let (core, root) = try startLiveCore(gateway: gateway)
  defer { try? FileManager.default.removeItem(at: root) }

  let convId = try await core.call(Modules.Conversations.List.self).conversations[0].conversationId
  let req1 = UUID().uuidString.lowercased()
  _ = try await core.call(
    Modules.Conversations.Submit.self,
    Submission(requestId: req1, conversationId: convId, message: "写一段很长的话")
  )

  // Wait until partial live text arrives in snapshot.
  try await waitUntil {
    let snap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return snap.items.contains { item in
      if case .message(let msg) = item, msg.role == .wivyn, msg.live { return msg.text.contains("只写到一半") }
      return false
    }
  }

  let cancelResult = try await core.call(
    Modules.Conversations.Cancel.self,
    .init(conversationId: convId, requestId: req1)
  )
  #expect(cancelResult.outcome == .cancelled(.init()))

  var transcript = TranscriptState()
  try await waitUntil {
    let snap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    transcript.apply(snapshot: snap)
    return snap.turns.first(where: { $0.requestId == req1 })?.status == .cancelled
  }
  #expect(transcript.isWorking == false)
  let hasPartial = transcript.items.contains { item in
    if case .partial(let partial) = item { return partial.text.contains("只写到一半") }
    return false
  }
  #expect(hasPartial == true)

  // Can continue sending after cancelling!
  let req2 = UUID().uuidString.lowercased()
  _ = try await core.call(
    Modules.Conversations.Submit.self,
    Submission(requestId: req2, conversationId: convId, message: "再来一轮")
  )
  try await waitUntil {
    let snap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    transcript.apply(snapshot: snap)
    return snap.turns.first(where: { $0.requestId == req2 })?.status == .answered
  }
  #expect(transcript.turns.map(\.status) == [.cancelled, .answered])
  #expect(await core.close() == 0)
}

@Test func realCoreLostAckIdempotentRetryAndActiveProviderFailureRetry() async throws {
  let gateway = try LoopbackGateway(replies: [
    // 1. Idempotent submission runs once
    LoopbackGateway.streamedAnswer("幂等提交只跑一次。"),
    // 2. Provider fails with HTTP 500 (Pi Durable does not retry or fails the turn)
    .httpError(status: 401, body: #"{"error":{"message":"invalid api key"}}"#),
    // 3. Active retry with new requestId succeeds
    LoopbackGateway.streamedAnswer("主动重试成功了。"),
  ])
  defer { gateway.close() }

  let (core, root) = try startLiveCore(gateway: gateway)
  defer { try? FileManager.default.removeItem(at: root) }

  let convId = try await core.call(Modules.Conversations.List.self).conversations[0].conversationId

  // Simulate lost ACK: submit exact same requestId + message twice!
  var subState = ConversationSubmissionState()
  subState.setDraftText("测试回执丢失幂等")
  let firstOpt = subState.beginSend(conversationId: convId)
  let firstAttempt = try #require(firstOpt)
  _ = try await core.call(Modules.Conversations.Submit.self, firstAttempt.submission)
  // Pretend ACK was lost before client received it:
  subState.markUncertain(firstAttempt, coreLost: false)
  let retryOpt = subState.beginSend(conversationId: convId)
  let retryAttempt = try #require(retryOpt)
  #expect(retryAttempt.requestId == firstAttempt.requestId)
  _ = try await core.call(Modules.Conversations.Submit.self, retryAttempt.submission)
  subState.confirmAdmission(retryAttempt)

  try await waitUntil {
    let snap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return snap.turns.first(where: { $0.requestId == firstAttempt.requestId })?.status == .answered
  }
  let snapIdempotent = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
  #expect(snapIdempotent.turns.count == 1)
  #expect(gateway.recordedChatRequests().count == 1)

  // Conflicting message with same requestId is rejected with request_id_conflict.
  await #expect(throws: CoreError("request_id_conflict")) {
    _ = try await core.call(
      Modules.Conversations.Submit.self,
      Submission(requestId: firstAttempt.requestId, conversationId: convId, message: "被篡改的不同内容")
    )
  }

  // Provider failure turn -> visible error item -> active retry creates a NEW turn while preserving failed turn.
  subState.setDraftText("这轮会遇到上游故障")
  let failingOpt = subState.beginSend(conversationId: convId)
  let failingAttempt = try #require(failingOpt)
  _ = try await core.call(Modules.Conversations.Submit.self, failingAttempt.submission)
  subState.confirmAdmission(failingAttempt)

  try await waitUntil {
    let snap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return snap.turns.first(where: { $0.requestId == failingAttempt.requestId })?.status == .failed
  }
  let failedSnap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
  let hasErrorItem = failedSnap.items.contains { item in
    if case .error(let err) = item { return err.requestId == failingAttempt.requestId }
    return false
  }
  #expect(hasErrorItem == true)

  // Active retry uses a new requestId and preserves the failed turn!
  let activeRetryOpt = subState.beginRetryFailedTurn(
    conversationId: convId,
    failedRequestId: failingAttempt.requestId,
    message: "这轮会遇到上游故障"
  )
  let activeRetry = try #require(activeRetryOpt)
  #expect(activeRetry.requestId != failingAttempt.requestId)
  _ = try await core.call(Modules.Conversations.Submit.self, activeRetry.submission)
  subState.confirmAdmission(activeRetry)

  var finalTranscript = TranscriptState()
  try await waitUntil {
    let snap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    finalTranscript.apply(snapshot: snap)
    return snap.turns.first(where: { $0.requestId == activeRetry.requestId })?.status == .answered
  }

  #expect(finalTranscript.isWorking == false)
  #expect(finalTranscript.turns.map(\.status) == [.answered, .failed, .answered])
  #expect(finalTranscript.turns[1].requestId == failingAttempt.requestId)
  #expect(finalTranscript.turns[2].requestId == activeRetry.requestId)
  #expect(await core.close() == 0)
}

@Test func transcriptBlockKeepsLiveWorkAcrossPreTokenInterToolAndAskPhases() {
  let req = "req-live-1"
  let owner = TranscriptItem.message(.init(seq: 0, requestId: req, live: false, role: .owner, text: "帮我检查一下"))
  let pendingTurn = Turn(requestId: req, message: "帮我检查一下", status: .pending)
  let answeredTurn = Turn(requestId: req, message: "帮我检查一下", status: .answered)

  // 1. Pre-first-token / non-streamed reasoning: live thinking trace appears immediately with stable id "t1".
  let preTokenBlocks = TranscriptBlock.group([owner], turns: [pendingTurn])
  #expect(preTokenBlocks.map(\.id) == ["m0", "t1"])
  if case .trace(let id, let steps, let turnThinking) = preTokenBlocks.last {
    #expect(id == "t1")
    #expect(steps.isEmpty)
    #expect(turnThinking == true)
  } else {
    Issue.record("Expected live thinking trace immediately after owner message")
  }

  // 2. First tool arrives at seq 1 -> trace keeps exact same "t1" identity (preserving AgentWorkClock).
  let runningRead = TranscriptItem.tool(.init(
    seq: 1,
    requestId: req,
    live: true,
    callId: "call-1",
    name: "read",
    arguments: .object(["path": .string("Session.swift")]),
    status: .running,
    output: "",
    truncated: false,
    contentType: .file
  ))
  let duringToolBlocks = TranscriptBlock.group([owner, runningRead], turns: [pendingTurn])
  #expect(duringToolBlocks.map(\.id) == ["m0", "t1"])

  // 3. Tool settles (`status: .done, live: false`) while turn is still `.pending` waiting on next LLM step -> stays live!
  let doneRead = TranscriptItem.tool(.init(
    seq: 1,
    requestId: req,
    live: false,
    callId: "call-1",
    name: "read",
    arguments: .object(["path": .string("Session.swift")]),
    status: .done,
    output: "1: import Foundation",
    truncated: false,
    contentType: .file
  ))
  let interToolBlocks = TranscriptBlock.group([owner, doneRead], turns: [pendingTurn])
  #expect(interToolBlocks.map(\.id) == ["m0", "t1"])
  if case .trace(let id, let steps, let turnThinking) = interToolBlocks.last {
    #expect(id == "t1")
    #expect(steps.count == 1)
    #expect(turnThinking == true)
  } else {
    Issue.record("Expected inter-tool trace to stay live with turnThinking == true")
  }

  // 4. `ask_owner` pauses the turn -> preceding trace settles (`turnThinking == false`) and no fake trace follows AskCard.
  let waitingAsk = TranscriptItem.tool(.init(
    seq: 2,
    requestId: req,
    live: true,
    callId: "ask-1",
    name: "ask_owner",
    arguments: .object(["question": .string("要先跑测试吗？")]),
    status: .running,
    output: "",
    truncated: false,
    contentType: .text
  ))
  let pausedBlocks = TranscriptBlock.group([owner, doneRead, waitingAsk], turns: [pendingTurn])
  #expect(pausedBlocks.map(\.id) == ["m0", "t1", "cask-1"])
  if case .trace(_, _, let turnThinking) = pausedBlocks[1] {
    #expect(turnThinking == false)
  } else {
    Issue.record("Expected trace before waiting ask_owner to settle")
  }

  // 5. Once owner confirms answer while turn remains `.pending`, live thinking trace resumes at "t3" below AskCard.
  let resumedBlocks = TranscriptBlock.group(
    [owner, doneRead, waitingAsk],
    turns: [pendingTurn],
    confirmedAnswers: ["ask-1": "好的"]
  )
  #expect(resumedBlocks.map(\.id) == ["m0", "t1", "cask-1", "t3"])
  if case .trace(let id, let steps, let turnThinking) = resumedBlocks.last {
    #expect(id == "t3")
    #expect(steps.isEmpty)
    #expect(turnThinking == true)
  } else {
    Issue.record("Expected resumed thinking trace after answering ask_owner")
  }

  // 6. Visible reply begins streaming -> trace settles (`turnThinking == false`) while Prose streams.
  let streamingReply = TranscriptItem.message(.init(seq: 3, requestId: req, live: true, role: .wivyn, text: "已修复"))
  let replyingBlocks = TranscriptBlock.group(
    [owner, doneRead, waitingAsk, streamingReply],
    turns: [pendingTurn],
    confirmedAnswers: ["ask-1": "好的"]
  )
  #expect(replyingBlocks.map(\.id) == ["m0", "t1", "cask-1", "m3"])
  if case .trace(_, _, let turnThinking) = replyingBlocks[1] {
    #expect(turnThinking == false)
  }

  // 7. Turn without tools settles cleanly with no trace block once reply arrives.
  let directReply = TranscriptItem.message(.init(seq: 1, requestId: req, live: false, role: .wivyn, text: "你好！"))
  let directSettledBlocks = TranscriptBlock.group([owner, directReply], turns: [answeredTurn])
  #expect(directSettledBlocks.map(\.id) == ["m0", "m1"])
}

@Test func transcriptStateOptimisticOwnerMessageShowsImmediatelyAndDeduplicatesOnSnapshot() {
  var state = TranscriptState()
  let idleProgress = Snapshot.Progress(observedAt: "2026-11-12T00:00:00Z", agent: .ready, state: .idle)
  let workingProgress = Snapshot.Progress(observedAt: "2026-11-12T00:00:01Z", agent: .ready, state: .working)
  let priorItem = TranscriptItem.message(.init(seq: 0, requestId: "req-0", live: false, role: .owner, text: "上一句"))
  let priorTurn = Turn(requestId: "req-0", message: "上一句", status: .answered)
  state.apply(snapshot: Snapshot(
    conversationId: "conv-1",
    turns: [priorTurn],
    queued: [],
    items: [priorItem],
    page: .init(before: nil),
    progress: idleProgress
  ))

  state.setOptimisticOwnerMessage(OptimisticOwnerMessage(
    requestId: "req-1",
    text: "刚发的这句",
    images: 1,
    files: ["notes.md"]
  ))
  #expect(state.items.count == 2)
  if case .message(let optMsg) = state.items.last {
    #expect(optMsg.requestId == "req-1")
    #expect(optMsg.role == .owner)
    #expect(optMsg.text == "刚发的这句")
    #expect(optMsg.images == 1)
    #expect(optMsg.files == ["notes.md"])
    #expect(optMsg.seq == 1)
  } else {
    Issue.record("Expected optimistic owner message at tail")
  }

  // Applying a snapshot that does not yet contain req-1 preserves the optimistic message.
  state.apply(snapshot: Snapshot(
    conversationId: "conv-1",
    turns: [priorTurn],
    queued: [],
    items: [priorItem],
    page: .init(before: nil),
    progress: idleProgress
  ))
  #expect(state.optimisticOwnerMessage?.requestId == "req-1")
  #expect(state.items.count == 2)

  // Once snapshot includes req-1 (via turns or items), optimisticOwnerMessage clears without duplicating.
  let admittedTurn = Turn(requestId: "req-1", message: "刚发的这句", images: 1, files: ["notes.md"], status: .pending)
  let admittedItem = TranscriptItem.message(.init(
    seq: 1,
    requestId: "req-1",
    live: false,
    role: .owner,
    text: "刚发的这句",
    images: 1,
    files: ["notes.md"]
  ))
  state.apply(snapshot: Snapshot(
    conversationId: "conv-1",
    turns: [priorTurn, admittedTurn],
    queued: [],
    items: [priorItem, admittedItem],
    page: .init(before: nil),
    progress: workingProgress
  ))
  #expect(state.optimisticOwnerMessage == nil)
  #expect(state.items.count == 2)
  #expect(state.items.map(\.requestId) == ["req-0", "req-1"])
}

@Test func placedSteerAndQueuedReportDoNotDuplicateOrOmitAcrossIntermediateSettledAndPaginatedSnapshots() {
  var state = ConversationLiveState()
  let workingProgress = Snapshot.Progress(observedAt: "2026-11-12T00:00:01Z", agent: .ready, state: .working)
  let idleProgress = Snapshot.Progress(observedAt: "2026-11-12T00:00:02Z", agent: .ready, state: .idle)
  let reportSource = MessageSource(taskId: "bg-task-1", status: .finished)

  // Admissions: A, report B (unplaced/queued), steer C (placed/running). Placement order is A, C.
  state.apply(snapshot: Snapshot(
    conversationId: "conv-1",
    turns: [
      Turn(requestId: "req-a", message: "Start", status: .answered, placed: true),
      Turn(requestId: "req-b", message: "Report B", status: .pending, placed: false, source: reportSource),
      Turn(requestId: "req-c", message: "Steer C", status: .pending, placed: true),
    ],
    queued: [],
    items: [
      .message(.init(seq: 0, requestId: "req-a", live: false, role: .owner, text: "Start")),
      .message(.init(seq: 1, requestId: "req-a", live: false, role: .wivyn, text: "Working")),
      .message(.init(seq: 2, requestId: "req-c", live: false, role: .owner, text: "Steer C")),
    ],
    page: .init(before: nil),
    progress: workingProgress
  ))
  // Queued report B must be included without duplicating placed steer C.
  #expect(state.items.map(\.requestId) == ["req-a", "req-a", "req-c", "req-b"])

  // Once report B settles after steer C, placement is A, C, B. Steer C must NOT be duplicated.
  state.apply(snapshot: Snapshot(
    conversationId: "conv-1",
    turns: [
      Turn(requestId: "req-a", message: "Start", status: .answered, placed: true),
      Turn(requestId: "req-b", message: "Report B", status: .answered, placed: true, source: reportSource),
      Turn(requestId: "req-c", message: "Steer C", status: .answered, placed: true),
    ],
    queued: [],
    items: [
      .message(.init(seq: 0, requestId: "req-a", live: false, role: .owner, text: "Start")),
      .message(.init(seq: 1, requestId: "req-a", live: false, role: .wivyn, text: "Working")),
      .message(.init(seq: 2, requestId: "req-c", live: false, role: .owner, text: "Steer C")),
      .message(.init(seq: 3, requestId: "req-c", live: false, role: .wivyn, text: "Steer reply")),
      .message(.init(seq: 4, requestId: "req-b", live: false, role: .owner, text: "Report B", source: reportSource)),
      .message(.init(seq: 5, requestId: "req-b", live: false, role: .wivyn, text: "Report reply")),
    ],
    page: .init(before: nil),
    progress: idleProgress
  ))
  #expect(state.items.map(\.requestId) == ["req-a", "req-a", "req-c", "req-c", "req-b", "req-b"])

  // Paginated snapshot: older cancelled unplaced turn stays hidden while active queued report is shown.
  var paginated = ConversationLiveState()
  paginated.apply(snapshot: Snapshot(
    conversationId: "conv-1",
    turns: [
      Turn(requestId: "req-old-cancelled", message: "Old cancelled", status: .cancelled, placed: false),
      Turn(requestId: "req-a", message: "Start", status: .answered, placed: true),
      Turn(requestId: "req-b", message: "Report B", status: .pending, placed: false, source: reportSource),
      Turn(requestId: "req-c", message: "Steer C", status: .pending, placed: true),
    ],
    queued: [],
    items: [
      .message(.init(seq: 20, requestId: "req-a", live: false, role: .owner, text: "Start")),
      .message(.init(seq: 21, requestId: "req-c", live: false, role: .owner, text: "Steer C")),
    ],
    page: .init(before: 20),
    progress: workingProgress
  ))
  #expect(paginated.items.map(\.requestId) == ["req-a", "req-c", "req-b"])
}

@Test func ambiguousProvisionalTextIsSuppressedWhenActiveRequestIdIsMissingWithMultiplePendingTurns() {
  var state = ConversationLiveState()
  let workingProgress = Snapshot.Progress(observedAt: "2026-11-12T00:00:01Z", agent: .ready, state: .working)

  state.apply(snapshot: Snapshot(
    conversationId: "conv-1",
    turns: [
      Turn(requestId: "req-1", message: "Long running", status: .pending, placed: true),
      Turn(requestId: "req-2", message: "Queued follow-up", status: .pending, placed: false),
    ],
    queued: [],
    items: [
      .message(.init(seq: 0, requestId: "req-1", live: false, role: .owner, text: "Long running")),
    ],
    page: .init(before: nil),
    progress: workingProgress
  ))
  state.apply(activity: ActivityProjection(
    status: .running,
    provisional: .init(text: "Partial reply for req-1", truncated: false),
    tools: [],
    requests: [.pending(.init(requestId: "req-2"))],
    windowed: true
  ))
  // Without activeRequestId and with >1 pending turns, provisional text must not attach to req-2.
  #expect(state.items.contains(where: { item in
    if case .message(let m) = item { return m.live && m.role == .wivyn }
    return false
  }) == false)

  // Once activeRequestId is provided, provisional text attaches cleanly to req-1.
  state.apply(activity: ActivityProjection(
    status: .running,
    provisional: .init(text: "Partial reply for req-1", truncated: false),
    activeRequestId: "req-1",
    tools: [],
    requests: [.pending(.init(requestId: "req-2"))],
    windowed: true
  ))
  let liveReply = state.items.first(where: { item in
    if case .message(let m) = item { return m.live && m.role == .wivyn }
    return false
  })
  #expect(liveReply?.requestId == "req-1")
}
