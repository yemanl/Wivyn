import AppKit
import Foundation
import Observation
import SwiftUI
import WivynKit

/// What one conversation shows: its items, how each turn stands, Wivyn's task list and whether it plans first.
struct Conversation {
  var items: [TranscriptItem] = []
  var turns: [Turn] = []
  var queued: [QueuedInput] = []
  var todos: [Todo] = []
  var plan: PlanState?
  var turnChanges: [String: TurnChangesSummary] = [:]
  /// The background processes Wivyn started here, a subagent's included, newest first.
  var processes: [WivynKit.Process] = []
  /// What the composer offers: the models, the one this conversation uses and how full its context is.
  var composer: ComposerValue?
  /// The Skills a message can ask for with `/name`.
  var skills: [FileSkill] = []
  /// Whether older transcript items exist before the loaded window (`Snapshot.page.before != nil`).
  var hasMoreHistory = false
  var isLoadingOlder = false
  /// False until the core's snapshot arrives: an empty transcript before then is not a blank conversation,
  /// and the start page would spend her waking line on it.
  var loaded = false
}

struct RewindSheetState: Equatable {
  var conversationId: ConversationId
  var requestId: String
  var operationId: String
  var loading = true
  var applying = false
  var preview: RewindPreview?
  var mode: RewindMode = .conversationAndFiles
  /// Whether the mind records the undone turns made go with them, rather than staying, weighed less.
  var eraseMind = false
  var decisions: [String: RewindConflictDecision] = [:]
  var error: String?
}

struct TurnDiffSheetState: Equatable {
  var conversationId: ConversationId
  var requestId: String
  var operationId: String
  var loading = true
  var diff: TurnChangesDiff?
  var error: String?
}

/// What the page shows: a conversation, her mind, or settings, which also take the sidebar.
enum Place { case conversation, mind, settings }

/// The app's live connection to the core and what the window shows from it.
@MainActor @Observable
final class Session {
  enum Phase { case starting, running, failed(Failure) }

  /// Why there is no core: it never came up, or it was running and went away.
  struct Failure {
    var lost: Bool
    var detail: String
  }

  private(set) var phase = Phase.starting
  private(set) var readiness: AgentReadiness?
  private(set) var conversations: [ConversationMetadata] = []
  private(set) var projects: [SidebarProject] = []
  var sidebarError: String?
  static var isolatedTest: Bool {
    ProcessInfo.processInfo.environment["WIVYN_ISOLATED_TEST"] == "1"
      || Bundle.main.bundleIdentifier == "app.wivyn.Wivyn.uitest"
  }

  var expandedProjects = Session.isolatedTest ? Set<String>() : Set(UserDefaults.standard.stringArray(forKey: "sidebar.expandedProjects") ?? []) {
    didSet { if !design, !Self.isolatedTest { UserDefaults.standard.set(Array(expandedProjects), forKey: "sidebar.expandedProjects") } }
  }
  /// Pinned conversations, in the owner's order.
  private(set) var pins: [ConversationId] = []
  /// Conversations with a run going, their own or a subagent's.
  private(set) var working: Set<ConversationId> = [] {
    didSet {
      let currentViewing = viewing
      finished.formUnion(oldValue.subtracting(working).filter { $0 != currentViewing })
    }
  }
  /// Runs that ended while the owner was looking elsewhere, until they open the conversation. The app keeps this
  /// itself, so it does not outlast a launch, and it cannot tell an answer from a failure.
  private(set) var finished: Set<ConversationId> = []
  /// Active reminders (fired and pending) owned by the core's pulse module.
  private(set) var reminders: [Reminder] = []
  /// Quiet-hours schedule synced with core pulse.
  private(set) var quietHours = QuietHours.default
  private(set) var conversation = Conversation()
  private(set) var place = Place.conversation
  /// The settings section last looked at; settings open there again.
  var section = Session.isolatedTest ? .appearance : (SettingsSection(rawValue: UserDefaults.standard.string(forKey: "settings.section") ?? "") ?? .appearance) {
    didSet { if !design, !Self.isolatedTest { UserDefaults.standard.set(section.rawValue, forKey: "settings.section") } }
  }
  /// Words for the next composer to open with, put there by a page that sends the owner off to ask for something.
  var draft: String?
  @ObservationIgnored private(set) lazy var settings = SettingsStore(session: self)
  @ObservationIgnored private(set) lazy var mind = MindStore(session: self)
  /// Live LSP language-server overview (built-in + custom `lsp.json`, plus active instances).
  private(set) var lsp: LspOverview?
  /// Current workspace Git status for the active project (pulled on demand and after turns).
  private(set) var gitStatus: GitStatus?
  private(set) var gitRefreshing = false
  /// Per-turn diff preview sheet state.
  var turnDiffSheet: TurnDiffSheetState?
  /// Quoted excerpts queued above the composer input, per conversation (or draft).
  private var draftQuotes: [ConversationId: [QuoteDraft]] = [:]
  private var fallbackQuotes: [QuoteDraft] = []
  /// Bumped whenever an action (quote, edit queued, git quick prompt) asks the composer to take focus.
  private(set) var composerFocusNonce = 0
  /// What she woke up wanting to say, shown once on a new conversation's page; nothing when she has nothing to say.
  private(set) var presence: String?
  /// When that line was composed, which is what the core is told back once the owner has seen it.
  @ObservationIgnored private var presenceComposedAt: String?
  var selection: ConversationId? {
    didSet {
      // Choosing a conversation leaves settings, also when it is the one already open.
      place = .conversation
      if let selection {
        finished.remove(selection)
      }
      guard selection != oldValue else { return }
      if selection != exploring { exploring = nil }
      if selection != focus?.conversationId { focus = nil }
      rewindSheet = nil
      turnDiffSheet = nil
      processTails = [:]
      refreshGitStatus()
      if let selection {
        consumePendingDraft(into: selection)
      }
      let token = fence.select(selection)
      beginConversationSubscription(preserveVisible: false, token: token)
      // The core keeps the selection, so the app opens where the owner left it; an exploration is only looked at
      // from her mind page, so the app never opens on one.
      if let selection, selection != exploring, let activeCore = core {
        Task { [weak self] in
          guard let self, self.isCurrent(activeCore, token) else { return }
          _ = try? await activeCore.call(Modules.Conversations.Select.self, .init(conversationId: selection))
        }
      }
    }
  }
  /// The sidebar's search and the row being renamed, here so the menu bar's commands reach them.
  var searching = false
  var query = ""
  var renaming: ConversationId?
  var rewindSheet: RewindSheetState?
  private(set) var core: Core?
  /// Sample data instead of a core: `-design YES`.
  let design = UserDefaults.standard.bool(forKey: "design")
  /// The system's notification center for a real Wivyn; nothing for tests and sample data, decided before the center
  /// is ever touched.
  static let notifier: NotificationBackend = UserDefaults.standard.bool(forKey: "design") || isolatedTest
    ? NoOpNotificationBackend() : SystemNotificationBackend()
  /// Owner preferences kept per channel: each channel is its own bundle, so Stable and Nightly never share them.
  private static var remembers: Bool { !UserDefaults.standard.bool(forKey: "design") && !isolatedTest }
  var notificationsEnabled = UserDefaults.standard.object(forKey: "notifications.enabled") as? Bool ?? true {
    didSet { if Self.remembers { UserDefaults.standard.set(notificationsEnabled, forKey: "notifications.enabled") } }
  }
  var menuBarEnabled = !Session.isolatedTest && (UserDefaults.standard.object(forKey: "menuBar.enabled") as? Bool ?? true) {
    didSet { if Self.remembers { UserDefaults.standard.set(menuBarEnabled, forKey: "menuBar.enabled") } }
  }
  var hotKeyEnabled = Session.remembers && UserDefaults.standard.bool(forKey: "hotKey.enabled") {
    didSet {
      if Self.remembers { UserDefaults.standard.set(hotKeyEnabled, forKey: "hotKey.enabled") }
      applyHotKey()
    }
  }
  var hotKeyOpensQuickPanel = UserDefaults.standard.object(forKey: "hotKey.quickPanel") as? Bool ?? true {
    didSet { if Self.remembers { UserDefaults.standard.set(hotKeyOpensQuickPanel, forKey: "hotKey.quickPanel") } }
  }
  var hotKeyCombo = UserDefaults.standard.data(forKey: "hotKey.combo").flatMap { try? JSONDecoder().decode(HotKeyCombo.self, from: $0) } ?? GlobalHotKey.defaultCombo {
    didSet {
      if Self.remembers { UserDefaults.standard.set(try? JSONEncoder().encode(hotKeyCombo), forKey: "hotKey.combo") }
      applyHotKey()
    }
  }
  /// The combination is held by another app, so it is not Wivyn's.
  private(set) var hotKeyTaken = false
  var sidebarDocked = !Session.remembers || UserDefaults.standard.object(forKey: "sidebar.docked") as? Bool ?? true {
    didSet { if Self.remembers { UserDefaults.standard.set(sidebarDocked, forKey: "sidebar.docked") } }
  }
  /// Opens a new main window after the owner closed the last one; set by the window, which has SwiftUI's action.
  @ObservationIgnored var openMainWindow: (() -> Void)?
  @ObservationIgnored private let hotKey = GlobalHotKey()
  @ObservationIgnored private var noticeGate = NoticeGate()
  @ObservationIgnored private lazy var quickPanel = QuickPanelController(session: self)
  let runtimePaths = CoreCommand.runtimePaths()

  private let supervisor: CoreSupervisor
  private var fence = SessionGenerationFence()

  init() {
    self.supervisor = CoreSupervisor(asyncCommand: { await CoreCommand.make() })
  }
  private var lifecycleTask: Task<Void, Never>?
  private var hadConnectedCore = false
  private var creatingConversation = false
  private var arriving: Task<Void, Never>?
  private var subscriptionTask: Task<Void, Never>?
  private var activeStream: (core: Core, streamId: String)?
  private var transcriptState = TranscriptState()
  private(set) var justSentRequestId: String?
  private var submissions: [ConversationId: ConversationSubmissionState] = [:]
  private var fallbackSubmission = ConversationSubmissionState()
  private var interactions: [ConversationId: ConversationInteractionState] = [:]
  private var attachmentDrafts: [ConversationId: [Attachment]] = [:]
  private var fallbackAttachments: [Attachment] = []
  private(set) var draftProject: ConversationProject?
  private var draftModel: (id: String, provider: String)?
  private var draftThinking: ThinkingLevel?
  private var draftPlanMode = false
  private var thinkingClock = 0
  private var pendingThinking: [ConversationId: (seq: Int, level: ThinkingLevel)] = [:]
  private var pollWaiter: (id: UUID, continuation: CheckedContinuation<Void, Never>)?
  private var pendingPollWake = false
  private var needsSnapshotRefresh = false
  private var needsStateRefresh = false
  private var restarted = false

  var selected: ConversationMetadata? { conversations.first { $0.conversationId == selection } }
  var activeProject: ConversationProject? { selection != nil ? selected?.project : draftProject }

  func start() async {
    if design {
      await startDesign(generation: fence.advanceConnection())
      return
    }
    guard core == nil else { return }
    if let existing = lifecycleTask {
      await existing.value
      return
    }
    let generation = fence.advanceConnection()
    let task = Task<Void, Never> { [weak self] in
      await self?.connectCore(generation: generation)
    }
    lifecycleTask = task
    await task.value
    if fence.acceptsConnection(generation) { lifecycleTask = nil }
  }

  private func startDesign(generation: Int) async {
    conversations = DesignFixtures.conversations
    projects = DesignFixtures.projects
    pins = DesignFixtures.pins
    working = DesignFixtures.working
    finished = DesignFixtures.finished
    presence = UserDefaults.standard.string(forKey: "presence") == "none" ? nil : DesignFixtures.mind.presence
    mind.load()
    // The background sample ends after a while, so the bud can be watched opening.
    Task { [weak self] in
      try? await Task.sleep(for: .seconds(10))
      guard let self, self.fence.acceptsConnection(generation) else { return }
      self.working.remove(DesignFixtures.conversations[5].conversationId)
    }
    let activePlace = place
    // `-conversation 3` opens on another sample, for looking at one screen directly.
    selection = conversations[min(UserDefaults.standard.integer(forKey: "conversation"), conversations.count - 1)].conversationId
    // `-page new|starting|failed|lost` opens on a page that has no transcript; a restart from there comes up.
    switch restarted ? nil : UserDefaults.standard.string(forKey: "page") {
    // `-page settings -section models|skills|mcp|web` opens on a second-level page.
    case "settings":
      phase = .running
      openSettings(UserDefaults.standard.string(forKey: "section").flatMap(SettingsSection.init(rawValue:)))
    // `-page mind -mind <state> -facet thread|memory|prune` opens her mind on one of its sample states.
    case "mind":
      phase = .running
      openMind()
    case "starting": return
    case "failed": phase = .failed(.init(lost: false, detail: "The file “node” doesn’t exist."))
    case "lost": phase = .failed(.init(lost: true, detail: "core_exited"))
    case "new":
      phase = .running
      newConversation()
    default:
      if restarted {
        if activePlace != .conversation { place = activePlace }
        try? await Task.sleep(for: .seconds(2.4))
        guard fence.acceptsConnection(generation) else { return }
      }
      phase = .running
      // `-sheet rewind` opens the rewind sheet over the sample conversation.
      if !restarted, UserDefaults.standard.string(forKey: "sheet") == "rewind" { openRewind(requestId: "r1") }
    }
  }

  private func connectCore(generation: Int) async {
    var candidate: Core?
    do {
      guard let spawned = try await supervisor.openNext(
        generation: generation,
        isCurrent: { self.fence.acceptsConnection($0) }
      ) else { return }
      candidate = spawned
      self.core = spawned

      let latestReadiness = try await spawned.call(Modules.Models.Readiness.self)
      guard isCurrentConnection(spawned, generation) else { return }
      readiness = latestReadiness
      hadConnectedCore = true
      if let line = try? await spawned.call(Modules.Pulse.Presence.self, .init()), isCurrentConnection(spawned, generation) {
        hear(text: line.text, composedAt: line.composedAt)
      }
      await refreshReminders(from: spawned, connectionGeneration: generation)
      await refreshQuietHours(from: spawned, connectionGeneration: generation)
      await refreshLsp(from: spawned, connectionGeneration: generation)

      let persistedSelection = try await reload(from: spawned, connectionGeneration: generation)
      guard isCurrentConnection(spawned, generation) else { return }
      let restoredSelection: ConversationId? = if let persistedSelection,
        conversations.contains(where: { $0.conversationId == persistedSelection && !$0.archived })
      {
        persistedSelection
      } else {
        conversations.filter { !$0.archived }.max(by: { $0.updatedAt < $1.updatedAt })?.conversationId
      }
      guard isCurrentConnection(spawned, generation) else { return }

      let activePlace = place
      if selection == restoredSelection {
        let token = fence.select(selection)
        beginConversationSubscription(preserveVisible: true, token: token)
      } else {
        selection = restoredSelection
      }
      if activePlace != .conversation {
        place = activePlace
      }
      phase = .running
      if place == .settings { settings.load() }

      for await event in spawned.events() {
        guard isCurrentConnection(spawned, generation) else { break }
        await handleCoreEvent(event, from: spawned, connectionGeneration: generation)
      }

      // A core that was replaced on purpose ends its events too; only the current one going away is a loss.
      if isCurrentConnection(spawned, generation) {
        let detail = Self.failureDetail(for: CoreError("core_exited"), core: spawned)
        _ = supervisor.detachCurrent()
        self.core = nil
        await supervisor.close(spawned)
        guard fence.acceptsConnection(generation) else { return }
        handleUnexpectedDisconnect(detail: detail)
      }
    } catch {
      let detail = Self.failureDetail(for: error, core: candidate)
      if let candidate {
        if self.core === candidate { self.core = nil }
        await supervisor.close(candidate)
      }
      guard fence.acceptsConnection(generation) else { return }
      releaseSubscription(detachFrom: nil)
      working.removeAll()
      phase = .failed(.init(lost: hadConnectedCore, detail: detail))
    }
  }

  private func handleUnexpectedDisconnect(detail: String) {
    creatingConversation = false
    releaseSubscription(detachFrom: nil)
    working.removeAll()
    transcriptState.clearActivity()
    transcriptState.cancelLoadingOlder()
    conversation.items = transcriptState.items
    conversation.isLoadingOlder = false
    phase = .failed(.init(lost: true, detail: detail))
  }

  private static func failureDetail(for error: Error, core: Core?) -> String {
    let code = (error as? CoreError)?.code ?? error.localizedDescription
    let log = core?.recentLog ?? ""
    if (code == "runtime_unavailable" || code == "core_exited"), !log.isEmpty {
      return "\(code)\n\(log)"
    }
    return code
  }

  private func handleCoreEvent(_ event: Core.RawEvent, from core: Core, connectionGeneration: Int) async {
    if let notice = event.decode(Modules.Notifications.PostedEvent.self) {
      notify(notice)
      return
    }
    if let line = event.decode(Modules.Pulse.PresenceEvent.self) {
      hear(text: line.text, composedAt: line.composedAt)
      return
    }
    if let reminder = event.decode(Modules.Pulse.ReminderEvent.self) {
      handleReminderFired(reminder)
      return
    }
    if event.event == "changed", ["memory", "emotion", "self", "pulse"].contains(event.module) {
      switch event.module {
      case "memory": mind.memoryChanged()
      case "pulse":
        mind.pulseChanged()
        await refreshReminders(from: core, connectionGeneration: connectionGeneration)
        await refreshQuietHours(from: core, connectionGeneration: connectionGeneration)
      default: mind.threadChanged()
      }
      return
    }
    if event.module == "conversations", ["changed", "projectsChanged"].contains(event.event) {
      _ = try? await reload(from: core, connectionGeneration: connectionGeneration)
      if let payload = event.decode(Modules.Conversations.ChangedEvent.self),
        payload.conversationId == selection,
        isCurrentConnection(core, connectionGeneration)
      {
        wakePoll(refreshSnapshot: true)
      }
      return
    }
    if let payload = event.decode(Modules.Todo.ChangedEvent.self),
      payload.conversationId == selection
    {
      needsStateRefresh = true
      let token = fence.token()
      if let todos = try? await core.call(Modules.Todo.Read.self, .init(conversationId: payload.conversationId)),
        isCurrent(core, token)
      {
        conversation.todos = todos.todos
      }
      wakePoll(refreshSnapshot: false)
      return
    }
    if let payload = event.decode(Modules.Processes.ChangedEvent.self) {
      if payload.conversationId == selection { await refreshProcesses(payload.conversationId, from: core) }
      return
    }
    if let payload = event.decode(Modules.Processes.OutputEvent.self) {
      if payload.conversationId == selection, watchingProcesses { await readProcessOutput(payload.id, in: payload.conversationId, from: core) }
      return
    }
    if let overview = event.decode(Modules.Tools.LspChangedEvent.self) {
      lsp = overview
      return
    }
    if let payload = event.decode(Modules.Changes.ChangedEvent.self),
      payload.conversationId == selection
    {
      let token = fence.token()
      if let list = try? await core.call(Modules.Changes.List.self, .init(conversationId: payload.conversationId)),
        isCurrent(core, token)
      {
        conversation.turnChanges = Dictionary(uniqueKeysWithValues: list.turns.map { ($0.requestId, $0) })
      }
      return
    }
    if let payload = event.decode(Modules.Plan.ChangedEvent.self),
      payload.conversationId == selection
    {
      needsStateRefresh = true
      let token = fence.token()
      if let plan = try? await core.call(Modules.Plan.Read.self, .init(conversationId: payload.conversationId)),
        isCurrent(core, token)
      {
        conversation.plan = plan
        interactions[payload.conversationId, default: .init()].reconcile(
          items: conversation.items,
          turns: conversation.turns,
          plan: plan
        )
      }
      wakePoll(refreshSnapshot: false)
    }
  }

  // MARK: Places

  func openSettings(_ section: SettingsSection? = nil) {
    if let section { self.section = section }
    place = .settings
    settings.load()
  }

  func openMind(_ facet: MindStore.Facet? = nil) {
    if let facet { mind.facet = facet }
    place = .mind
    mind.load()
  }

  private func hear(text: String?, composedAt: String?) {
    presence = text
    presenceComposedAt = text == nil ? nil : composedAt
  }

  /// A new conversation's page showed her line: the core marks it seen, so she says it once.
  func presenceShown() {
    guard !design, let core, let composedAt = presenceComposedAt else { return }
    presenceComposedAt = nil
    Task { _ = try? await core.call(Modules.Pulse.PresenceShown.self, .init(composedAt: composedAt)) }
  }

  /// The turn a memory's evidence leads back to, which the transcript scrolls to and marks once it is loaded.
  private(set) var focus: (conversationId: ConversationId, requestId: String)?

  /// Back to the conversation a memory was taken from, at the turn its words were said in.
  func openEvidence(_ evidence: EvidenceView) {
    focus = (evidence.conversationId, evidence.requestId)
    selection = evidence.conversationId
  }

  /// The exploration open now, which the owner reads but cannot write in, rewind or fork.
  private(set) var exploring: ConversationId?

  /// One of her explorations, opened as the conversation it is.
  func openExploration(_ conversationId: ConversationId) {
    exploring = conversationId
    selection = conversationId
  }

  func back() {
    place = .conversation
    if let selection {
      finished.remove(selection)
    }
    if !design, core != nil, selection != nil {
      needsStateRefresh = true
      wakePoll(refreshSnapshot: true)
    }
  }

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
  private func reload(from targetCore: Core? = nil, connectionGeneration: Int? = nil) async throws -> ConversationId? {
    guard let activeCore = targetCore ?? core else { return nil }
    let expectedGeneration = connectionGeneration ?? fence.connection
    let list = try await activeCore.call(Modules.Conversations.List.self)
    let latestPins = (try? await activeCore.call(Modules.Pins.Read.self))?.conversationIds
    guard isCurrentConnection(activeCore, expectedGeneration) else { return nil }
    projects = list.projects
    conversations = list.conversations
    working = Set(list.working)
    if let latestPins { pins = latestPins }
    return list.selectedConversationId
  }

  // MARK: The sidebar

  func newConversation(cwd: String? = nil) {
    searching = false
    query = ""
    let initialDraft = draft
    draft = nil
    place = .conversation
    if selection == nil {
      if draftProject?.cwd != cwd {
        setProject(cwd)
      }
      if let initialDraft { setDraftText(initialDraft, for: nil) }
      return
    }
    draftProject = cwd.map { ConversationProject(cwd: $0, branch: nil) }
    draftModel = nil
    draftThinking = nil
    draftPlanMode = false
    if let initialDraft {
      setDraftText(initialDraft, for: nil)
    }
    selection = nil
  }

  private func consumePendingDraft(into id: ConversationId) {
    guard let pending = draft else { return }
    draft = nil
    submissions[id, default: .init()].setDraftText(pending)
  }

  /// Each conversation has one row in the sidebar, in its own group: a listed project's under the project, the rest
  /// loose. A pinned one stays where it lives and rises to the top of that group, in the owner's order.
  var looseConversations: [ConversationMetadata] {
    let listed = Set(projects.map(\.cwd))
    return pinnedFirst(conversations.filter { !$0.archived && !listed.contains($0.project?.cwd ?? "") })
  }

  func conversations(in project: SidebarProject) -> [ConversationMetadata] {
    pinnedFirst(conversations.filter { !$0.archived && $0.project?.cwd == project.cwd })
  }

  private func pinnedFirst(_ group: [ConversationMetadata]) -> [ConversationMetadata] {
    pins.compactMap { id in group.first { $0.conversationId == id } }
      + group.filter { !pins.contains($0.conversationId) }.sorted { $0.updatedAt > $1.updatedAt }
  }

  var finishedConversations: [ConversationMetadata] {
    conversations.filter { finished.contains($0.conversationId) && !$0.archived }.sorted { $0.updatedAt > $1.updatedAt }
  }

  func isConversationWorking(_ id: ConversationId) -> Bool {
    if id == selection, waitingAsk != nil { return false }
    return working.contains(id) || isSubmitting(id)
  }

  /// Conversations with a run going, newest first.
  var workingConversations: [ConversationMetadata] {
    conversations.filter { !$0.archived && isConversationWorking($0.conversationId) }.sorted { $0.updatedAt > $1.updatedAt }
  }

  func updateProject(_ change: ProjectUpdate) {
    if design {
      switch change {
      case .add(let value):
        if !projects.contains(where: { $0.cwd == value.cwd }) {
          projects.append(SidebarProject(cwd: value.cwd, pinned: false, lastUsedAt: Date().formatted(.iso8601)))
        }
        expandedProjects.insert(value.cwd)
      case .remove(let value): projects.removeAll { $0.cwd == value.cwd }
      case .pin(let value):
        if let index = projects.firstIndex(where: { $0.cwd == value.cwd }) { projects[index].pinned = value.pinned }
      }
      projects.sort { $0.pinned != $1.pinned ? $0.pinned : $0.lastUsedAt > $1.lastUsedAt }
      return
    }
    guard let activeCore = core else { return }
    let connectionGen = fence.connection
    Task { [weak self] in
      guard let self else { return }
      do {
        let updated = try await activeCore.call(Modules.Conversations.Project.self, change)
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        self.projects = updated
        if case .add = change, let added = self.projects.first(where: { $0.cwd == URL(filePath: change.cwd).resolvingSymlinksInPath().path }) {
          self.expandedProjects.insert(added.cwd)
        }
      } catch {
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        self.projectError(error)
      }
    }
  }

  private func projectError(_ error: Error) {
    switch (error as? CoreError)?.code {
    case "invalid_project": sidebarError = "文件夹已移动或无法访问，请重新选择项目文件夹。"
    case "conversation_busy": sidebarError = "这段对话仍在运行，结束后再切换项目。"
    default: sidebarError = "项目操作未完成，请重试。"
    }
  }

  func setPinned(_ id: ConversationId, _ pinned: Bool) {
    if design {
      pins.removeAll { $0 == id }
      if pinned { pins.append(id) }
      return
    }
    guard let activeCore = core else { return }
    let connectionGen = fence.connection
    Task { [weak self] in
      guard let self else { return }
      if let result = try? await activeCore.call(Modules.Pins.Set.self, .init(conversationId: id, pinned: pinned)),
        self.isCurrentConnection(activeCore, connectionGen)
      {
        self.pins = result.conversationIds
      }
    }
  }

  func rename(_ id: ConversationId, _ title: String) {
    renaming = nil
    let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty, let index = conversations.firstIndex(where: { $0.conversationId == id }), conversations[index].title != title else { return }
    conversations[index].title = String(title.prefix(100))
    update(.rename(.init(conversationId: id, title: conversations[index].title)))
  }

  func archive(_ id: ConversationId, _ archived: Bool) {
    guard let index = conversations.firstIndex(where: { $0.conversationId == id }) else { return }
    conversations[index].archived = archived
    if !archived, submissions[id]?.notice?.action == .unarchive {
      submissions[id]?.notice = nil
    }
    // An archived conversation leaves the pins, as it leaves the list.
    if archived, pins.contains(id) { setPinned(id, false) }
    update(.archive(.init(conversationId: id, archived: archived)))
    if archived, selection == id, !searching {
      if let next = conversations.filter({ !$0.archived && $0.conversationId != id }).max(by: { $0.updatedAt < $1.updatedAt })?.conversationId {
        selection = next
      } else {
        newConversation()
      }
    }
  }

  /// The row changes at once; the core's reply, or its changed event, has the last word.
  private func update(_ change: ConversationUpdate) {
    guard !design, let activeCore = core else { return }
    let connectionGen = fence.connection
    Task { [weak self] in
      guard let self else { return }
      if (try? await activeCore.call(Modules.Conversations.Update.self, change)) == nil,
        self.isCurrentConnection(activeCore, connectionGen)
      {
        _ = try? await self.reload(from: activeCore, connectionGeneration: connectionGen)
      }
    }
  }

  // MARK: Live conversation subscription & snapshot calibration

  private func isCurrentConnection(_ targetCore: Core, _ connectionGeneration: Int) -> Bool {
    self.core === targetCore && fence.acceptsConnection(connectionGeneration)
  }

  private func isCurrent(_ targetCore: Core, _ token: SessionGenerationFence.Token) -> Bool {
    self.core === targetCore && fence.accepts(token)
  }

  private func releaseSubscription(detachFrom fallbackCore: Core?) {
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

  private func beginConversationSubscription(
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
      conversation = Conversation()
    }
    guard let activeCore = core else { return }
    subscriptionTask = Task { [weak self] in
      await self?.runLiveConversation(core: activeCore, token: token)
    }
  }

  private func applyDraftModelAndThinking(to target: inout Conversation) {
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

  private func runDraftConversation(core activeCore: Core, token: SessionGenerationFence.Token) async {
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

  private func loadDesignTranscript(for conversationId: ConversationId, token: SessionGenerationFence.Token) {
    let index = conversations.firstIndex { $0.conversationId == conversationId } ?? 0
    let sample = DesignFixtures.sample(index)
    let dress = { (frame: Conversation) in
      var frame = frame
      frame.composer = DesignFixtures.composer(index)
      frame.skills = DesignFixtures.skills
      frame.loaded = true
      return frame
    }
    conversation = dress(sample.first)
    if let script = sample.script {
      arriving = Task { [weak self] in
        for await frame in script where !Task.isCancelled {
          guard let self, self.fence.accepts(token) else { break }
          self.conversation = dress(frame)
        }
      }
    }
  }

  private func runLiveConversation(core activeCore: Core, token: SessionGenerationFence.Token) async {
    guard let conversationId = token.conversationId else { return }
    needsStateRefresh = false
    let snapshot = try? await activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
    var todos = try? await activeCore.call(Modules.Todo.Read.self, .init(conversationId: conversationId))
    var plan = try? await activeCore.call(Modules.Plan.Read.self, .init(conversationId: conversationId))
    var turnChanges = try? await activeCore.call(Modules.Changes.List.self, .init(conversationId: conversationId))
    let processes = try? await activeCore.call(Modules.Processes.List.self, .init(conversationId: conversationId))
    let composer = try? await activeCore.call(Modules.Models.Composer.self, .init(conversationId: conversationId))
    let skills = try? await activeCore.call(Modules.Skills.List.self, .init(conversationId: conversationId))
    guard !Task.isCancelled, isCurrent(activeCore, token) else { return }

    if needsStateRefresh {
      needsStateRefresh = false
      if let freshTodos = try? await activeCore.call(Modules.Todo.Read.self, .init(conversationId: conversationId)) {
        todos = freshTodos
      }
      if let freshPlan = try? await activeCore.call(Modules.Plan.Read.self, .init(conversationId: conversationId)) {
        plan = freshPlan
      }
      if let freshChanges = try? await activeCore.call(Modules.Changes.List.self, .init(conversationId: conversationId)) {
        turnChanges = freshChanges
      }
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
    conversation = Conversation(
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

    while !Task.isCancelled, isCurrent(activeCore, token) {
      do {
        let attached = try await activeCore.call(Modules.Activity.Attach.self, .init(conversationId: conversationId))
        guard !Task.isCancelled, isCurrent(activeCore, token) else {
          _ = try? await activeCore.call(Modules.Activity.Detach.self, .init(streamId: attached.streamId))
          return
        }
        activeStream = (activeCore, attached.streamId)
        var tracker = ActivityStreamTracker(conversationId: conversationId, streamId: attached.streamId)

        while !Task.isCancelled, isCurrent(activeCore, token) {
          let events = try await activeCore.call(Modules.Activity.Poll.self, .init(streamId: attached.streamId))
          guard !Task.isCancelled, isCurrent(activeCore, token) else { break }

          switch tracker.apply(events) {
          case .unchanged:
            if needsSnapshotRefresh || needsStateRefresh {
              needsSnapshotRefresh = false
              await calibrateSnapshot(core: activeCore, token: token)
            }
          case .updated(let projection):
            needsSnapshotRefresh = false
            transcriptState.apply(activity: projection)
            await calibrateSnapshot(core: activeCore, token: token)
          case .resyncRequired:
            needsSnapshotRefresh = false
            activeStream = nil
            _ = try? await activeCore.call(Modules.Activity.Detach.self, .init(streamId: attached.streamId))
            transcriptState.clearActivity()
            await calibrateSnapshot(core: activeCore, token: token)
            break
          }

          guard activeStream?.streamId == attached.streamId else { break }
          if events.count >= 8 { continue }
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

  private func presentOptimisticSend(_ attempt: PendingSubmission, animated: Bool = true) {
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
    if animated {
      withAnimation(Motion.spring(0.38, bounce: 0.16) ?? Motion.leave) {
        syncTranscriptView()
      }
    } else {
      syncTranscriptView()
    }
  }

  private func clearOptimisticSendIfNeeded(requestId: String, conversationId: ConversationId) {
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

  private func syncTranscriptView() {
    conversation.turns = transcriptState.turns
    conversation.items = transcriptState.items
    conversation.hasMoreHistory = transcriptState.hasMoreHistory
    conversation.isLoadingOlder = transcriptState.isLoadingOlder
  }

  private static func stateToolSignature(_ items: [TranscriptItem]) -> [String] {
    items.compactMap { item in
      guard case .tool(let tool) = item else { return nil }
      let kind = StepKind(tool: tool.name)
      guard kind == .todo || kind == .plan || kind == .ask else { return nil }
      return "\(tool.callId):\(tool.status.rawValue):\(tool.live)"
    }
  }

  private func calibrateSnapshot(core activeCore: Core, token: SessionGenerationFence.Token) async {
    guard let conversationId = token.conversationId else { return }
    let wasWorking = transcriptState.isWorking
    let priorToolSig = Self.stateToolSignature(transcriptState.snapshotItems)
    let refreshState = needsStateRefresh
    needsStateRefresh = false
    guard let snapshot = try? await activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId)),
      isCurrent(activeCore, token)
    else {
      if isCurrent(activeCore, token) { syncTranscriptView() }
      return
    }

    transcriptState.apply(snapshot: snapshot)
    conversation.queued = snapshot.queued
    let cleared = submissions[conversationId, default: .init()].reconcile(turns: snapshot.turns, coreConnected: true)
    clearAttachments(cleared, for: conversationId)
    interactions[conversationId, default: .init()].reconcile(
      items: transcriptState.items,
      turns: snapshot.turns,
      plan: conversation.plan
    )
    syncTranscriptView()

    let settled = wasWorking && !transcriptState.isWorking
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
      if let todos { conversation.todos = todos.todos }
      if let turnChanges {
        conversation.turnChanges = Dictionary(uniqueKeysWithValues: turnChanges.turns.map { ($0.requestId, $0) })
      }
      if settled || refreshState {
        refreshGitStatus()
      }
      if let plan {
        conversation.plan = plan
        interactions[conversationId, default: .init()].reconcile(
          items: transcriptState.items,
          turns: snapshot.turns,
          plan: plan
        )
      }
      if var composer {
        if let pending = pendingThinking[conversationId] { composer.thinking = pending.level }
        conversation.composer = composer
      }
      if let latestReadiness { readiness = latestReadiness }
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

  private func wakePoll(refreshSnapshot: Bool = false) {
    if refreshSnapshot { needsSnapshotRefresh = true }
    if let waiter = pollWaiter {
      pollWaiter = nil
      waiter.continuation.resume()
    } else {
      pendingPollWake = true
    }
  }

  private func waitForNextPoll(_ duration: Duration) async {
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

  private func resumeWaiter(id: UUID) {
    guard let waiter = pollWaiter, waiter.id == id else { return }
    pollWaiter = nil
    waiter.continuation.resume()
  }

  // MARK: The composer & turn lifecycle

  func draftText(for id: ConversationId?) -> String {
    guard let id else { return fallbackSubmission.draftText }
    return submissions[id]?.draftText ?? ""
  }

  func setDraftText(_ text: String, for id: ConversationId?) {
    guard let id else {
      fallbackSubmission.setDraftText(text)
      return
    }
    submissions[id, default: .init()].setDraftText(text)
  }

  func attachments(for id: ConversationId?) -> [Attachment] {
    guard let id else { return fallbackAttachments }
    return attachmentDrafts[id] ?? []
  }

  func setAttachments(_ items: [Attachment], for id: ConversationId?) {
    let ids = items.map(\.id)
    guard let id else {
      fallbackAttachments = items
      fallbackSubmission.invalidateUnconfirmedAttachmentDraftIfNeeded(currentAttachmentIds: ids)
      return
    }
    attachmentDrafts[id] = items
    submissions[id, default: .init()].invalidateUnconfirmedAttachmentDraftIfNeeded(currentAttachmentIds: ids)
  }

  func appendAttachment(_ item: Attachment, for id: ConversationId?) {
    var updated = attachments(for: id)
    updated.append(item)
    setAttachments(updated, for: id)
  }

  func removeAttachment(_ attachmentId: UUID, for id: ConversationId?) {
    var updated = attachments(for: id)
    updated.removeAll { $0.id == attachmentId }
    setAttachments(updated, for: id)
  }

  func clearAttachments(_ ids: Set<UUID>, for id: ConversationId?) {
    guard !ids.isEmpty else { return }
    if let id {
      attachmentDrafts[id]?.removeAll { ids.contains($0.id) }
    } else {
      fallbackAttachments.removeAll { ids.contains($0.id) }
    }
  }

  func composerNotice(for id: ConversationId?) -> ComposerNotice? {
    guard let id else { return fallbackSubmission.notice }
    return submissions[id]?.notice
  }

  func setComposerNotice(_ notice: ComposerNotice?, for id: ConversationId?) {
    guard let id else {
      fallbackSubmission.notice = notice
      return
    }
    submissions[id, default: .init()].notice = notice
  }

  func isSubmitting(_ id: ConversationId?) -> Bool {
    guard let id else { return fallbackSubmission.isSubmitting || creatingConversation }
    return submissions[id]?.isSubmitting ?? false
  }

  func isCancelling(_ id: ConversationId?) -> Bool {
    guard let id else { return fallbackSubmission.cancellingRequestId != nil }
    return submissions[id]?.cancellingRequestId != nil
  }

  func performNoticeAction(_ action: ComposerNotice.Action) {
    switch action {
    case .configureModel:
      openSettings(.models)
    case .unarchive:
      if let id = selection {
        archive(id, false)
      }
    case .retrySend:
      if let id = selection,
        let pendingPlan = interactions[id]?.pendingPlanExecution,
        submissions[id]?.unconfirmedPlanExecution != nil
      {
        startPlan(callId: pendingPlan.callId)
      } else {
        send()
      }
    case .restartCore:
      restart()
    }
  }

  // MARK: Ask (`ask.answer`) & Plan (`plan.read/set` + execution)

  var waitingAsk: WaitingAsk? {
    let confirmed = selection.flatMap { interactions[$0]?.confirmedAnswers } ?? [:]
    return WaitingAsk.current(in: conversation.items, confirmedAnswers: confirmed)
  }

  func confirmedAnswers(for id: ConversationId? = nil) -> [String: String] {
    guard let target = id ?? selection else { return [:] }
    return interactions[target]?.confirmedAnswers ?? [:]
  }

  func confirmedAnswer(for callId: String, in id: ConversationId? = nil) -> String? {
    guard let target = id ?? selection else { return nil }
    return interactions[target]?.confirmedAnswers[callId]
  }

  func isAnsweringAsk(_ callId: String? = nil, for id: ConversationId? = nil) -> Bool {
    guard let target = id ?? selection, let active = interactions[target]?.answeringCallId else { return false }
    return callId == nil || active == callId
  }

  func askError(for callId: String, in id: ConversationId? = nil) -> String? {
    guard let target = id ?? selection, let error = interactions[target]?.askError, error.callId == callId else {
      return nil
    }
    return error.message
  }

  func isUpdatingPlan(_ id: ConversationId? = nil) -> Bool {
    guard let target = id ?? selection, let state = interactions[target] else { return false }
    return state.isUpdatingPlan || state.startingPlanCallId != nil
  }

  func isStartingPlan(_ callId: String, for id: ConversationId? = nil) -> Bool {
    guard let target = id ?? selection else { return false }
    return interactions[target]?.startingPlanCallId == callId
  }

  func isPlanActionable(callId: String, for id: ConversationId? = nil) -> Bool {
    let target = id ?? selection
    guard let target, let state = interactions[target] else {
      return conversation.plan?.on == true && conversation.plan?.ready == callId
    }
    return state.isPlanActionable(callId: callId, plan: conversation.plan)
  }

  func wasPlanStarted(callId: String, for id: ConversationId? = nil) -> Bool {
    let state = (id ?? selection).flatMap { interactions[$0] } ?? ConversationInteractionState()
    return state.wasPlanStarted(callId: callId, items: conversation.items)
  }

  func planError(for callId: String, in id: ConversationId? = nil) -> String? {
    guard let target = id ?? selection, let error = interactions[target]?.planError, error.callId == callId else {
      return nil
    }
    return error.message
  }

  func answerAsk(callId: String, answer rawAnswer: String, fromComposer: Bool = false) {
    guard let conversationId = selection else { return }
    let matchingStep: Step? = conversation.items.reversed().compactMap { item -> Step? in
      guard case .tool(let tool) = item, tool.callId == callId else { return nil }
      let step = Step(tool)
      return step.kind == .ask ? step : nil
    }.first

    guard let step = matchingStep else { return }

    if design {
      guard let validated = interactions[conversationId, default: .init()].beginAnswer(
        callId: callId,
        rawAnswer: rawAnswer,
        question: step.question
      ) else {
        if fromComposer, let message = interactions[conversationId]?.askError?.message {
          submissions[conversationId, default: .init()].notice = ComposerNotice(message: message)
        }
        return
      }
      interactions[conversationId, default: .init()].confirmAnswer(callId: callId, answer: validated)
      if fromComposer {
        if draftText(for: conversationId) == rawAnswer { setDraftText("", for: conversationId) }
        submissions[conversationId]?.notice = nil
      }
      if let turnIndex = conversation.turns.lastIndex(where: { $0.status == .pending }) {
        let seq = (conversation.items.last?.seq ?? 0) + 1
        conversation.items.append(.message(.init(seq: seq, requestId: conversation.turns[turnIndex].requestId, live: false, role: .wivyn, text: "收到：\(validated)。")))
        conversation.turns[turnIndex].status = .answered
      }
      return
    }

    guard step.state == .waiting, step.question.answer == nil else {
      if let activeCore = core, case .running = phase {
        let token = fence.token()
        Task { [weak self] in await self?.calibrateSnapshot(core: activeCore, token: token) }
      }
      return
    }

    guard let validated = interactions[conversationId, default: .init()].beginAnswer(
      callId: callId,
      rawAnswer: rawAnswer,
      question: step.question
    ) else {
      if fromComposer, let message = interactions[conversationId]?.askError?.message {
        submissions[conversationId, default: .init()].notice = ComposerNotice(message: message)
      }
      return
    }

    guard let activeCore = core, case .running = phase else {
      let outcome = interactions[conversationId, default: .init()].failAnswer(callId: callId, code: "core_exited")
      if fromComposer {
        submissions[conversationId, default: .init()].notice = ComposerNotice(
          message: outcome.message,
          action: .restartCore
        )
      }
      return
    }

    let token = fence.token()
    Task { [weak self] in
      guard let self else { return }
      do {
        let reply = try await activeCore.call(
          Modules.Ask.Answer.self,
          .init(conversationId: conversationId, callId: callId, answer: validated)
        )
        self.interactions[conversationId, default: .init()].confirmAnswer(callId: reply.callId, answer: reply.answer)
        if fromComposer {
          if self.submissions[conversationId]?.draftText == rawAnswer {
            self.submissions[conversationId]?.setDraftText("")
          }
          self.submissions[conversationId]?.notice = nil
        }
        if self.isCurrentConnection(activeCore, token.connection) {
          self.working.insert(conversationId)
          let currentToken = self.fence.token()
          if currentToken.conversationId == conversationId {
            await self.calibrateSnapshot(core: activeCore, token: currentToken)
            self.wakePoll(refreshSnapshot: true)
          }
        }
      } catch {
        let code = (error as? CoreError)?.code ?? error.localizedDescription
        if ConversationSubmissionState.isUncertainSubmitError(code),
          self.isCurrentConnection(activeCore, token.connection),
          let snapshot = try? await activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
        {
          let savedAnswer = snapshot.items.compactMap { item -> String? in
            guard case .tool(let tool) = item, tool.callId == callId else { return nil }
            return Step(tool).question.answer
          }.first
          if let savedAnswer {
            self.interactions[conversationId, default: .init()].confirmAnswer(callId: callId, answer: savedAnswer)
            if fromComposer, savedAnswer == validated {
              if self.submissions[conversationId]?.draftText == rawAnswer {
                self.submissions[conversationId]?.setDraftText("")
              }
              self.submissions[conversationId]?.notice = nil
            }
            if self.isCurrent(activeCore, token) {
              self.transcriptState.apply(snapshot: snapshot)
        self.conversation.queued = snapshot.queued
              self.syncTranscriptView()
              self.wakePoll(refreshSnapshot: true)
            }
            return
          }
        }

        let outcome = self.interactions[conversationId, default: .init()].failAnswer(callId: callId, code: code)
        if fromComposer {
          let lost = code == "core_exited" || !self.isCurrentConnection(activeCore, token.connection)
          self.submissions[conversationId, default: .init()].notice = ComposerNotice(
            message: outcome.message,
            action: lost ? .restartCore : nil
          )
        }
        if outcome.shouldRefreshSnapshot, self.isCurrent(activeCore, token) {
          await self.calibrateSnapshot(core: activeCore, token: token)
        }
      }
    }
  }

  func setPlanMode(_ on: Bool) {
    guard let conversationId = selection else {
      guard !isSubmitting(nil) else { return }
      draftPlanMode = on
      conversation.plan = on ? PlanState(conversationId: "", on: true, ready: nil) : nil
      return
    }
    guard !conversation.turns.contains(where: { $0.status == .pending }),
      !isSubmitting(conversationId),
      !isUpdatingPlan(conversationId)
    else { return }

    if design {
      conversation.plan = PlanState(conversationId: conversationId, on: on, ready: nil)
      return
    }

    guard let activeCore = core, case .running = phase else {
      submissions[conversationId, default: .init()].notice = ComposerNotice(
        message: "核心连接中断，未能切换计划模式。",
        action: .restartCore
      )
      return
    }

    interactions[conversationId, default: .init()].isUpdatingPlan = true
    let token = fence.token()
    Task { [weak self] in
      guard let self else { return }
      defer { self.interactions[conversationId, default: .init()].isUpdatingPlan = false }
      do {
        let updated = try await activeCore.call(Modules.Plan.Set.self, .init(conversationId: conversationId, on: on))
        if self.isCurrent(activeCore, token) {
          self.conversation.plan = updated
          self.interactions[conversationId, default: .init()].reconcile(
            items: self.conversation.items,
            turns: self.conversation.turns,
            plan: updated
          )
        }
      } catch {
        let code = (error as? CoreError)?.code ?? error.localizedDescription
        if code == "conversation_busy" {
          self.submissions[conversationId, default: .init()].notice = ComposerNotice(
            message: "当前对话仍在忙碌，等这一轮结束后再切换计划模式。"
          )
        } else if code == "core_exited" || !self.isCurrentConnection(activeCore, token.connection) {
          self.submissions[conversationId, default: .init()].notice = ComposerNotice(
            message: "核心连接中断，未能切换计划模式。",
            action: .restartCore
          )
        } else {
          self.submissions[conversationId, default: .init()].notice = ComposerNotice(
            message: "切换计划模式未完成（\(code)）。"
          )
        }
        if self.isCurrent(activeCore, token),
          let latest = try? await activeCore.call(Modules.Plan.Read.self, .init(conversationId: conversationId)),
          self.isCurrent(activeCore, token)
        {
          self.conversation.plan = latest
        }
      }
    }
  }

  func startPlan(callId: String) {
    guard let conversationId = selection else { return }
    guard isPlanActionable(callId: callId, for: conversationId),
      !conversation.turns.contains(where: { $0.status == .pending }),
      !isSubmitting(conversationId)
    else { return }

    if design {
      conversation.plan = PlanState(conversationId: conversationId, on: false, ready: nil)
      interactions[conversationId, default: .init()].confirmPlanExecution(callId: callId)
      playSampleTurn(message: ConversationInteractionState.planExecutionMessage, for: conversationId)
      return
    }

    guard let activeCore = core, case .running = phase else {
      interactions[conversationId, default: .init()].failPlanExecution(
        callId: callId,
        message: "核心连接中断，重新启动后再点“开始执行”。"
      )
      submissions[conversationId, default: .init()].notice = ComposerNotice(
        message: "核心连接中断，重新启动后再开始执行计划。",
        action: .restartCore
      )
      return
    }

    guard let planAttempt = interactions[conversationId, default: .init()].beginPlanExecution(callId: callId) else {
      return
    }
    let token = fence.token()

    Task { [weak self] in
      guard let self else { return }
      // Step 1: Exit Plan Mode first if still on.
      if self.conversation.plan?.on != false {
        do {
          let updated = try await activeCore.call(Modules.Plan.Set.self, .init(conversationId: conversationId, on: false))
          if self.isCurrent(activeCore, token) {
            self.conversation.plan = updated
          }
        } catch {
          let code = (error as? CoreError)?.code ?? error.localizedDescription
          let lost = code == "core_exited" || !self.isCurrentConnection(activeCore, token.connection)
          let message = switch code {
          case "conversation_busy": "当前对话仍在忙碌，请稍候再开始执行。"
          case "core_exited", "runtime_unavailable": "核心连接中断，尚未退出计划模式；重连后可继续开始。"
          default: "退出计划模式失败（\(code)），请重试。"
          }
          self.interactions[conversationId, default: .init()].failPlanExecution(callId: callId, message: message)
          if lost {
            self.submissions[conversationId, default: .init()].notice = ComposerNotice(
              message: message,
              action: .restartCore
            )
          }
          if self.isCurrent(activeCore, token),
            let latest = try? await activeCore.call(Modules.Plan.Read.self, .init(conversationId: conversationId)),
            self.isCurrent(activeCore, token)
          {
            self.conversation.plan = latest
          }
          return
        }
      }

      // Step 2: Submit the execution message once under the pinned requestId for `callId`.
      guard let submissionAttempt = self.submissions[conversationId, default: .init()].beginPlanExecution(
        conversationId: conversationId,
        callId: callId,
        requestId: planAttempt.requestId
      ) else {
        self.interactions[conversationId, default: .init()].failPlanExecution(
          callId: callId,
          message: "上一条请求正在发送中，请稍候重试。"
        )
        return
      }

      await self.submitAttempt(submissionAttempt, on: activeCore)
      if self.interactions[conversationId]?.startedPlanCallIds.contains(callId) != true {
        let fallback = self.submissions[conversationId]?.notice?.message ?? "启动计划未完成，再点一次会用同一请求安全重试。"
        self.interactions[conversationId, default: .init()].failPlanExecution(callId: callId, message: fallback)
      }
    }
  }

  /// Files of the conversation's project for an `@` mention, best match first.
  func files(_ query: String) async -> [String] {
    let token = fence.token()
    guard let projectCwd = activeProject?.cwd else { return [] }
    if design { return DesignFixtures.files.filter { query.isEmpty || $0.localizedCaseInsensitiveContains(query) } }
    guard let activeCore = core else { return [] }
    let reply = if let conversationId = token.conversationId {
      try? await activeCore.call(Modules.Tools.Files.self, .init(conversationId: conversationId, query: query))
    } else {
      try? await activeCore.call(Modules.Tools.Files.self, .init(cwd: projectCwd, query: query))
    }
    guard let reply, isCurrent(activeCore, token) else { return [] }
    return reply.files
  }

  func choose(_ model: ComposerModel) {
    let configuredThinking = settings.models?.gateway.models
      .first { $0.id == model.id }?.thinking
    let nextThinking: ThinkingLevel = model.reasoning == false ? .off : (configuredThinking ?? .medium)
    if design {
      if selection == nil {
        draftModel = (model.id, model.provider)
        draftThinking = nextThinking
      }
      conversation.composer?.current = model.id
      conversation.composer?.currentProvider = model.provider
      conversation.composer?.thinking = nextThinking
      return
    }
    let token = fence.token()
    guard let activeCore = core else { return }
    guard let conversationId = token.conversationId else {
      draftModel = (model.id, model.provider)
      draftThinking = nextThinking
      conversation.composer?.current = model.id
      conversation.composer?.currentProvider = model.provider
      conversation.composer?.thinking = nextThinking
      return
    }
    thinkingClock &+= 1
    pendingThinking[conversationId] = nil
    Task { [weak self] in
      guard let self else { return }
      if let composer = try? await activeCore.call(Modules.Models.Choose.self, .init(conversationId: conversationId, modelId: model.id, provider: model.provider)),
        self.isCurrent(activeCore, token)
      {
        self.conversation.composer = composer
      }
    }
  }

  func setThinking(_ level: Thinking) {
    let target = level.protocolLevel
    if design {
      guard conversation.composer?.thinking != target else { return }
      if selection == nil { draftThinking = target }
      conversation.composer?.thinking = target
      return
    }
    let token = fence.token()
    guard let activeCore = core else { return }
    guard let conversationId = token.conversationId else {
      guard conversation.composer?.thinking != target else { return }
      draftThinking = target
      conversation.composer?.thinking = target
      return
    }
    guard conversation.composer?.thinking != target else { return }
    thinkingClock &+= 1
    let seq = thinkingClock
    pendingThinking[conversationId] = (seq, target)
    conversation.composer?.thinking = target
    Task { [weak self] in
      guard let self else { return }
      let composer = try? await activeCore.call(Modules.Models.Thinking.self, .init(conversationId: conversationId, thinking: target))
      guard self.pendingThinking[conversationId]?.seq == seq else { return }
      self.pendingThinking[conversationId] = nil
      if let composer, self.isCurrent(activeCore, token) {
        self.conversation.composer = composer
      }
    }
  }

  @discardableResult func send(hasAttachments: Bool? = nil) -> Bool {
    let targetId = selection
    let currentAttachments = attachments(for: targetId)
    let includesAttachments = hasAttachments ?? !currentAttachments.isEmpty

    if let waiting = waitingAsk {
      guard let conversationId = targetId else { return false }
      if includesAttachments {
        submissions[conversationId, default: .init()].notice = ComposerNotice(
          message: "回答提问时不能附带文件，请先移除附件后再回答。"
        )
        return false
      }
      if !waiting.question.allowsText {
        submissions[conversationId, default: .init()].notice = ComposerNotice(
          message: "这个问题只能从上面的选项里选一个回答。"
        )
        return false
      }
      let raw = draftText(for: conversationId)
      guard !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
      answerAsk(callId: waiting.callId, answer: raw, fromComposer: true)
      return true
    }

    if design {
      let text = draftText(for: targetId).trimmingCharacters(in: .whitespacesAndNewlines)
      guard !text.isEmpty || includesAttachments else { return false }
      let imageCount = currentAttachments.count(where: \.isImage)
      let fileNames = currentAttachments.filter { !$0.isImage }.map(\.name)
      let destinationId: ConversationId
      if let targetId {
        destinationId = targetId
        setDraftText("", for: targetId)
        setAttachments([], for: targetId)
        setComposerNotice(nil, for: targetId)
      } else {
        destinationId = UUID().uuidString.lowercased()
        let now = Date().formatted(.iso8601)
        conversations.append(ConversationMetadata(
          conversationId: destinationId,
          title: "新对话",
          createdAt: now,
          updatedAt: now,
          archived: false,
          project: draftProject
        ))
        fallbackSubmission = ConversationSubmissionState()
        fallbackAttachments = []
        draftProject = nil
        draftModel = nil
        draftThinking = nil
        draftPlanMode = false
        selection = destinationId
      }
      if targetId != nil {
        playSampleTurn(
          message: text,
          images: imageCount > 0 ? imageCount : nil,
          files: fileNames.isEmpty ? nil : fileNames,
          for: destinationId
        )
      } else {
        withAnimation(Motion.reveal ?? Motion.leave) {
          playSampleTurn(
            message: text,
            images: imageCount > 0 ? imageCount : nil,
            files: fileNames.isEmpty ? nil : fileNames,
            for: destinationId
          )
        }
      }
      return true
    }

    guard !creatingConversation else { return false }
    if let conversationId = targetId {
      let isBusy = conversation.turns.contains(where: { $0.status == .pending })
      if isBusy {
        return enqueueWhileBusy(conversationId: conversationId, mode: .followUp, hasAttachments: includesAttachments)
      }
      guard !isSubmitting(conversationId) else { return false }
    }
    guard let activeCore = core, case .running = phase else {
      setComposerNotice(
        ComposerNotice(
          message: "核心当前不可用，草稿已保留；重新启动后再发送。",
          action: .restartCore
        ),
        for: targetId
      )
      return false
    }

    let attachmentIds = currentAttachments.map(\.id)
    let pendingQuotes = quotes(for: targetId)
    if !pendingQuotes.isEmpty {
      let prefix = formattedQuotePrefix(pendingQuotes)
      if let conversationId = targetId {
        let existing = draftText(for: conversationId)
        setDraftText(prefix + existing, for: conversationId)
        draftQuotes.removeValue(forKey: conversationId)
      } else {
        let existing = fallbackSubmission.draftText
        fallbackSubmission.setDraftText(prefix + existing)
        fallbackQuotes = []
      }
    }

    if let conversationId = targetId,
      let reused = submissions[conversationId, default: .init()].resumeUnconfirmedSendIfMatching(
        conversationId: conversationId,
        attachmentIds: attachmentIds
      )
    {
      presentOptimisticSend(reused)
      Task { [weak self] in await self?.submitAttempt(reused, on: activeCore) }
      return true
    }

    let prepared: PreparedAttachments
    if !currentAttachments.isEmpty {
      let currentModelLabel = conversation.composer.flatMap { comp in
        comp.models.first { $0.id == comp.current && (comp.currentProvider == nil || $0.provider == comp.currentProvider) }?.label
      }
      do {
        prepared = try AttachmentPreparation.prepare(
          currentAttachments,
          projectCwd: activeProject?.cwd,
          imagesSupported: conversation.composer?.images,
          modelLabel: currentModelLabel
        )
      } catch let error as AttachmentPreparationError {
        setComposerNotice(error.composerNotice, for: targetId)
        return false
      } catch {
        setComposerNotice(ComposerNotice(message: "附件准备失败，草稿已保留。"), for: targetId)
        return false
      }
    } else {
      prepared = PreparedAttachments()
    }

    if let conversationId = targetId {
      guard let attempt = submissions[conversationId, default: .init()].beginSend(
        conversationId: conversationId,
        attachmentIds: attachmentIds,
        images: prepared.images,
        files: prepared.files
      ) else {
        return false
      }
      presentOptimisticSend(attempt)
      Task { [weak self] in await self?.submitAttempt(attempt, on: activeCore) }
      return true
    }

    let trimmedDraft = fallbackSubmission.draftText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedDraft.isEmpty || !attachmentIds.isEmpty else { return false }

    let pendingDraftText = fallbackSubmission.draftText
    let pendingAttachments = currentAttachments
    let targetCwd = draftProject?.cwd
    let targetModel = draftModel
    let targetThinking = draftThinking
    let targetPlan = draftPlanMode
    let connectionGen = fence.connection
    creatingConversation = true
    Task { [weak self] in
      guard let self else { return }
      defer {
        if self.fence.acceptsConnection(connectionGen) {
          self.creatingConversation = false
        }
      }
      do {
        let newId = UUID().uuidString.lowercased()
        let created = try await activeCore.call(Modules.Conversations.Create.self, .init(conversationId: newId, cwd: targetCwd))
        if let targetModel {
          _ = try? await activeCore.call(
            Modules.Models.Choose.self,
            .init(conversationId: newId, modelId: targetModel.id, provider: targetModel.provider, thinking: targetThinking)
          )
        } else if let targetThinking {
          _ = try? await activeCore.call(
            Modules.Models.Thinking.self,
            .init(conversationId: newId, thinking: targetThinking)
          )
        }
        if targetPlan {
          _ = try? await activeCore.call(Modules.Plan.Set.self, .init(conversationId: newId, on: true))
        }
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        self.submissions[newId, default: .init()].setDraftText(pendingDraftText)
        self.attachmentDrafts[newId] = pendingAttachments
        self.fallbackSubmission = ConversationSubmissionState()
        self.fallbackAttachments = []
        self.draftProject = nil
        self.draftModel = nil
        self.draftThinking = nil
        self.draftPlanMode = false
        if !self.conversations.contains(where: { $0.conversationId == newId }) {
          self.conversations.append(created)
        }
        var createdAttempt: PendingSubmission?
        withAnimation(Motion.reveal ?? Motion.leave) {
          self.selection = newId
          if let attempt = self.submissions[newId, default: .init()].beginSend(
            conversationId: newId,
            attachmentIds: attachmentIds,
            images: prepared.images,
            files: prepared.files
          ) {
            createdAttempt = attempt
            self.presentOptimisticSend(attempt, animated: false)
          }
        }
        guard let attempt = createdAttempt else { return }
        await self.submitAttempt(attempt, on: activeCore)
      } catch {
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        let code = (error as? CoreError)?.code ?? error.localizedDescription
        self.fallbackSubmission.notice = ComposerNotice(message: "新建对话失败（\(code)），草稿已保留。")
      }
    }
    return true
  }

  func retryFailedTurn(_ failedRequestId: String? = nil) {
    guard let conversationId = selection else { return }
    guard !conversation.turns.contains(where: { $0.status == .pending }), !isSubmitting(conversationId) else { return }

    let targetTurn: Turn? = if let failedRequestId {
      conversation.turns.first { $0.requestId == failedRequestId && $0.status == .failed }
    } else {
      conversation.turns.last { $0.status == .failed }
    }

    if design {
      let fallbackMessage = conversation.items.reversed().compactMap { item -> String? in
        guard case .message(let message) = item, message.role == .owner else { return nil }
        return message.text
      }.first ?? "重试上一轮"
      playSampleTurn(
        message: targetTurn?.message ?? fallbackMessage,
        images: targetTurn?.images,
        files: targetTurn?.files,
        for: conversationId
      )
      return
    }

    guard let turn = targetTurn else { return }
    guard let activeCore = core, case .running = phase else {
      submissions[conversationId, default: .init()].notice = ComposerNotice(
        message: "核心当前不可用，请重新启动后再重试。",
        action: .restartCore
      )
      return
    }
    guard let attempt = submissions[conversationId, default: .init()].beginRetryFailedTurn(
      conversationId: conversationId,
      failedRequestId: turn.requestId,
      message: turn.message,
      imagesCount: turn.images,
      files: turn.files
    ) else { return }
    Task { [weak self] in await self?.submitAttempt(attempt, on: activeCore) }
  }

  private func playSampleTurn(
    message: String,
    images: Int? = nil,
    files: [String]? = nil,
    for conversationId: ConversationId?
  ) {
    arriving?.cancel()
    let request = UUID().uuidString.lowercased()
    let seq = (conversation.items.last?.seq ?? 0) + 1
    let token = fence.token()
    justSentRequestId = request
    withAnimation(Motion.spring(0.38, bounce: 0.16) ?? Motion.leave) {
      conversation.items.append(.message(.init(seq: seq, requestId: request, live: false, role: .owner, text: message, images: images, files: files)))
      conversation.turns.append(Turn(requestId: request, message: message, images: images, files: files, status: .pending))
    }
    if let conversationId { working.insert(conversationId) }
    arriving = Task { [weak self] in
      try? await Task.sleep(for: .seconds(4))
      guard !Task.isCancelled, let self, self.selection == conversationId, self.fence.accepts(token),
        let turn = self.conversation.turns.lastIndex(where: { $0.requestId == request })
      else { return }
      self.conversation.items.append(.message(.init(seq: seq + 1, requestId: request, live: false, role: .wivyn, text: "样张里没有模型，这句只是让这一轮有个收尾。")))
      self.conversation.turns[turn].status = .answered
      if let conversationId { self.working.remove(conversationId) }
    }
  }

  private func submitAttempt(_ attempt: PendingSubmission, on activeCore: Core) async {
    let conversationId = attempt.conversationId
    let connectionGen = fence.connection
    let tokenWhenSent = fence.token()
    do {
      _ = try await activeCore.call(Modules.Conversations.Submit.self, attempt.submission)
      let cleared = submissions[conversationId, default: .init()].confirmAdmission(attempt)
      clearAttachments(cleared, for: conversationId)
      if let planCallId = attempt.sourcePlanCallId {
        interactions[conversationId, default: .init()].confirmPlanExecution(callId: planCallId)
      }
      if isCurrentConnection(activeCore, connectionGen) {
        working.insert(conversationId)
        let currentToken = fence.token()
        if currentToken.conversationId == conversationId {
          await calibrateSnapshot(core: activeCore, token: currentToken)
          wakePoll(refreshSnapshot: true)
        }
      }
    } catch {
      let code = (error as? CoreError)?.code ?? error.localizedDescription
      if ConversationSubmissionState.isUncertainSubmitError(code) {
        if isCurrentConnection(activeCore, connectionGen),
          let snapshot = try? await activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId)),
          snapshot.turns.contains(where: { $0.requestId == attempt.requestId })
        {
          let cleared = submissions[conversationId, default: .init()].confirmAdmission(attempt)
          clearAttachments(cleared, for: conversationId)
          if let planCallId = attempt.sourcePlanCallId {
            interactions[conversationId, default: .init()].confirmPlanExecution(callId: planCallId)
          }
          if isCurrent(activeCore, tokenWhenSent) {
            transcriptState.apply(snapshot: snapshot)
            conversation.queued = snapshot.queued
            syncTranscriptView()
            wakePoll(refreshSnapshot: true)
          }
          return
        }
        let lost = code == "core_exited" || !isCurrentConnection(activeCore, connectionGen)
        submissions[conversationId, default: .init()].markUncertain(attempt, coreLost: lost)
        clearOptimisticSendIfNeeded(requestId: attempt.requestId, conversationId: conversationId)
      } else {
        if code == "agent_not_configured", isCurrentConnection(activeCore, connectionGen) {
          readiness = (try? await activeCore.call(Modules.Models.Readiness.self)) ?? readiness
        }
        let currentReadiness = isCurrentConnection(activeCore, connectionGen) ? readiness : nil
        submissions[conversationId, default: .init()].refuse(attempt, code: code, readiness: currentReadiness)
        clearOptimisticSendIfNeeded(requestId: attempt.requestId, conversationId: conversationId)
      }
    }
  }

  func stop() {
    if design {
      guard let turn = conversation.turns.lastIndex(where: { $0.status == .pending }) else { return }
      arriving?.cancel()
      conversation.turns[turn].status = .cancelled
      if let selection { working.remove(selection) }
      for index in conversation.items.indices {
        if case .tool(var tool) = conversation.items[index], tool.live {
          tool.live = false
          conversation.items[index] = .tool(tool)
        }
      }
      return
    }
    let token = fence.token()
    guard let conversationId = token.conversationId,
      let turn = conversation.turns.last(where: { $0.status == .pending }),
      submissions[conversationId]?.cancellingRequestId != turn.requestId
    else { return }
    guard let activeCore = core, case .running = phase else {
      submissions[conversationId, default: .init()].notice = ComposerNotice(
        message: "核心连接中断，无法发送停止请求。",
        action: .restartCore
      )
      return
    }
    submissions[conversationId, default: .init()].cancellingRequestId = turn.requestId
    Task { [weak self] in
      guard let self else { return }
      do {
        _ = try await activeCore.call(
          Modules.Conversations.Cancel.self,
          .init(conversationId: conversationId, requestId: turn.requestId)
        )
        self.submissions[conversationId]?.cancellingRequestId = nil
        if self.isCurrent(activeCore, token) {
          await self.calibrateSnapshot(core: activeCore, token: token)
          self.wakePoll(refreshSnapshot: true)
        }
      } catch {
        self.submissions[conversationId]?.cancellingRequestId = nil
        let code = (error as? CoreError)?.code ?? error.localizedDescription
        if code == "core_exited" || !self.isCurrentConnection(activeCore, token.connection) {
          self.submissions[conversationId, default: .init()].notice = ComposerNotice(
            message: "核心连接中断，停止请求未能确认。",
            action: .restartCore
          )
        } else {
          self.submissions[conversationId, default: .init()].notice = ComposerNotice(message: "没能停下这一轮（\(code)）。")
        }
      }
    }
  }

  func setProject(_ cwd: String?) {
    guard let id = selection else {
      draftProject = cwd.map { ConversationProject(cwd: $0, branch: nil) }
      guard !design, let activeCore = core else { return }
      let token = fence.token()
      Task { [weak self] in
        guard let self else { return }
        if let skills = try? await activeCore.call(Modules.Skills.List.self, .init(conversationId: nil, cwd: cwd)),
          self.isCurrent(activeCore, token)
        {
          self.conversation.skills = skills
        }
      }
      return
    }
    guard let index = conversations.firstIndex(where: { $0.conversationId == id }) else { return }
    if design {
      conversations[index].project = cwd.map { ConversationProject(cwd: $0, branch: nil) }
      if let cwd { updateProject(.add(.init(cwd: cwd))) }
      return
    }
    guard let activeCore = core else { return }
    let connectionGen = fence.connection
    Task { [weak self] in
      guard let self else { return }
      do {
        let updated = try await activeCore.call(Modules.Conversations.Update.self, .project(.init(conversationId: id, cwd: cwd)))
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        if let index = self.conversations.firstIndex(where: { $0.conversationId == id }) { self.conversations[index] = updated }
        _ = try await self.reload(from: activeCore, connectionGeneration: connectionGen)
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        if self.selection == id { self.beginConversationSubscription(preserveVisible: true) }
      } catch {
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        self.projectError(error)
      }
    }
  }

  // MARK: Rewind (WIVYN-110 / WIVYN-115)

  func openRewind(requestId: String) {
    guard let conversationId = selection else { return }
    let opId = UUID().uuidString.lowercased()
    rewindSheet = RewindSheetState(
      conversationId: conversationId,
      requestId: requestId,
      operationId: opId,
      loading: true
    )

    if design {
      let samplePreview = DesignFixtures.rewindPreview(conversationId: conversationId, requestId: requestId)
      var defaults: [String: RewindConflictDecision] = [:]
      for file in samplePreview.files where file.status == .conflict {
        defaults[file.path] = .skip
      }
      rewindSheet?.preview = samplePreview
      rewindSheet?.decisions = defaults
      rewindSheet?.loading = false
      return
    }

    guard let activeCore = core else {
      rewindSheet?.loading = false
      rewindSheet?.error = "核心暂不可用。"
      return
    }
    let token = fence.token()
    Task { [weak self] in
      guard let self else { return }
      do {
        let preview = try await activeCore.call(
          Modules.Rewind.Preview.self,
          .init(conversationId: conversationId, requestId: requestId)
        )
        guard self.isCurrent(activeCore, token),
              self.rewindSheet?.operationId == opId
        else { return }
        var defaults: [String: RewindConflictDecision] = [:]
        for file in preview.files where file.status == .conflict {
          defaults[file.path] = .skip
        }
        self.rewindSheet?.preview = preview
        self.rewindSheet?.decisions = defaults
        self.rewindSheet?.mode = preview.files.isEmpty ? .conversationOnly : .conversationAndFiles
        self.rewindSheet?.loading = false
      } catch {
        guard self.isCurrent(activeCore, token),
              self.rewindSheet?.operationId == opId
        else { return }
        self.rewindSheet?.loading = false
        self.rewindSheet?.error = Self.rewindErrorMessage(error)
      }
    }
  }

  func closeRewind() {
    guard rewindSheet?.applying != true else { return }
    rewindSheet = nil
  }

  func confirmRewind() {
    guard var sheet = rewindSheet, !sheet.applying, let preview = sheet.preview else { return }
    sheet.applying = true
    sheet.error = nil
    rewindSheet = sheet

    if design {
      Task { @MainActor [weak self] in
        try? await Task.sleep(for: .milliseconds(250))
        self?.rewindSheet = nil
      }
      return
    }

    guard let activeCore = core else {
      rewindSheet?.applying = false
      rewindSheet?.error = "核心暂不可用。"
      return
    }
    let connectionGen = fence.connection
    Task { [weak self] in
      guard let self else { return }
      do {
        let result = try await activeCore.call(
          Modules.Rewind.Apply.self,
          .init(
            operationId: sheet.operationId,
            conversationId: sheet.conversationId,
            requestId: sheet.requestId,
            previewToken: preview.previewToken,
            mode: sheet.mode,
            eraseMind: sheet.eraseMind,
            conflictDecisions: sheet.mode == .conversationAndFiles ? sheet.decisions : nil
          )
        )
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        self.rewindSheet = nil
        _ = try? await self.reload(from: activeCore, connectionGeneration: connectionGen)
        self.selection = result.forkedConversationId
      } catch {
        guard self.isCurrentConnection(activeCore, connectionGen),
              self.rewindSheet?.operationId == sheet.operationId
        else { return }
        self.rewindSheet?.applying = false
        self.rewindSheet?.error = Self.rewindErrorMessage(error)
        // Refresh preview automatically if disk changed while the sheet was open.
        if (error as? CoreError)?.code == "stale_preview",
           let refreshed = try? await activeCore.call(
             Modules.Rewind.Preview.self,
             .init(conversationId: sheet.conversationId, requestId: sheet.requestId)
           )
        {
          var nextDecisions = self.rewindSheet?.decisions ?? [:]
          for file in refreshed.files where file.status == .conflict && nextDecisions[file.path] == nil {
            nextDecisions[file.path] = .skip
          }
          self.rewindSheet?.preview = refreshed
          self.rewindSheet?.decisions = nextDecisions
        }
      }
    }
  }

  private static func rewindErrorMessage(_ error: Error) -> String {
    switch (error as? CoreError)?.code {
    case "conversation_busy": "这一轮还在运行，等它停下后再回退。"
    case "stale_preview": "磁盘文件或对话刚刚发生了新变化，已为你刷新预览，请再确认一次。"
    case "unresolved_conflicts": "请先为外部修改过的文件选择保留或覆盖。"
    case "unknown_request": "找不到要回退到的那一轮。"
    default: "回退未能完成：\((error as? CoreError)?.code ?? error.localizedDescription)"
    }
  }

  // MARK: Background processes (WIVYN-111)

  /// What the processes panel shows of each process's output: its latest characters, and where to read on from.
  struct ProcessTail: Equatable {
    var text = ""
    var next = 0
    static let keep = 6_000
  }
  private(set) var processTails: [String: ProcessTail] = [:]
  /// The processes panel is open, so new output is read as it comes.
  private(set) var watchingProcesses = false

  func watchProcesses(_ on: Bool) {
    watchingProcesses = on
    guard on, let conversationId = selection, let activeCore = core else { return }
    Task { [weak self] in
      for process in self?.conversation.processes ?? [] {
        await self?.readProcessOutput(process.id, in: conversationId, from: activeCore)
      }
    }
  }

  func killProcess(_ id: String) {
    guard let conversationId = selection, let activeCore = core else { return }
    Task { [weak self] in
      _ = try? await activeCore.call(Modules.Processes.Kill.self, .init(conversationId: conversationId, id: id))
      await self?.refreshProcesses(conversationId, from: activeCore)
    }
  }

  private func refreshProcesses(_ conversationId: ConversationId, from activeCore: Core) async {
    let token = fence.token()
    guard let list = try? await activeCore.call(Modules.Processes.List.self, .init(conversationId: conversationId)),
      isCurrent(activeCore, token)
    else { return }
    conversation.processes = list.processes
  }

  private func readProcessOutput(_ id: String, in conversationId: ConversationId, from activeCore: Core) async {
    let token = fence.token()
    let after = processTails[id]?.next
    guard let output = try? await activeCore.call(Modules.Processes.Output.self, .init(conversationId: conversationId, id: id, after: after)),
      isCurrent(activeCore, token)
    else { return }
    var tail = processTails[id] ?? ProcessTail()
    guard after == tail.next || after == nil else { return }
    tail.text = String((tail.text + output.text).suffix(ProcessTail.keep))
    tail.next = output.next
    processTails[id] = tail
  }

  // MARK: Desktop (WIVYN-111)

  var firedReminders: [Reminder] {
    reminders.filter { $0.status == .fired }
  }

  var pendingReminders: [Reminder] {
    reminders.filter { $0.status == .pending }
  }

  var isWorkingAnything: Bool {
    !working.isEmpty
  }

  var hasMenuBarAttention: Bool {
    if !firedReminders.isEmpty || !finished.isEmpty { return true }
    if presence != nil, !quietHours.isQuiet(), !NSApp.isActive { return true }
    return false
  }

  private func refreshReminders(from activeCore: Core, connectionGeneration: Int) async {
    guard let list = try? await activeCore.call(Modules.Pulse.Reminders.self, .init()),
      isCurrentConnection(activeCore, connectionGeneration)
    else { return }
    reminders = list.reminders
  }

  private func refreshQuietHours(from activeCore: Core, connectionGeneration: Int) async {
    guard let settings = try? await activeCore.call(Modules.Pulse.QuietHours.self, .init()),
      isCurrentConnection(activeCore, connectionGeneration)
    else { return }
    quietHours = settings
  }

  private func handleReminderFired(_ reminder: Reminder) {
    if let index = reminders.firstIndex(where: { $0.id == reminder.id }) {
      reminders[index] = reminder
    } else {
      reminders.insert(reminder, at: 0)
    }
    guard notificationsEnabled else { return }
    let prefix = runtimePaths.channel == .nightly ? "[Nightly] " : ""
    let body = reminder.body.isEmpty ? "到点了，点开回到对话。" : reminder.body
    Self.notifier.post(
      id: "reminder:\(reminder.id)",
      title: prefix + reminder.title,
      body: body,
      conversationId: reminder.conversationId,
      reminderId: reminder.id
    )
  }

  func openReminder(_ reminder: Reminder) {
    dismissReminder(reminder.id)
    if let conversationId = reminder.conversationId {
      reveal(conversationId)
    } else {
      bringForward()
    }
  }

  func dismissReminder(_ id: MindId) {
    reminders.removeAll { $0.id == id && $0.status == .fired }
    guard !design, let core else { return }
    Task { _ = try? await core.call(Modules.Pulse.ReminderDismiss.self, .init(id: id)) }
  }

  func cancelReminder(_ id: MindId) {
    reminders.removeAll { $0.id == id && $0.status == .pending }
    guard !design, let core else { return }
    Task { _ = try? await core.call(Modules.Pulse.ReminderCancel.self, .init(id: id)) }
  }

  func updateQuietHours(_ next: QuietHours) {
    quietHours = next
    guard !design, let core else { return }
    Task {
      if let saved = try? await core.call(Modules.Pulse.QuietHours.self, .init(settings: next)) {
        quietHours = saved
      }
    }
  }

  // MARK: LSP

  /// Active (running) LSP servers relevant to `projectCwd` (or all running servers when unbound).
  func activeLspServers(for projectCwd: String?) -> [LspServerStatus] {
    guard let servers = lsp?.servers else { return [] }
    let running = servers.filter { $0.status == .active && !$0.instances.isEmpty }
    guard let projectCwd, !projectCwd.isEmpty else { return running }
    return running.compactMap { server in
      let matched = server.instances.filter { inst in
        inst.root == projectCwd
          || inst.root.hasPrefix(projectCwd + "/")
          || projectCwd.hasPrefix(inst.root + "/")
      }
      guard !matched.isEmpty else { return nil }
      var copy = server
      copy.instances = matched
      return copy
    }
  }

  func refreshLsp() {
    guard !design, let activeCore = core else { return }
    let generation = fence.connection
    Task { [weak self] in
      await self?.refreshLsp(from: activeCore, connectionGeneration: generation)
    }
  }

  private func refreshLsp(from activeCore: Core, connectionGeneration: Int) async {
    guard let overview = try? await activeCore.call(Modules.Tools.LspStatus.self, .init()),
          isCurrentConnection(activeCore, connectionGeneration)
    else { return }
    lsp = overview
  }

  func toggleLsp(_ id: String, enabled: Bool) {
    guard !design, let activeCore = core else { return }
    let generation = fence.connection
    Task { [weak self] in
      guard let overview = try? await activeCore.call(Modules.Tools.LspToggle.self, .init(id: id, enabled: enabled)),
            let self, self.isCurrentConnection(activeCore, generation)
      else { return }
      self.lsp = overview
    }
  }

  func stopLsp(_ id: String, root: String? = nil) {
    guard !design, let activeCore = core else { return }
    let generation = fence.connection
    Task { [weak self] in
      guard let overview = try? await activeCore.call(Modules.Tools.LspStop.self, .init(id: id, root: root)),
            let self, self.isCurrentConnection(activeCore, generation)
      else { return }
      self.lsp = overview
    }
  }

  func openMain() {
    bringForward()
    clearActiveFinished()
  }

  func clearActiveFinished() {
    if let selection, place == .conversation {
      finished.remove(selection)
    }
  }

  /// Wires the notifications, the global shortcut and the window to this session. Called once the window is up.
  func attachDesktop() {
    Self.notifier.onOpen = { [weak self] target in
      guard let self else { return }
      if let reminderId = target.reminderId { self.dismissReminder(reminderId) }
      if let conversationId = target.conversationId {
        self.reveal(conversationId)
      } else {
        self.openMain()
      }
    }
    hotKey.onPress = { [weak self] in self?.summon() }
    applyHotKey()
  }

  private func applyHotKey() {
    hotKeyTaken = !hotKey.register(hotKeyEnabled ? hotKeyCombo : nil)
  }

  /// The conversation the owner has in front of them now, if any: Wivyn active, its window up, on a conversation.
  private var viewing: ConversationId? {
    guard NSApp.isActive, let window = MainWindow.current, window.isVisible, !window.isMiniaturized, place == .conversation else { return nil }
    return selection
  }

  private func notify(_ notice: Notice) {
    guard noticeGate.admit(notice, enabled: notificationsEnabled, viewing: viewing) else { return }
    let title = conversations.first { $0.conversationId == notice.conversationId }?.title ?? runtimePaths.channel.productName
    let prefix = runtimePaths.channel == .nightly ? "[Nightly] " : ""
    Self.notifier.post(id: notice.eventId, title: prefix + title, body: notice.kind.line, conversationId: notice.conversationId, reminderId: nil)
  }

  /// From a notification: Wivyn in front, on that conversation.
  func reveal(_ conversationId: ConversationId) {
    bringForward()
    if conversations.contains(where: { $0.conversationId == conversationId }) {
      finished.remove(conversationId)
      selection = conversationId
    }
  }

  /// The global shortcut: opens the floating quick-ask panel (default), or brings the main window forward.
  func summon() {
    if hotKeyOpensQuickPanel {
      toggleQuickPanel()
      return
    }
    if MainWindow.composerFocused {
      NSApp.hide(nil)
      return
    }
    bringForward()
    if place != .conversation { place = .conversation }
    focusComposer(attempts: 20)
  }

  func toggleQuickPanel() {
    quickPanel.toggle()
  }

  func showQuickPanel() {
    quickPanel.show()
  }

  /// Sends a message from the floating quick-ask panel without pulling the main window forward unless requested.
  func sendQuick(
    text: String,
    attachments: [ComposerAttachment],
    targetNewConversation: Bool,
    openWindowAfter: Bool
  ) async -> String? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty || !attachments.isEmpty else { return "说点什么或者附张图再发吧。" }

    if design {
      let destinationId: ConversationId
      if targetNewConversation || selection == nil {
        destinationId = UUID().uuidString.lowercased()
        let now = Date().formatted(.iso8601)
        conversations.append(ConversationMetadata(
          conversationId: destinationId,
          title: "新对话",
          createdAt: now,
          updatedAt: now,
          archived: false,
          project: nil
        ))
        selection = destinationId
      } else {
        destinationId = selection!
      }
      playSampleTurn(
        message: trimmed,
        images: attachments.count(where: \.isImage) > 0 ? attachments.count(where: \.isImage) : nil,
        files: attachments.filter { !$0.isImage }.map(\.name).isEmpty ? nil : attachments.filter { !$0.isImage }.map(\.name),
        for: destinationId
      )
      if openWindowAfter { reveal(destinationId) }
      return nil
    }

    guard let activeCore = core, case .running = phase else {
      return "核心当前不可用，请先打开主窗口检查连接。"
    }

    let prepared: PreparedAttachments
    if !attachments.isEmpty {
      let currentModelLabel = conversation.composer.flatMap { comp in
        comp.models.first { $0.id == comp.current && (comp.currentProvider == nil || $0.provider == comp.currentProvider) }?.label
      }
      do {
        prepared = try AttachmentPreparation.prepare(
          attachments,
          projectCwd: targetNewConversation ? nil : activeProject?.cwd,
          imagesSupported: conversation.composer?.images,
          modelLabel: currentModelLabel
        )
      } catch let error as AttachmentPreparationError {
        return error.composerNotice.message
      } catch {
        return "附件准备失败，请重试。"
      }
    } else {
      prepared = PreparedAttachments()
    }

    let connectionGen = fence.connection
    do {
      let destinationId: ConversationId
      let existingActive = selection.flatMap { id in
        conversations.first { $0.conversationId == id && !$0.archived }?.conversationId
      }
      if !targetNewConversation, let existingActive {
        destinationId = existingActive
      } else {
        let newId = UUID().uuidString.lowercased()
        let created = try await activeCore.call(Modules.Conversations.Create.self, .init(conversationId: newId, cwd: nil))
        guard isCurrentConnection(activeCore, connectionGen) else { return "连接已重建，请再试一次。" }
        if !conversations.contains(where: { $0.conversationId == newId }) {
          conversations.append(created)
        }
        destinationId = newId
      }

      let submission = Submission(
        requestId: UUID().uuidString.lowercased(),
        conversationId: destinationId,
        message: trimmed,
        images: prepared.images.isEmpty ? nil : prepared.images,
        files: prepared.files.isEmpty ? nil : prepared.files
      )
      _ = try await activeCore.call(Modules.Conversations.Submit.self, submission)
      guard isCurrentConnection(activeCore, connectionGen) else { return nil }
      working.insert(destinationId)
      if openWindowAfter {
        reveal(destinationId)
      } else if selection == destinationId {
        wakePoll(refreshSnapshot: true)
      }
      return nil
    } catch {
      let code = (error as? CoreError)?.code ?? error.localizedDescription
      if code == "agent_not_configured" {
        return "还没有配置可用模型，请先在设置里配置。"
      }
      return "发送失败（\(code)），内容已保留。"
    }
  }

  private func bringForward() {
    NSApp.unhide(nil)
    NSApp.activate()
    if let window = MainWindow.current {
      if window.isMiniaturized { window.deminiaturize(nil) }
      window.makeKeyAndOrderFront(nil)
    } else {
      openMainWindow?()
    }
  }

  /// A window opened just now has no composer for a moment, so this looks again until it does.
  private func focusComposer(attempts: Int) {
    if let window = MainWindow.current, let input = Self.composer(in: window.contentView) {
      window.makeFirstResponder(input)
      return
    }
    guard attempts > 0 else { return }
    Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(50))
      self?.focusComposer(attempts: attempts - 1)
    }
  }

  private static func composer(in view: NSView?) -> NSView? {
    guard let view else { return nil }
    if view.accessibilityIdentifier() == "composer.input" { return view }
    for child in view.subviews { if let found = composer(in: child) { return found } }
    return nil
  }

  // MARK: Mid-turn Queue & Steer

  @discardableResult func sendSteer(hasAttachments: Bool? = nil) -> Bool {
    guard let conversationId = selection else { return false }
    let currentAttachments = attachments(for: conversationId)
    let includesAttachments = hasAttachments ?? !currentAttachments.isEmpty
    if conversation.turns.contains(where: { $0.status == .pending }) {
      return enqueueWhileBusy(conversationId: conversationId, mode: .steer, hasAttachments: includesAttachments)
    }
    return send(hasAttachments: includesAttachments)
  }

  @discardableResult private func enqueueWhileBusy(
    conversationId: ConversationId,
    mode: QueueMode,
    hasAttachments: Bool
  ) -> Bool {
    let pendingQuotes = quotes(for: conversationId)
    let prefix = formattedQuotePrefix(pendingQuotes)
    let rawText = (prefix + draftText(for: conversationId)).trimmingCharacters(in: .whitespacesAndNewlines)
    let currentAttachments = attachments(for: conversationId)
    guard !rawText.isEmpty || (hasAttachments && !currentAttachments.isEmpty) else { return false }

    if design {
      let item = QueuedInput(
        requestId: UUID().uuidString.lowercased(),
        message: rawText,
        mode: mode,
        images: currentAttachments.count(where: \.isImage) > 0 ? currentAttachments.count(where: \.isImage) : nil,
        files: nil
      )
      conversation.queued.append(item)
      setDraftText("", for: conversationId)
      setAttachments([], for: conversationId)
      draftQuotes.removeValue(forKey: conversationId)
      return true
    }

    guard let activeCore = core, case .running = phase else {
      setComposerNotice(ComposerNotice(message: "核心当前不可用，草稿已保留；重新启动后再发送。", action: .restartCore), for: conversationId)
      return false
    }

    let prepared: PreparedAttachments
    if !currentAttachments.isEmpty {
      let currentModelLabel = conversation.composer.flatMap { comp in
        comp.models.first { $0.id == comp.current && (comp.currentProvider == nil || $0.provider == comp.currentProvider) }?.label
      }
      do {
        prepared = try AttachmentPreparation.prepare(
          currentAttachments,
          projectCwd: activeProject?.cwd,
          imagesSupported: conversation.composer?.images,
          modelLabel: currentModelLabel
        )
      } catch let error as AttachmentPreparationError {
        setComposerNotice(error.composerNotice, for: conversationId)
        return false
      } catch {
        setComposerNotice(ComposerNotice(message: "附件准备失败，草稿已保留。"), for: conversationId)
        return false
      }
    } else {
      prepared = PreparedAttachments()
    }

    let originalDraft = draftText(for: conversationId)
    let originalAttachments = attachments(for: conversationId)
    let originalQuotes = draftQuotes[conversationId] ?? []
    let requestId = UUID().uuidString.lowercased()
    let submission = Submission(
      requestId: requestId,
      conversationId: conversationId,
      message: rawText,
      images: prepared.images.isEmpty ? nil : prepared.images,
      files: prepared.files.isEmpty ? nil : prepared.files,
      mode: mode
    )
    setDraftText("", for: conversationId)
    setAttachments([], for: conversationId)
    draftQuotes.removeValue(forKey: conversationId)
    setComposerNotice(nil, for: conversationId)

    let connectionGen = fence.connection
    Task { [weak self] in
      guard let self else { return }
      do {
        _ = try await activeCore.call(Modules.Conversations.Submit.self, submission)
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        let currentToken = self.fence.token()
        if currentToken.conversationId == conversationId {
          await self.calibrateSnapshot(core: activeCore, token: currentToken)
          self.wakePoll(refreshSnapshot: true)
        }
      } catch {
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        if self.draftText(for: conversationId).isEmpty && self.attachments(for: conversationId).isEmpty {
          self.setDraftText(originalDraft, for: conversationId)
          self.setAttachments(originalAttachments, for: conversationId)
          if !originalQuotes.isEmpty {
            self.draftQuotes[conversationId] = originalQuotes
          }
        }
        let code = (error as? CoreError)?.code ?? error.localizedDescription
        self.setComposerNotice(ComposerNotice(message: "排队发送失败（\(code)）。"), for: conversationId)
      }
    }
    return true
  }

  func dequeue(_ item: QueuedInput) {
    guard let conversationId = selection else { return }
    if design {
      conversation.queued.removeAll { $0.requestId == item.requestId }
      return
    }
    guard let activeCore = core else { return }
    let connectionGen = fence.connection
    Task { [weak self] in
      guard let self else { return }
      _ = try? await activeCore.call(
        Modules.Conversations.Dequeue.self,
        .init(conversationId: conversationId, requestId: item.requestId)
      )
      guard self.isCurrentConnection(activeCore, connectionGen) else { return }
      let currentToken = self.fence.token()
      if currentToken.conversationId == conversationId {
        await self.calibrateSnapshot(core: activeCore, token: currentToken)
      }
    }
  }

  func editQueued(_ item: QueuedInput) {
    guard let conversationId = selection else { return }
    let existing = draftText(for: conversationId).trimmingCharacters(in: .whitespacesAndNewlines)
    let merged = existing.isEmpty ? item.message : "\(item.message)\n\(existing)"
    if design {
      conversation.queued.removeAll { $0.requestId == item.requestId }
      setDraftText(merged, for: conversationId)
      requestComposerFocus()
      return
    }
    guard let activeCore = core else { return }
    let connectionGen = fence.connection
    Task { [weak self] in
      guard let self else { return }
      let outcome = try? await activeCore.call(
        Modules.Conversations.Dequeue.self,
        .init(conversationId: conversationId, requestId: item.requestId)
      )
      guard self.isCurrentConnection(activeCore, connectionGen) else { return }
      if outcome?.outcome == .removed {
        self.setDraftText(merged, for: conversationId)
        self.requestComposerFocus()
      }
      let currentToken = self.fence.token()
      if currentToken.conversationId == conversationId {
        await self.calibrateSnapshot(core: activeCore, token: currentToken)
      }
    }
  }

  func promoteQueuedToSteer(_ item: QueuedInput) {
    guard item.mode != .steer, let conversationId = selection else { return }
    if design {
      if let idx = conversation.queued.firstIndex(where: { $0.requestId == item.requestId }) {
        conversation.queued[idx] = QueuedInput(
          requestId: item.requestId,
          message: item.message,
          mode: .steer,
          images: item.images,
          files: item.files
        )
      }
      return
    }
    guard let activeCore = core else { return }
    let connectionGen = fence.connection
    Task { [weak self] in
      guard let self else { return }
      let outcome = try? await activeCore.call(
        Modules.Conversations.Dequeue.self,
        .init(conversationId: conversationId, requestId: item.requestId)
      )
      guard self.isCurrentConnection(activeCore, connectionGen) else { return }
      if outcome?.outcome == .removed {
        let submission = Submission(
          requestId: UUID().uuidString.lowercased(),
          conversationId: conversationId,
          message: item.message,
          images: nil,
          files: item.files.flatMap { $0.isEmpty ? nil : $0 },
          mode: .steer
        )
        _ = try? await activeCore.call(Modules.Conversations.Submit.self, submission)
      }
      let currentToken = self.fence.token()
      if currentToken.conversationId == conversationId {
        await self.calibrateSnapshot(core: activeCore, token: currentToken)
      }
    }
  }

  // MARK: Quotes & Context-Only Fork

  func quotes(for conversationId: ConversationId?) -> [QuoteDraft] {
    if let conversationId { return draftQuotes[conversationId] ?? [] }
    return fallbackQuotes
  }

  func addQuote(_ text: String, sourceLabel: String? = nil) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    let quote = QuoteDraft(text: String(trimmed.prefix(2000)), sourceLabel: sourceLabel)
    if let conversationId = selection {
      draftQuotes[conversationId, default: []].append(quote)
    } else {
      fallbackQuotes.append(quote)
    }
    requestComposerFocus()
  }

  func removeQuote(_ id: UUID, for conversationId: ConversationId?) {
    if let conversationId {
      draftQuotes[conversationId]?.removeAll { $0.id == id }
      if draftQuotes[conversationId]?.isEmpty == true {
        draftQuotes.removeValue(forKey: conversationId)
      }
    } else {
      fallbackQuotes.removeAll { $0.id == id }
    }
  }

  func requestComposerFocus() {
    composerFocusNonce &+= 1
  }

  func forkConversation(from requestId: String) {
    guard let conversationId = selection else { return }
    guard !conversation.turns.contains(where: { $0.status == .pending }), !isSubmitting(conversationId) else { return }
    if design { return }
    guard let activeCore = core else { return }
    let connectionGen = fence.connection
    Task { [weak self] in
      guard let self else { return }
      do {
        let created = try await activeCore.call(
          Modules.Conversations.Fork.self,
          .init(conversationId: conversationId, requestId: requestId, title: nil, select: true)
        )
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        if !self.conversations.contains(where: { $0.conversationId == created.conversationId }) {
          self.conversations.append(created)
        }
        self.selection = created.conversationId
      } catch {
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        let code = (error as? CoreError)?.code ?? error.localizedDescription
        self.setComposerNotice(ComposerNotice(message: "创建分支对话失败（\(code)）。"), for: conversationId)
      }
    }
  }

  // MARK: Turn Diff Preview & Workspace Git Status

  func openTurnDiff(requestId: String) {
    guard let conversationId = selection else { return }
    let opId = UUID().uuidString.lowercased()
    turnDiffSheet = TurnDiffSheetState(
      conversationId: conversationId,
      requestId: requestId,
      operationId: opId,
      loading: true
    )
    if design {
      turnDiffSheet?.loading = false
      turnDiffSheet?.diff = TurnChangesDiff(
        conversationId: conversationId,
        requestId: requestId,
        hasUnknownEffects: false,
        files: []
      )
      return
    }
    guard let activeCore = core else {
      turnDiffSheet?.loading = false
      turnDiffSheet?.error = "核心暂不可用。"
      return
    }
    let token = fence.token()
    Task { [weak self] in
      guard let self else { return }
      do {
        let diff = try await activeCore.call(
          Modules.Changes.Diff.self,
          .init(conversationId: conversationId, requestId: requestId)
        )
        guard self.isCurrent(activeCore, token), self.turnDiffSheet?.operationId == opId else { return }
        self.turnDiffSheet?.diff = diff
        self.turnDiffSheet?.loading = false
      } catch {
        guard self.isCurrent(activeCore, token), self.turnDiffSheet?.operationId == opId else { return }
        let code = (error as? CoreError)?.code ?? error.localizedDescription
        self.turnDiffSheet?.error = "加载改动详情失败（\(code)）。"
        self.turnDiffSheet?.loading = false
      }
    }
  }

  func closeTurnDiff() {
    turnDiffSheet = nil
  }

  func refreshGitStatus() {
    if design { return }
    guard let activeCore = core else {
      gitStatus = nil
      return
    }
    let targetConversationId = selection
    let targetCwd = activeProject?.cwd
    guard targetConversationId != nil || targetCwd != nil else {
      gitStatus = nil
      return
    }
    let generation = fence.connection
    gitRefreshing = true
    Task { [weak self] in
      guard let self else { return }
      defer {
        if self.fence.acceptsConnection(generation) {
          self.gitRefreshing = false
        }
      }
      let status = try? await activeCore.call(
        Modules.Tools.GitStatus.self,
        .init(conversationId: targetConversationId, cwd: targetCwd)
      )
      guard self.isCurrentConnection(activeCore, generation),
            self.selection == targetConversationId
      else { return }
      self.gitStatus = status
    }
  }
}
