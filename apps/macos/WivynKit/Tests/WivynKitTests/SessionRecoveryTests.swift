import Darwin
import Foundation
import Testing
import WivynKit

private let recoveryRepoRoot = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../..").standardized

private func makeCoreCommand(root: URL, gateway: LoopbackGateway? = nil) -> Core.Command {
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
  let entry = recoveryRepoRoot.appending(path: "apps/core/dist/main.js").path
  return Core.Command(
    executable: URL(filePath: "/usr/bin/env"),
    arguments: ["node", entry],
    environment: environment,
    directory: root.deletingLastPathComponent()
  )
}

nonisolated(nonsending)
private func waitForCondition(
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

// MARK: - Generation fencing & draft isolation unit tests

@Test func sessionGenerationFenceDropsStaleSelectionAndConnectionReplies() {
  var fence = SessionGenerationFence()
  let conn1 = fence.advanceConnection()
  let tokenA1 = fence.select("conv-a")

  // Switch rapidly from A -> B before A's delayed snapshot/composer/activity reply returns.
  let tokenB1 = fence.select("conv-b")
  #expect(fence.accepts(tokenA1) == false)
  #expect(fence.accepts(tokenB1) == true)
  #expect(fence.acceptsConnection(conn1) == true)

  // Switch back to A: even though conversationId is "conv-a" again, the earlier tokenA1 must still be rejected!
  let tokenA2 = fence.select("conv-a")
  #expect(fence.accepts(tokenA1) == false)
  #expect(fence.accepts(tokenB1) == false)
  #expect(fence.accepts(tokenA2) == true)

  // Restart advances connection generation: all tokens from conn1 are rejected.
  let conn2 = fence.advanceConnection()
  #expect(fence.acceptsConnection(conn1) == false)
  #expect(fence.acceptsConnection(conn2) == true)
  #expect(fence.accepts(tokenA2) == false)
}

@Test func submissionStateIsolatesAttachmentsAndHandlesReconnectWithoutAutoReplay() throws {
  let convA = "conv-a"
  var stateA = ConversationSubmissionState()
  var stateB = ConversationSubmissionState()

  let att1 = UUID()
  let att2 = UUID()
  let attAddedLater = UUID()

  stateA.setDraftText("A 的草稿")
  stateB.setDraftText("B 的独立草稿")

  let attemptAOpt = stateA.beginSend(conversationId: convA, attachmentIds: [att1, att2])
  let attemptA = try #require(attemptAOpt)
  #expect(stateB.draftText == "B 的独立草稿")

  // Core disconnects while A's submission is in flight -> uncertain, never auto-replayed.
  stateA.markUncertain(attemptA, coreLost: true)
  #expect(stateA.notice?.action == .restartCore)
  #expect(stateA.draftText == "A 的草稿")

  // Core restarts and snapshot arrives WITHOUT attemptA in turns -> draft stays intact, notice updates to retrySend,
  // and retrying reuses the exact original requestId.
  let clearedWhenMissing = stateA.reconcile(turns: [], coreConnected: true)
  #expect(clearedWhenMissing.isEmpty)
  #expect(stateA.draftText == "A 的草稿")
  #expect(stateA.notice?.action == .retrySend)

  let retryAttemptOpt = stateA.beginSend(conversationId: convA, attachmentIds: [att1, att2])
  let retryAttempt = try #require(retryAttemptOpt)
  #expect(retryAttempt.requestId == attemptA.requestId)

  // Suppose owner adds another attachment and edits draft while retry is in flight: confirming admission only clears
  // the attachments from retryAttempt and preserves the newly edited draft!
  stateA.setDraftText("A 发送后新敲的字")
  let clearedOnConfirm = stateA.confirmAdmission(retryAttempt)
  #expect(clearedOnConfirm == Set([att1, att2]))
  #expect(!clearedOnConfirm.contains(attAddedLater))
  #expect(stateA.draftText == "A 发送后新敲的字")
  #expect(stateB.draftText == "B 的独立草稿")
}

@Test func transcriptStatePaginatesOlderPagesAndMergesConcurrentAndSubsequentTailUpdates() {
  let convId = "conv-paged"
  var state = TranscriptState()
  let idle = Snapshot.Progress(observedAt: "2026-11-12T00:00:00Z", agent: .ready, state: .idle)
  let working = Snapshot.Progress(observedAt: "2026-11-12T00:00:01Z", agent: .ready, state: .working)

  func makeTurns(_ count: Int, lastPending: Bool = false) -> [Turn] {
    (0..<count).map { idx in
      Turn(
        requestId: "req-\(idx)",
        message: "问-\(idx)",
        status: (lastPending && idx == count - 1) ? .pending : .answered
      )
    }
  }

  func makeItems(_ range: Range<Int>, liveLast: Bool = false) -> [TranscriptItem] {
    range.map { seq in
      let turnIdx = seq / 2
      let isOwner = seq % 2 == 0
      return .message(.init(
        seq: seq,
        requestId: "req-\(turnIdx)",
        live: liveLast && seq == range.upperBound - 1,
        role: isOwner ? .owner : .wivyn,
        text: isOwner ? "问-\(turnIdx)" : "答-\(turnIdx)"
      ))
    }
  }

  // Initial tail snapshot: 60 turns (120 items, seq 0..<120); tail page holds 20..<120 with before = 20.
  state.apply(snapshot: Snapshot(
    conversationId: convId,
    turns: makeTurns(60),
    queued: [],
    items: makeItems(20..<120),
    page: .init(before: 20),
    progress: idle
  ))
  #expect(state.hasMoreHistory == true)
  #expect(state.before == 20)
  #expect(state.items.map(\.seq) == Array(20..<120))

  // Begin loading older history (cursor = 20); duplicate call while loading returns nil.
  let cursor = state.beginLoadingOlder()
  #expect(cursor == 20)
  let duplicateCursor = state.beginLoadingOlder()
  #expect(duplicateCursor == nil)

  // While older page (0..<20) is in flight, turn 60 starts at the tail -> unpaginated tail snapshot shifts to 22..<122!
  state.apply(snapshot: Snapshot(
    conversationId: convId,
    turns: makeTurns(61, lastPending: true),
    queued: [],
    items: makeItems(22..<122, liveLast: true),
    page: .init(before: 22),
    progress: working
  ))
  // Previously loaded committed items 20, 21 must be preserved and cursor stays 20!
  #expect(state.before == 20)
  #expect(state.items.map(\.seq) == Array(20..<122))

  // Older page (0..<20, before: nil) arrives and merges cleanly without rolling back turn 60!
  let appliedOlder = state.applyOlderPage(
    Snapshot(
      conversationId: convId,
      turns: makeTurns(60),
      queued: [],
      items: makeItems(0..<20),
      page: .init(before: nil),
      progress: idle
    ),
    requestedBefore: 20
  )
  #expect(appliedOlder == true)
  #expect(state.hasMoreHistory == false)
  #expect(state.turns.count == 61)
  #expect(state.items.map(\.seq) == Array(0..<122))

  // Turn 60 settles and turn 61 answers (seq 0..<124); tail snapshot only carries 24..<124, yet full 0..<124 stays intact!
  state.apply(snapshot: Snapshot(
    conversationId: convId,
    turns: makeTurns(62),
    queued: [],
    items: makeItems(24..<124),
    page: .init(before: 24),
    progress: idle
  ))
  #expect(state.hasMoreHistory == false)
  #expect(state.items.map(\.seq) == Array(0..<124))
}

// MARK: - Real Core lifecycle, crash recovery, and pagination integration tests

@MainActor
@Test func realCoreSupervisorSerializesRapidRestartsAndSurfacesLockFailure() async throws {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-sup-\(UUID().uuidString)")
  defer { try? FileManager.default.removeItem(at: root) }

  let supervisor = CoreSupervisor(command: { makeCoreCommand(root: root) })
  var fence = SessionGenerationFence()

  // Initial open.
  let gen1 = fence.advanceConnection()
  let core1Opt = try await supervisor.openNext(generation: gen1, isCurrent: { fence.acceptsConnection($0) })
  let core1 = try #require(core1Opt)
  let createdId = UUID().uuidString.lowercased()
  _ = try await core1.call(Modules.Conversations.Create.self, .init(conversationId: createdId))

  // Trigger 5 rapid overlapping restarts: only the final generation should spawn a Core, after core1 releases engine.lock.
  var tasks: [Task<Core?, Error>] = []
  var latestGen = gen1
  for _ in 0..<5 {
    latestGen = fence.advanceConnection()
    let capturedGen = latestGen
    _ = supervisor.detachCurrent()
    tasks.append(Task { @MainActor in
      try await supervisor.openNext(generation: capturedGen, isCurrent: { fence.acceptsConnection($0) })
    })
  }

  var spawnedCores: [Core] = []
  for task in tasks {
    if let opened = try await task.value {
      spawnedCores.append(opened)
    }
  }
  #expect(spawnedCores.count == 1)
  let survivingCore = try #require(spawnedCores.first)
  let listAfterStorm = try await survivingCore.call(Modules.Conversations.List.self)
  #expect(listAfterStorm.conversations.contains { $0.conversationId == createdId })

  await supervisor.close()
  #expect(!FileManager.default.fileExists(atPath: root.appending(path: "data/engine.lock").path))

  // Simulate a stale engine.lock (as after SIGKILL): startup fails closed with runtime_unavailable and recentLog explains why.
  let lockDir = root.appending(path: "data/engine.lock")
  try FileManager.default.createDirectory(at: lockDir, withIntermediateDirectories: true)
  try "999999\n".write(to: lockDir.appending(path: "owner"), atomically: true, encoding: .utf8)

  let lockedGen = fence.advanceConnection()
  let lockedCoreOpt = try await supervisor.openNext(generation: lockedGen, isCurrent: { fence.acceptsConnection($0) })
  let lockedCore = try #require(lockedCoreOpt)
  await #expect(throws: CoreError("runtime_unavailable")) {
    _ = try await lockedCore.call(Modules.Models.Readiness.self)
  }
  #expect(lockedCore.recentLog.contains("locked"))
  await supervisor.close(lockedCore)

  // Clearing the stale lock allows the next restart to recover cleanly with all persisted conversations intact.
  try FileManager.default.removeItem(at: lockDir)
  let recoveredGen = fence.advanceConnection()
  let recoveredCoreOpt = try await supervisor.openNext(generation: recoveredGen, isCurrent: { fence.acceptsConnection($0) })
  let recoveredCore = try #require(recoveredCoreOpt)
  let recoveredList = try await recoveredCore.call(Modules.Conversations.List.self)
  #expect(recoveredList.conversations.contains { $0.conversationId == createdId })
  await supervisor.close(recoveredCore)
}

@MainActor
@Test func realCoreRecoversAcrossMidRunTerminationAndContinuesChatting() async throws {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-crash-\(UUID().uuidString)")
  defer { try? FileManager.default.removeItem(at: root) }

  let gateway = try LoopbackGateway(replies: [
    // Conversation A turn 1 settles cleanly
    LoopbackGateway.streamedAnswer("A 的持久化回复。"),
    // Conversation B turn 1 hangs mid-stream while Core is killed via SIGTERM
    .hangAfter(partialText: "B 半途被打断…"),
    // After Core restarts, Pi Durable resumes B's pending turn from checkpoint
    LoopbackGateway.streamedAnswer("B 重启后恢复完成。"),
    // Conversation B turn 2 continues chatting normally
    LoopbackGateway.streamedAnswer("B 重启后的新一轮对话。"),
  ])
  defer { gateway.close() }

  let supervisor = CoreSupervisor(command: { makeCoreCommand(root: root, gateway: gateway) })
  var fence = SessionGenerationFence()

  let gen1 = fence.advanceConnection()
  let core1Opt = try await supervisor.openNext(generation: gen1, isCurrent: { fence.acceptsConnection($0) })
  let core1 = try #require(core1Opt)

  let convA = try await core1.call(Modules.Conversations.Create.self, .init(conversationId: UUID().uuidString.lowercased())).conversationId
  let convB = try await core1.call(Modules.Conversations.Create.self, .init(conversationId: UUID().uuidString.lowercased())).conversationId
  _ = try await core1.call(Modules.Conversations.Select.self, .init(conversationId: convB))

  // Settle turn in A.
  let reqA = UUID().uuidString.lowercased()
  _ = try await core1.call(Modules.Conversations.Submit.self, Submission(requestId: reqA, conversationId: convA, message: "你好 A"))
  try await waitForCondition {
    let snap = try await core1.call(Modules.Conversations.Snapshot.self, .init(conversationId: convA))
    return snap.turns.first(where: { $0.requestId == reqA })?.status == .answered
  }

  // Start streaming turn in B and wait until partial output is live.
  let reqB1 = UUID().uuidString.lowercased()
  _ = try await core1.call(Modules.Conversations.Submit.self, Submission(requestId: reqB1, conversationId: convB, message: "写一段话 B"))
  try await waitForCondition {
    let snap = try await core1.call(Modules.Conversations.Snapshot.self, .init(conversationId: convB))
    return snap.items.contains { item in
      if case .message(let msg) = item, msg.role == .wivyn, msg.live { return msg.text.contains("半途被打断") }
      return false
    }
  }

  // Kill running Core with SIGTERM (matching Activity Monitor / process kill) and wait for exit.
  _ = Darwin.kill(core1.processIdentifier, SIGTERM)
  await supervisor.close(core1)
  #expect(!FileManager.default.fileExists(atPath: root.appending(path: "data/engine.lock").path))

  // Reopen Core over the same root: selected conversation, A's history, and B's interrupted turn all recover!
  let gen2 = fence.advanceConnection()
  let core2Opt = try await supervisor.openNext(generation: gen2, isCurrent: { fence.acceptsConnection($0) })
  let core2 = try #require(core2Opt)

  let list2 = try await core2.call(Modules.Conversations.List.self)
  #expect(list2.selectedConversationId == convB)

  let snapA2 = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: convA))
  #expect(snapA2.turns.map(\.status) == [.answered])

  // Wait for B's interrupted turn to finish recovering on core2.
  try await waitForCondition {
    let snapB = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: convB))
    return snapB.turns.first(where: { $0.requestId == reqB1 })?.status == .answered
  }

  // Send a brand-new turn in B to verify normal chatting resumes after recovery.
  let reqB2 = UUID().uuidString.lowercased()
  _ = try await core2.call(Modules.Conversations.Submit.self, Submission(requestId: reqB2, conversationId: convB, message: "恢复后再聊一句"))
  try await waitForCondition {
    let snapB = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: convB))
    return snapB.turns.first(where: { $0.requestId == reqB2 })?.status == .answered
  }

  let finalSnapB = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: convB))
  #expect(finalSnapB.turns.map(\.status) == [.answered, .answered])
  await supervisor.close(core2)
}

@Test func realCorePaginatesBeyondDefaultPageSizeWithoutDuplicatesOrGaps() async throws {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-page-\(UUID().uuidString)")
  defer { try? FileManager.default.removeItem(at: root) }

  let gateway = try LoopbackGateway { _, turnIndex in
    LoopbackGateway.streamedAnswer("答复-\(turnIndex)")
  }
  defer { gateway.close() }

  let core = try Core(makeCoreCommand(root: root, gateway: gateway))
  let convId = try await core.call(Modules.Conversations.List.self).conversations[0].conversationId

  // Default snapshot page limit is 100 items. 55 turns produce 110 items (seq 0..<110).
  for idx in 0..<55 {
    let reqId = UUID().uuidString.lowercased()
    _ = try await core.call(
      Modules.Conversations.Submit.self,
      Submission(requestId: reqId, conversationId: convId, message: "提问-\(idx)")
    )
    try await waitForCondition {
      let snap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
      return snap.turns.first(where: { $0.requestId == reqId })?.status == .answered
    }
  }

  var transcript = TranscriptState()
  let initialSnap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
  transcript.apply(snapshot: initialSnap)
  #expect(initialSnap.items.count == 100)
  #expect(initialSnap.page.before == 10)
  #expect(transcript.hasMoreHistory == true)
  #expect(transcript.items.map(\.seq) == Array(10..<110))

  // Load older page via cursor `before: 10`.
  let cursorOpt = transcript.beginLoadingOlder()
  let cursor = try #require(cursorOpt)
  #expect(cursor == 10)
  let olderSnap = try await core.call(
    Modules.Conversations.Snapshot.self,
    .init(conversationId: convId, page: .init(before: cursor))
  )
  let loaded = transcript.applyOlderPage(olderSnap, requestedBefore: cursor)
  #expect(loaded == true)
  #expect(transcript.hasMoreHistory == false)
  #expect(transcript.items.map(\.seq) == Array(0..<110))

  // Run one more turn (turn 55 -> seq 110, 111) and verify tail calibration preserves seq 0..<12!
  let tailReq = UUID().uuidString.lowercased()
  _ = try await core.call(
    Modules.Conversations.Submit.self,
    Submission(requestId: tailReq, conversationId: convId, message: "提问-55")
  )
  try await waitForCondition {
    let snap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    transcript.apply(snapshot: snap)
    return snap.turns.first(where: { $0.requestId == tailReq })?.status == .answered
  }
  #expect(transcript.hasMoreHistory == false)
  #expect(transcript.items.map(\.seq) == Array(0..<112))

  #expect(await core.close() == 0)
}
