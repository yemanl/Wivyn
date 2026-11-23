import Foundation
import Testing
@testable import WivynKit

/// Deterministic SplitMix64 PRNG so every property-based run is 100% reproducible by seed.
private struct SeededRNG {
  private var state: UInt64

  init(seed: UInt64) {
    self.state = seed
  }

  mutating func nextUInt64() -> UInt64 {
    state &+= 0x9e3779b97f4a7c15
    var z = state
    z = (z ^ (z >> 30)) &* 0xbf58476d1ce4e5b9
    z = (z ^ (z >> 27)) &* 0x94d049bb133111eb
    return z ^ (z >> 31)
  }

  mutating func nextInt(in range: ClosedRange<Int>) -> Int {
    let span = UInt64(range.upperBound - range.lowerBound + 1)
    return range.lowerBound + Int(nextUInt64() % span)
  }

  mutating func nextBool(probability numerator: Int = 1, outOf denominator: Int = 2) -> Bool {
    nextInt(in: 1...denominator) <= numerator
  }
}

@Test func sessionGenerationFenceRejectsAllStaleTokensAcrossSeededTransitions() {
  let seed: UInt64 = 20_261_122
  var rng = SeededRNG(seed: seed)
  var fence = SessionGenerationFence()
  let ids: [ConversationId?] = [nil, "conv-a", "conv-b", "conv-c", "conv-d"]
  var history: [SessionGenerationFence.Token] = [fence.token()]

  for step in 0..<500 {
    let prevConnection = fence.connection
    let prevSelection = fence.selection

    switch rng.nextInt(in: 0...2) {
    case 0:
      let newConn = fence.advanceConnection()
      #expect(newConn == prevConnection + 1, "seed=\(seed) step=\(step)")
      #expect(fence.selection == prevSelection + 1, "seed=\(seed) step=\(step)")
    case 1:
      let target = ids[rng.nextInt(in: 0...(ids.count - 1))]
      let token = fence.select(target)
      #expect(token.conversationId == target, "seed=\(seed) step=\(step)")
      #expect(fence.selection == prevSelection + 1, "seed=\(seed) step=\(step)")
    default:
      let token = fence.advanceSelection()
      #expect(token.selection == prevSelection + 1, "seed=\(seed) step=\(step)")
    }

    let current = fence.token()
    #expect(fence.accepts(current), "seed=\(seed) step=\(step) current token must be accepted")
    #expect(fence.acceptsConnection(fence.connection), "seed=\(seed) step=\(step)")
    #expect(!fence.acceptsConnection(fence.connection - 1), "seed=\(seed) step=\(step)")

    for old in history {
      #expect(!fence.accepts(old), "seed=\(seed) step=\(step) stale token \(old) must be rejected")
    }
    history.append(current)
  }
}

@Test func activityStreamTrackerEnforcesMonotonicSeqAndStreamIsolation() {
  let seed: UInt64 = 20_261_123
  var rng = SeededRNG(seed: seed)
  let baseProjection = ActivityProjection(
    status: .running,
    provisional: .init(text: "thinking", truncated: false),
    tools: [],
    requests: [],
    windowed: false
  )

  for trial in 0..<100 {
    var tracker = ActivityStreamTracker(conversationId: "c-main", streamId: "s-main")
    let snap = ActivityEvent.snapshot(.init(
      conversationId: "c-main",
      streamId: "s-main",
      snapshotGeneration: "gen-1",
      projection: baseProjection
    ))
    let initialOutcome = tracker.apply([snap])
    #expect(initialOutcome == .updated(baseProjection), "seed=\(seed) trial=\(trial)")
    #expect(tracker.lastSeq == 1, "seed=\(seed) trial=\(trial)")

    var expectedSeq = 1
    var resynced = false

    for step in 0..<25 where !resynced {
      let action = rng.nextInt(in: 0...4)
      switch action {
      case 0, 1:
        // Valid next sequential update.
        expectedSeq += 1
        let proj = ActivityProjection(
          status: .running,
          provisional: .init(text: "step-\(step)", truncated: false),
          tools: [],
          requests: [],
          windowed: false
        )
        let outcome = tracker.apply([
          .update(.init(
            conversationId: "c-main",
            streamId: "s-main",
            seq: expectedSeq,
            snapshotGeneration: "gen-1",
            projection: proj
          ))
        ])
        #expect(outcome == .updated(proj), "seed=\(seed) trial=\(trial) step=\(step)")
        #expect(tracker.lastSeq == expectedSeq, "seed=\(seed) trial=\(trial) step=\(step)")
      case 2:
        // Foreign conversation or foreign stream must be ignored completely.
        let foreignConv = rng.nextBool() ? "c-other" : "c-main"
        let foreignStream = foreignConv == "c-main" ? "s-other" : "s-main"
        let outcome = tracker.apply([
          .update(.init(
            conversationId: foreignConv,
            streamId: foreignStream,
            seq: 999,
            snapshotGeneration: "gen-wrong",
            projection: baseProjection
          ))
        ])
        #expect(outcome == .unchanged, "seed=\(seed) trial=\(trial) step=\(step)")
        #expect(tracker.lastSeq == expectedSeq, "seed=\(seed) trial=\(trial) step=\(step)")
      case 3:
        // Out-of-order or gapped seq must trigger .resyncRequired and clear projection.
        let badSeq = rng.nextBool() ? expectedSeq : expectedSeq + 2
        let outcome = tracker.apply([
          .update(.init(
            conversationId: "c-main",
            streamId: "s-main",
            seq: badSeq,
            snapshotGeneration: "gen-1",
            projection: baseProjection
          ))
        ])
        #expect(outcome == .resyncRequired, "seed=\(seed) trial=\(trial) step=\(step)")
        #expect(tracker.projection == nil, "seed=\(seed) trial=\(trial) step=\(step)")
        resynced = true
      default:
        // Wrong snapshot generation must trigger .resyncRequired.
        let outcome = tracker.apply([
          .update(.init(
            conversationId: "c-main",
            streamId: "s-main",
            seq: expectedSeq + 1,
            snapshotGeneration: "gen-stale",
            projection: baseProjection
          ))
        ])
        #expect(outcome == .resyncRequired, "seed=\(seed) trial=\(trial) step=\(step)")
        #expect(tracker.projection == nil, "seed=\(seed) trial=\(trial) step=\(step)")
        resynced = true
      }
    }
  }
}

@Test func sidebarGroupingConservesAndOrdersAllActiveConversations() {
  let seed: UInt64 = 20_261_124
  var rng = SeededRNG(seed: seed)
  let projectRoots = ["/repo/alpha", "/repo/beta", "/repo/gamma"]

  for trial in 0..<100 {
    let projects = projectRoots.prefix(rng.nextInt(in: 0...projectRoots.count)).map { cwd in
      SidebarProject(cwd: cwd, pinned: rng.nextBool(), lastUsedAt: "2026-11-20T00:00:00Z")
    }
    let count = rng.nextInt(in: 0...20)
    var conversations: [ConversationMetadata] = []
    for i in 0..<count {
      let day = String(format: "%02d", rng.nextInt(in: 1...28))
      let hour = String(format: "%02d", rng.nextInt(in: 0...23))
      let ts = "2026-11-\(day)T\(hour):00:00Z"
      let cwdRoll = rng.nextInt(in: 0...4)
      let project: ConversationProject? = cwdRoll < projectRoots.count
        ? .init(cwd: projectRoots[cwdRoll], branch: nil)
        : (cwdRoll == 3 ? .init(cwd: "/repo/unlisted", branch: nil) : nil)
      conversations.append(
        ConversationMetadata(
          conversationId: "c-\(trial)-\(i)",
          title: "Conv \(i)",
          createdAt: ts,
          updatedAt: ts,
          archived: rng.nextBool(probability: 1, outOf: 5),
          project: project
        )
      )
    }

    var pins: [ConversationId] = []
    for conv in conversations where rng.nextBool(probability: 1, outOf: 4) {
      pins.append(conv.conversationId)
    }

    let loose = SidebarGrouping.looseConversations(from: conversations, projects: projects, pins: pins)
    let perProject = projects.map { SidebarGrouping.conversations(in: $0, from: conversations, pins: pins) }
    let allBuckets = [loose] + perProject
    let flatIds = allBuckets.flatMap { $0.map(\.conversationId) }
    let activeIds = Set(conversations.filter { !$0.archived }.map(\.conversationId))

    // Exact conservation: every non-archived conversation appears in exactly one bucket; archived never appear.
    #expect(flatIds.count == Set(flatIds).count, "seed=\(seed) trial=\(trial) no duplicates across buckets")
    #expect(Set(flatIds) == activeIds, "seed=\(seed) trial=\(trial) exact active conversation conservation")

    // Ordering within every bucket: pins first in exact pin order, then unpinned descending by updatedAt.
    let pinSet = Set(pins)
    for bucket in allBuckets {
      let pinnedPart = bucket.prefix { pinSet.contains($0.conversationId) }
      let unpinnedPart = bucket.dropFirst(pinnedPart.count)
      #expect(unpinnedPart.allSatisfy { !pinSet.contains($0.conversationId) }, "seed=\(seed) trial=\(trial)")
      let expectedPinOrder = pins.filter { id in pinnedPart.contains(where: { $0.conversationId == id }) }
      #expect(pinnedPart.map(\.conversationId) == expectedPinOrder, "seed=\(seed) trial=\(trial)")
      for pair in zip(unpinnedPart, unpinnedPart.dropFirst()) {
        #expect(pair.0.updatedAt >= pair.1.updatedAt, "seed=\(seed) trial=\(trial)")
      }
    }
  }
}
