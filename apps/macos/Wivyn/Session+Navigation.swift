import Foundation
import WivynKit

extension Session {
  // MARK: Places & Navigation

  func openSearch() {
    if place == .settings {
      settings.open(nil)
      place = .conversation
    }
    if !sidebarDocked {
      sidebarDocked = true
    }
    ownerDockExpanded = false
    searching = true
    searchHighlightIndex = 0
    searchFocusNonce &+= 1
  }

  func openSettings(_ section: SettingsSection? = nil) {
    if let section { self.section = section }
    searching = false
    query = ""
    ownerDockExpanded = false
    wivynMindDrillIn = false
    place = .settings
    settings.load()
  }

  func openMind(_ facet: MindStore.Facet? = nil) {
    if let facet { mind.facet = facet }
    searching = false
    query = ""
    ownerDockExpanded = false
    wivynMindDrillIn = false
    place = .mind
    mind.load()
  }

  func openSchedule() {
    searching = false
    query = ""
    ownerDockExpanded = false
    wivynMindDrillIn = false
    place = .schedule
    schedule.load()
  }

  func openFeatureMap(cwd: String? = nil) {
    let targetCwd = cwd ?? activeProjectCwd
    searching = false
    query = ""
    ownerDockExpanded = false
    wivynMindDrillIn = false
    place = .featureMap
    recordSwitchVisit(.featureMap)
    featureMap.load(cwd: targetCwd, force: false)
  }

  /// Opens Mind in-context inside Wivyn's personal main conversation (keeping the left sidebar anchored on Wivyn),
  /// or falls back to the full Mind page when outside the personal conversation.
  func drillIntoMind(_ facet: MindStore.Facet, nodeId: MindId? = nil) {
    mind.facet = facet
    if !mind.loaded { mind.load() }
    if let nodeId { mind.select(nodeId) }
    if isViewingPersonalConversation {
      wivynMindDrillIn = true
    } else {
      place = .mind
    }
  }

  func exitMindDrillIn() {
    wivynMindDrillIn = false
  }

  func recordSwitchVisit(_ target: QuickSwitchTarget) {
    recentSwitchTargets.removeAll { $0 == target }
    recentSwitchTargets.insert(target, at: 0)
    if recentSwitchTargets.count > 20 {
      recentSwitchTargets.removeLast(recentSwitchTargets.count - 20)
    }
  }

  var currentSwitchTarget: QuickSwitchTarget? {
    switch place {
    case .featureMap:
      return .featureMap
    case .conversation:
      if let selection { return .conversation(selection) }
      return nil
    case .mind, .schedule, .settings:
      return nil
    }
  }

  /// Returns up to 5 recent active conversations in MRU order plus Feature Map (when a project is active).
  func quickSwitchItems() -> [QuickSwitchTarget] {
    let activeConversations = conversations.filter { !$0.archived }
    let activeById = Dictionary(uniqueKeysWithValues: activeConversations.map { ($0.conversationId, $0) })
    let canOpenFeatureMap = activeProjectCwd != nil

    var items: [QuickSwitchTarget] = []
    var conversationCount = 0
    var includedFeatureMap = false

    func tryAppend(_ target: QuickSwitchTarget) {
      guard !items.contains(target) else { return }
      switch target {
      case .conversation(let id):
        guard conversationCount < 5, activeById[id] != nil else { return }
        items.append(target)
        conversationCount += 1
      case .featureMap:
        guard canOpenFeatureMap, !includedFeatureMap else { return }
        items.append(target)
        includedFeatureMap = true
      }
    }

    // Current destination always anchors slot 0 when applicable so a single `Ctrl+Tab` jumps to the previous one.
    if let current = currentSwitchTarget {
      tryAppend(current)
    }

    for target in recentSwitchTargets {
      tryAppend(target)
    }

    if conversationCount < 5 {
      let byRecentUpdate = activeConversations.sorted { $0.updatedAt > $1.updatedAt }
      for conv in byRecentUpdate where conversationCount < 5 {
        tryAppend(.conversation(conv.conversationId))
      }
    }

    if canOpenFeatureMap && !includedFeatureMap {
      items.append(.featureMap)
    }

    return items
  }

  func activateSwitchTarget(_ target: QuickSwitchTarget) {
    switch target {
    case .conversation(let id):
      if selection == id {
        place = .conversation
        finished.remove(id)
        recordSwitchVisit(.conversation(id))
      } else {
        selection = id
      }
    case .featureMap:
      openFeatureMap()
    }
  }

  func toggleFeatureMap() {
    if place == .featureMap {
      back()
    } else {
      openFeatureMap()
    }
  }

  /// Appends or sets a snippet in the active conversation's composer, focuses it, and returns to the conversation.
  func insertIntoComposer(_ snippet: String, replaceIfEmpty: Bool = false) {
    let targetId = selection
    let current = draftText(for: targetId)
    let updated: String
    if current.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      updated = snippet
    } else if replaceIfEmpty {
      updated = current + (current.hasSuffix("\n") ? "" : "\n") + snippet
    } else {
      let separator = current.hasSuffix(" ") || current.hasSuffix("\n") ? "" : " "
      updated = current + separator + snippet
    }
    setDraftText(updated, for: targetId)
    place = .conversation
    composerFocusNonce &+= 1
  }

  func hear(text: String?, composedAt: String?) {
    presence = text
    presenceComposedAt = text == nil ? nil : composedAt
  }

  func acknowledgeWakeBeacon() {
    if let composedAt = presenceComposedAt {
      acknowledgedWakeBeaconAt = composedAt
    }
  }

  /// Lightly refreshes her latest qualitative tone and top open concern so title optics, particles,
  /// and QuickPanel's whisper stay alive even before the owner opens MindPage.
  func refreshAmbientMind(from activeCore: Core, connectionGeneration: Int) async {
    guard !design else { return }
    async let threadCall = try? activeCore.call(Modules.Emotion.Thread.self, .init(days: 7))
    async let concernsCall = try? activeCore.call(Modules.Emotion.Concerns.self, .init(cursor: nil))
    let (thread, concernsPage) = await (threadCall, concernsCall)
    guard isCurrentConnection(activeCore, connectionGeneration) else { return }
    if let latestDay = thread?.days.reversed().first(where: { !$0.felt.isEmpty }) ?? thread?.days.last {
      latestMoodTone = latestDay.tone
    }
    if let open = concernsPage?.concerns.first(where: { [.open, .surfaced].contains($0.status) }) {
      ambientConcernSummary = open.summary
    } else if concernsPage != nil {
      ambientConcernSummary = nil
    }
  }

  /// A new conversation's page showed her line: the core marks it seen, so she says it once.
  func presenceShown() {
    guard !design, let core, let composedAt = presenceComposedAt else { return }
    presenceComposedAt = nil
    Task { _ = try? await core.call(Modules.Pulse.PresenceShown.self, .init(composedAt: composedAt)) }
  }

  /// Back to the conversation a memory was taken from, at the turn its words were said in.
  func openEvidence(_ evidence: EvidenceView) {
    wivynMindDrillIn = false
    focus = (evidence.conversationId, evidence.requestId)
    selection = evidence.conversationId
  }

  /// One of her explorations, opened as the conversation it is.
  func openExploration(_ conversationId: ConversationId) {
    wivynMindDrillIn = false
    exploring = conversationId
    selection = conversationId
  }

  static func failureDetail(for error: Error, core: Core?) -> String {
    let code = (error as? CoreError)?.code ?? error.localizedDescription
    let log = core?.recentLog ?? ""
    if (code == "runtime_unavailable" || code == "core_exited"), !log.isEmpty {
      return "\(code)\n\(log)"
    }
    return code
  }

  func back() {
    settings.open(nil)
    place = .conversation
    if let selection {
      finished.remove(selection)
    }
    if !design, core != nil, selection != nil {
      needsStateRefresh = true
      wakePoll(refreshSnapshot: true)
    }
  }

  // MARK: Lifecycle & Model Refresh

  /// Starts the core again: after it failed, or because a setting it reads only at startup changed. Conversations
  /// live in the core's database, so nothing is lost by it. Serialized through `CoreSupervisor` so old processes
  /// always finish closing and release `engine.lock` before a new one spawns.
  func restart() {
    let generation = fence.advanceConnection()
    creatingConversation = false
    phase = .starting
    restarted = true
    readiness = nil
    working.removeAll()
    _ = supervisor.detachCurrent()
    core = nil
    releaseSubscription(detachFrom: nil)
    lifecycleTask?.cancel()
    if design {
      let task = Task<Void, Never> { [weak self] in
        await self?.startDesign(generation: generation)
      }
      lifecycleTask = task
      return
    }
    let task = Task { [weak self] in
      guard let self else { return }
      await self.connectCore(generation: generation)
      if self.fence.acceptsConnection(generation) {
        self.lifecycleTask = nil
      }
    }
    lifecycleTask = task
  }

  /// Cleanly stops any running or closing Core process before application exit so `engine.lock` is released.
  func shutdown() async {
    _ = fence.advanceConnection()
    creatingConversation = false
    lifecycleTask?.cancel()
    lifecycleTask = nil
    let active = supervisor.detachCurrent()
    core = nil
    releaseSubscription(detachFrom: nil)
    await supervisor.close(active, gracePeriod: .seconds(2))
  }

  func refreshModels() async {
    guard !design, let activeCore = core else { return }
    let connectionGen = fence.connection
    let latestReadiness = try? await activeCore.call(Modules.Models.Readiness.self)
    guard isCurrentConnection(activeCore, connectionGen) else { return }
    if let latestReadiness {
      readiness = latestReadiness
      if latestReadiness == .ready {
        for id in submissions.keys where submissions[id]?.notice?.action == .configureModel {
          submissions[id]?.notice = nil
        }
        if fallbackSubmission.notice?.action == .configureModel {
          fallbackSubmission.notice = nil
        }
      }
    }
    if let conversationId = selection {
      let token = fence.token()
      if var composer = try? await activeCore.call(Modules.Models.Composer.self, .init(conversationId: conversationId)),
        isCurrent(activeCore, token)
      {
        if let pending = pendingThinking[conversationId] { composer.thinking = pending.level }
        conversation.composer = composer
      }
    } else {
      let token = fence.token()
      if let composer = try? await activeCore.call(Modules.Models.Composer.self, .init(conversationId: nil)),
        isCurrent(activeCore, token)
      {
        var updated = Conversation(
          plan: conversation.plan,
          composer: composer,
          skills: conversation.skills,
          loaded: true
        )
        applyDraftModelAndThinking(to: &updated)
        conversation = updated
      }
    }
  }

  @discardableResult
  func reload(from targetCore: Core? = nil, connectionGeneration: Int? = nil) async throws -> ConversationId? {
    guard let activeCore = targetCore ?? core else { return nil }
    let expectedGeneration = connectionGeneration ?? fence.connection
    let list = try await activeCore.call(Modules.Conversations.List.self)
    let latestPins = (try? await activeCore.call(Modules.Pins.Read.self))?.conversationIds
    guard isCurrentConnection(activeCore, expectedGeneration) else { return nil }
    if projects != list.projects { projects = list.projects }
    let projectCwds = list.projects.map(\.cwd)
    if lastRefreshedFeatureMapCwds != projectCwds {
      lastRefreshedFeatureMapCwds = projectCwds
      featureMap.refreshSummaries(cwds: projectCwds)
    }
    if conversations != list.conversations { conversations = list.conversations }
    let nextWorking = Set(list.working)
    if working != nextWorking { working = nextWorking }
    if let latestPins, pins != latestPins { pins = latestPins }
    return list.selectedConversationId
  }
}
