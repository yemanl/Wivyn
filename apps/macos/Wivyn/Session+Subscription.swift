import AppKit
import Foundation
import Observation
import QuartzCore
import SwiftUI
import WivynKit

extension Session {
  // MARK: Live conversation subscription & snapshot calibration

  func isCurrentConnection(_ targetCore: Core, _ connectionGeneration: Int) -> Bool {
    self.core === targetCore && fence.acceptsConnection(connectionGeneration)
  }

  func isCurrent(_ targetCore: Core, _ token: SessionGenerationFence.Token) -> Bool {
    self.core === targetCore && fence.accepts(token)
  }

  func updateConversation(_ mutate: (inout Conversation) -> Void) {
    if deferredConversationUpdate != nil {
      mutate(&deferredConversationUpdate!)
      return
    }
    mutate(&conversation)
  }

  func publishConversation(_ next: Conversation, deferIfScrolling: Bool) {
    if deferIfScrolling && ScrollActivity.isScrolling {
      deferredConversationUpdate = next
      if scrollFlushObserverId == nil {
        scrollFlushObserverId = ScrollActivity.addObserver { [weak self] scrolling in
          guard let self, !scrolling, let pending = self.deferredConversationUpdate else { return }
          self.deferredConversationUpdate = nil
          self.conversation = pending
        }
      }
      return
    }
    deferredConversationUpdate = nil
    conversation = next
  }

  func releaseSubscription(detachFrom fallbackCore: Core?) {
    deferredConversationUpdate = nil
    arriving?.cancel()
    arriving = nil
    subscriptionTask?.cancel()
    subscriptionTask = nil
    if let waiter = pollWaiter {
      pollWaiter = nil
      waiter.continuation.resume()
    }
    pendingPollWake = false
    needsSnapshotRefresh = false
    needsStateRefresh = false
    if let stream = activeStream {
      activeStream = nil
      if let targetCore = fallbackCore ?? (self.core === stream.core ? stream.core : nil) {
        let streamId = stream.streamId
        Task { _ = try? await targetCore.call(Modules.Activity.Detach.self, .init(streamId: streamId)) }
      }
    }
  }

  func cacheConversation(_ snapshot: Conversation, for id: ConversationId) {
    conversationCache[id] = snapshot
    if let idx = conversationCacheOrder.firstIndex(of: id) {
      conversationCacheOrder.remove(at: idx)
    }
    conversationCacheOrder.append(id)
    while conversationCacheOrder.count > 24 {
      let evicted = conversationCacheOrder.removeFirst()
      conversationCache.removeValue(forKey: evicted)
    }
  }

  func beginConversationSubscription(
    preserveVisible: Bool = false,
    token explicitToken: SessionGenerationFence.Token? = nil
  ) {
    let token = explicitToken ?? fence.advanceSelection()
    releaseSubscription(detachFrom: nil)
    transcriptState = TranscriptState()
    guard let conversationId = token.conversationId else {
      if design {
        var draftConversation = Conversation(
          plan: draftPlanMode ? PlanState(conversationId: "", on: true, ready: nil) : nil,
          composer: DesignFixtures.composer(0),
          skills: DesignFixtures.skills,
          loaded: true
        )
        applyDraftModelAndThinking(to: &draftConversation)
        conversation = draftConversation
        return
      }
      if !preserveVisible {
        conversation = Conversation()
      }
      guard let activeCore = core else { return }
      subscriptionTask = Task { [weak self] in
        await self?.runDraftConversation(core: activeCore, token: token)
      }
      return
    }
    if design {
      loadDesignTranscript(for: conversationId, token: token)
      return
    }
    if !preserveVisible {
      if let cached = conversationCache[conversationId] {
        conversation = cached
      } else {
        conversation = Conversation()
      }
    }
    guard let activeCore = core else { return }
    subscriptionTask = Task { [weak self] in
      await self?.runLiveConversation(core: activeCore, token: token)
    }
  }

  func applyDraftModelAndThinking(to target: inout Conversation) {
    if let draftModel,
      target.composer?.models.contains(where: { $0.id == draftModel.id && $0.provider == draftModel.provider }) == true
    {
      target.composer?.current = draftModel.id
      target.composer?.currentProvider = draftModel.provider
    }
    if let draftThinking {
      target.composer?.thinking = draftThinking
    }
  }

  func runDraftConversation(core activeCore: Core, token: SessionGenerationFence.Token) async {
    let cwd = draftProject?.cwd
    async let composerCall = try? activeCore.call(Modules.Models.Composer.self, .init(conversationId: nil))
    async let skillsCall = try? activeCore.call(Modules.Skills.List.self, .init(conversationId: nil, cwd: cwd))
    let (composer, skills) = await (composerCall, skillsCall)
    guard !Task.isCancelled, isCurrent(activeCore, token) else { return }
    var draftConversation = Conversation(
      plan: draftPlanMode ? PlanState(conversationId: "", on: true, ready: nil) : nil,
      composer: composer,
      skills: skills ?? [],
      loaded: true
    )
    applyDraftModelAndThinking(to: &draftConversation)
    conversation = draftConversation
  }

  func loadDesignTranscript(for conversationId: ConversationId, token: SessionGenerationFence.Token) {
    let index = conversations.firstIndex { $0.conversationId == conversationId } ?? 0
    let sample = DesignFixtures.sample(index)
    let dress = { (frame: Conversation) in
      var frame = frame
      frame.composer = DesignFixtures.composer(index)
      frame.skills = DesignFixtures.skills
      frame.loaded = true
      return frame
    }
    publishConversation(dress(sample.first), deferIfScrolling: false)
    if let script = sample.script {
      arriving = Task { [weak self] in
        for await frame in script where !Task.isCancelled {
          guard let self, self.fence.accepts(token) else { break }
          self.publishConversation(dress(frame), deferIfScrolling: true)
        }
      }
    }
  }

  func runLiveConversation(core activeCore: Core, token: SessionGenerationFence.Token) async {
    guard let conversationId = token.conversationId else { return }
    needsStateRefresh = false
    async let snapshotCall = try? activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
    async let todosCall = try? activeCore.call(Modules.Todo.Read.self, .init(conversationId: conversationId))
    async let planCall = try? activeCore.call(Modules.Plan.Read.self, .init(conversationId: conversationId))
    async let turnChangesCall = try? activeCore.call(Modules.Changes.List.self, .init(conversationId: conversationId))
    async let processesCall = try? activeCore.call(Modules.Processes.List.self, .init(conversationId: conversationId))
    async let composerCall = try? activeCore.call(Modules.Models.Composer.self, .init(conversationId: conversationId))
    async let skillsCall = try? activeCore.call(Modules.Skills.List.self, .init(conversationId: conversationId))
    let (snapshot, fetchedTodos, fetchedPlan, fetchedChanges, processes, composer, skills) = await (
      snapshotCall, todosCall, planCall, turnChangesCall, processesCall, composerCall, skillsCall
    )
    var todos = fetchedTodos
    var plan = fetchedPlan
    var turnChanges = fetchedChanges
    guard !Task.isCancelled, isCurrent(activeCore, token) else { return }

    if needsStateRefresh {
      needsStateRefresh = false
      async let freshTodosCall = try? activeCore.call(Modules.Todo.Read.self, .init(conversationId: conversationId))
      async let freshPlanCall = try? activeCore.call(Modules.Plan.Read.self, .init(conversationId: conversationId))
      async let freshChangesCall = try? activeCore.call(Modules.Changes.List.self, .init(conversationId: conversationId))
      let (freshTodos, freshPlan, freshChanges) = await (freshTodosCall, freshPlanCall, freshChangesCall)
      if let freshTodos { todos = freshTodos }
      if let freshPlan { plan = freshPlan }
      if let freshChanges { turnChanges = freshChanges }
      guard !Task.isCancelled, isCurrent(activeCore, token) else { return }
    }

    if let snapshot {
      transcriptState.apply(snapshot: snapshot)
      let cleared = submissions[conversationId, default: .init()].reconcile(turns: snapshot.turns, coreConnected: true)
      clearAttachments(cleared, for: conversationId)
      interactions[conversationId, default: .init()].reconcile(
        items: transcriptState.items,
        turns: snapshot.turns,
        plan: plan
      )
    }
    let hydrated = Conversation(
      items: transcriptState.items,
      turns: transcriptState.turns,
      queued: snapshot?.queued ?? [],
      todos: todos?.todos ?? [],
      plan: plan,
      turnChanges: Dictionary(uniqueKeysWithValues: (turnChanges?.turns ?? []).map { ($0.requestId, $0) }),
      processes: processes?.processes ?? [],
      composer: composer,
      skills: skills ?? [],
      hasMoreHistory: transcriptState.hasMoreHistory,
      isLoadingOlder: transcriptState.isLoadingOlder,
      loaded: true
    )
    conversation = hydrated
    cacheConversation(hydrated, for: conversationId)

    while !Task.isCancelled, isCurrent(activeCore, token) {
      do {
        let attached = try await activeCore.call(Modules.Activity.Attach.self, .init(conversationId: conversationId))
        guard !Task.isCancelled, isCurrent(activeCore, token) else {
          _ = try? await activeCore.call(Modules.Activity.Detach.self, .init(streamId: attached.streamId))
          return
        }
        activeStream = (activeCore, attached.streamId)
        var tracker = ActivityStreamTracker(conversationId: conversationId, streamId: attached.streamId)
        var lastProjection: ActivityProjection?
        var lastSnapshotAt = CACurrentMediaTime()
        var deferredSnapshotNeeded = false
        var consecutiveBurstPolls = 0

        while !Task.isCancelled, isCurrent(activeCore, token) {
          let events = try await activeCore.call(Modules.Activity.Poll.self, .init(streamId: attached.streamId))
          guard !Task.isCancelled, isCurrent(activeCore, token) else { break }

          let now = CACurrentMediaTime()
          switch tracker.apply(events) {
          case .unchanged:
            if needsSnapshotRefresh || needsStateRefresh {
              needsSnapshotRefresh = false
              deferredSnapshotNeeded = false
              lastSnapshotAt = now
              await calibrateSnapshot(core: activeCore, token: token)
            } else if deferredSnapshotNeeded, !ScrollActivity.isScrolling {
              deferredSnapshotNeeded = false
              lastSnapshotAt = now
              await calibrateSnapshot(core: activeCore, token: token)
            }
          case .updated(let projection):
            let previous = lastProjection
            lastProjection = projection
            transcriptState.apply(activity: projection)
            syncTranscriptView(deferIfScrolling: true)

            let structuralChange = previous == nil
              || projection.status != previous?.status
              || projection.tools != previous?.tools
              || projection.requests != previous?.requests
              || needsSnapshotRefresh
              || needsStateRefresh

            let usableProvisional: Bool = {
              guard let provisional = projection.provisional, !provisional.text.isEmpty else { return false }
              return !provisional.truncated && !provisional.text.contains("[redacted]")
            }()

            let elapsed = now - lastSnapshotAt
            let periodicDue = usableProvisional ? (elapsed >= 1.5) : (elapsed >= 0.35)

            if structuralChange {
              if ScrollActivity.isScrolling && elapsed < 1.2 {
                deferredSnapshotNeeded = true
              } else {
                needsSnapshotRefresh = false
                deferredSnapshotNeeded = false
                lastSnapshotAt = now
                await calibrateSnapshot(core: activeCore, token: token)
              }
            } else if periodicDue {
              if ScrollActivity.isScrolling && elapsed < 0.85 {
                deferredSnapshotNeeded = true
              } else {
                deferredSnapshotNeeded = false
                lastSnapshotAt = now
                await calibrateSnapshot(core: activeCore, token: token)
              }
            } else if !usableProvisional {
              deferredSnapshotNeeded = true
            }
          case .resyncRequired:
            needsSnapshotRefresh = false
            deferredSnapshotNeeded = false
            activeStream = nil
            _ = try? await activeCore.call(Modules.Activity.Detach.self, .init(streamId: attached.streamId))
            transcriptState.clearActivity()
            lastSnapshotAt = now
            await calibrateSnapshot(core: activeCore, token: token)
            break
          }

          guard activeStream?.streamId == attached.streamId else { break }
          if events.count >= 8 && consecutiveBurstPolls < 2 {
            consecutiveBurstPolls += 1
            await Task.yield()
            continue
          }
          consecutiveBurstPolls = 0
          await waitForNextPoll(transcriptState.isWorking ? .milliseconds(60) : .milliseconds(250))
        }
      } catch {
        guard !Task.isCancelled, isCurrent(activeCore, token) else { return }
        let code = (error as? CoreError)?.code
        if code == "core_exited" || code == "unknown_conversation" { return }
        if let stream = activeStream {
          activeStream = nil
          if code != "unknown_stream" {
            _ = try? await activeCore.call(Modules.Activity.Detach.self, .init(streamId: stream.streamId))
          }
        }
        transcriptState.clearActivity()
        await calibrateSnapshot(core: activeCore, token: token)
        await waitForNextPoll(.milliseconds(250))
      }
    }
  }

  func consumeJustSent(_ requestId: String) -> Bool {
    guard justSentRequestId == requestId else { return false }
    justSentRequestId = nil
    return true
  }

  func presentOptimisticSend(_ attempt: PendingSubmission, animated: Bool = true) {
    guard selection == attempt.conversationId else { return }
    justSentRequestId = attempt.requestId
    transcriptState.setOptimisticOwnerMessage(
      OptimisticOwnerMessage(
        requestId: attempt.requestId,
        text: attempt.submission.message,
        images: attempt.submission.images?.count,
        files: attempt.submission.files
      )
    )
    // Insert the optimistic owner bubble without a competing SwiftUI spring on the entire ScrollView;
    // `FlightCoordinator` and `SendFlightOverlay` drive the 120fps launch animation cleanly on top.
    syncTranscriptView()
  }

  func clearOptimisticSendIfNeeded(requestId: String, conversationId: ConversationId) {
    if justSentRequestId == requestId {
      justSentRequestId = nil
    }
    guard selection == conversationId,
      transcriptState.optimisticOwnerMessage?.requestId == requestId
    else { return }
    transcriptState.setOptimisticOwnerMessage(nil)
    withAnimation(Motion.leave) {
      syncTranscriptView()
    }
  }

  func syncTranscriptView(deferIfScrolling: Bool = false) {
    let nextTurns = transcriptState.turns
    let nextItems = transcriptState.items
    let nextHasMore = transcriptState.hasMoreHistory
    let nextLoadingOlder = transcriptState.isLoadingOlder
    var updated = deferredConversationUpdate ?? conversation
    var changed = false
    if updated.turns != nextTurns { updated.turns = nextTurns; changed = true }
    if updated.items != nextItems { updated.items = nextItems; changed = true }
    if updated.hasMoreHistory != nextHasMore { updated.hasMoreHistory = nextHasMore; changed = true }
    if updated.isLoadingOlder != nextLoadingOlder { updated.isLoadingOlder = nextLoadingOlder; changed = true }
    if changed {
      publishConversation(updated, deferIfScrolling: deferIfScrolling)
    }
  }

  static func stateToolSignature(_ items: [TranscriptItem]) -> [String] {
    items.compactMap { item in
      guard case .tool(let tool) = item else { return nil }
      let kind = StepKind(tool: tool.name)
      guard kind == .todo || kind == .plan || kind == .ask else { return nil }
      return "\(tool.callId):\(tool.status.rawValue):\(tool.live)"
    }
  }

  func calibrateSnapshot(core activeCore: Core, token: SessionGenerationFence.Token) async {
    guard let conversationId = token.conversationId else { return }
    let wasWorking = transcriptState.isWorking
    let priorSettledTurns = transcriptState.turns.filter { $0.status != .pending }.map { "\($0.requestId):\($0.status.rawValue)" }
    let priorToolSig = Self.stateToolSignature(transcriptState.snapshotItems)
    let refreshState = needsStateRefresh
    needsStateRefresh = false
    guard let snapshot = try? await activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId)),
      isCurrent(activeCore, token)
    else {
      if isCurrent(activeCore, token) { syncTranscriptView(deferIfScrolling: true) }
      return
    }

    transcriptState.apply(snapshot: snapshot)
    updateConversation {
      if $0.queued != snapshot.queued { $0.queued = snapshot.queued }
    }
    var nextSubmission = submissions[conversationId] ?? ConversationSubmissionState()
    let cleared = nextSubmission.reconcile(turns: snapshot.turns, coreConnected: true)
    if submissions[conversationId] != nextSubmission {
      submissions[conversationId] = nextSubmission
    }
    clearAttachments(cleared, for: conversationId)
    var nextInteraction = interactions[conversationId] ?? ConversationInteractionState()
    nextInteraction.reconcile(
      items: transcriptState.items,
      turns: snapshot.turns,
      plan: (deferredConversationUpdate ?? conversation).plan
    )
    if interactions[conversationId] != nextInteraction {
      interactions[conversationId] = nextInteraction
    }
    syncTranscriptView(deferIfScrolling: true)

    let currentSettledTurns = transcriptState.turns.filter { $0.status != .pending }.map { "\($0.requestId):\($0.status.rawValue)" }
    let settled = (wasWorking && !transcriptState.isWorking) || (priorSettledTurns != currentSettledTurns)
    let toolsChanged = priorToolSig != Self.stateToolSignature(transcriptState.snapshotItems)
    if settled || refreshState || toolsChanged {
      let todos = try? await activeCore.call(Modules.Todo.Read.self, .init(conversationId: conversationId))
      let plan = try? await activeCore.call(Modules.Plan.Read.self, .init(conversationId: conversationId))
      let turnChanges = try? await activeCore.call(Modules.Changes.List.self, .init(conversationId: conversationId))
      let composer = (settled || refreshState)
        ? (try? await activeCore.call(Modules.Models.Composer.self, .init(conversationId: conversationId)))
        : nil
      let latestReadiness = settled ? (try? await activeCore.call(Modules.Models.Readiness.self)) : nil
      guard isCurrent(activeCore, token) else { return }
      if let todos {
        updateConversation { if $0.todos != todos.todos { $0.todos = todos.todos } }
      }
      if let turnChanges {
        let mapped = Dictionary(uniqueKeysWithValues: turnChanges.turns.map { ($0.requestId, $0) })
        updateConversation { if $0.turnChanges != mapped { $0.turnChanges = mapped } }
      }
      if settled || refreshState {
        refreshGitStatus()
      }
      if let plan {
        updateConversation { if $0.plan != plan { $0.plan = plan } }
        var reconciled = interactions[conversationId] ?? ConversationInteractionState()
        reconciled.reconcile(
          items: transcriptState.items,
          turns: snapshot.turns,
          plan: plan
        )
        if interactions[conversationId] != reconciled {
          interactions[conversationId] = reconciled
        }
      }
      if var composer {
        if let pending = pendingThinking[conversationId] { composer.thinking = pending.level }
        updateConversation { if $0.composer != composer { $0.composer = composer } }
      }
      if let latestReadiness, readiness != latestReadiness { readiness = latestReadiness }
      if settled {
        _ = try? await reload(from: activeCore, connectionGeneration: token.connection)
      }
    }
  }

  @discardableResult
  func loadOlderHistory() async -> Bool {
    guard !design, let activeCore = core, case .running = phase else { return false }
    let token = fence.token()
    guard let conversationId = token.conversationId,
      let cursor = transcriptState.beginLoadingOlder()
    else { return false }
    syncTranscriptView()

    do {
      let older = try await activeCore.call(
        Modules.Conversations.Snapshot.self,
        .init(conversationId: conversationId, page: .init(before: cursor))
      )
      guard isCurrent(activeCore, token) else { return false }
      let loaded = transcriptState.applyOlderPage(older, requestedBefore: cursor)
      syncTranscriptView()
      return loaded
    } catch {
      if isCurrent(activeCore, token) {
        transcriptState.cancelLoadingOlder()
        syncTranscriptView()
      }
      return false
    }
  }

  func wakePoll(refreshSnapshot: Bool = false) {
    if refreshSnapshot { needsSnapshotRefresh = true }
    if let waiter = pollWaiter {
      pollWaiter = nil
      waiter.continuation.resume()
    } else {
      pendingPollWake = true
    }
  }

  func waitForNextPoll(_ duration: Duration) async {
    if pendingPollWake {
      pendingPollWake = false
      return
    }
    let waitId = UUID()
    let timer = Task { @MainActor [weak self] in
      try? await Task.sleep(for: duration)
      guard !Task.isCancelled else { return }
      self?.resumeWaiter(id: waitId)
    }
    await withTaskCancellationHandler {
      await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
        pollWaiter = (waitId, continuation)
      }
    } onCancel: {
      Task { @MainActor [weak self] in self?.resumeWaiter(id: waitId) }
    }
    timer.cancel()
    pendingPollWake = false
  }

  func refreshPresence(from targetCore: Core, connectionGeneration: Int) async {
    guard let line = try? await targetCore.call(Modules.Pulse.Presence.self, .init()) else { return }
    guard isCurrentConnection(targetCore, connectionGeneration) else { return }
    hear(text: line.text, composedAt: line.composedAt)
  }

  func resumeWaiter(id: UUID) {
    guard let waiter = pollWaiter, waiter.id == id else { return }
    pollWaiter = nil
    waiter.continuation.resume()
  }
}
