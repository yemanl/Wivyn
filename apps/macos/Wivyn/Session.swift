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

/// What the page shows: a conversation, her mind, schedule, a project's feature map, or settings (which also take the sidebar).
enum Place { case conversation, mind, schedule, featureMap, settings }

/// A destination offered by the `Control + Tab` quick switcher.
enum QuickSwitchTarget: Hashable {
  case conversation(ConversationId)
  case featureMap
}

/// The app's live connection to the core and what the window shows from it.
@MainActor @Observable
final class Session {
  enum Phase { case starting, running, failed(Failure) }

  /// Why there is no core: it never came up, or it was running and went away.
  struct Failure {
    var lost: Bool
    var detail: String
  }

  var phase = Phase.starting
  var readiness: AgentReadiness?
  var conversations: [ConversationMetadata] = []
  var projects: [SidebarProject] = []
  var lastPersonalConversationId: ConversationId?
  var sidebarError: String?
  static var isolatedTest: Bool {
    ProcessInfo.processInfo.environment["WIVYN_ISOLATED_TEST"] == "1"
      || Bundle.main.bundleIdentifier == "app.wivyn.Wivyn.uitest"
  }

  var expandedProjects = Session.isolatedTest ? Set<String>() : Set(UserDefaults.standard.stringArray(forKey: "sidebar.expandedProjects") ?? []) {
    didSet { if !design, !Self.isolatedTest { UserDefaults.standard.set(Array(expandedProjects), forKey: "sidebar.expandedProjects") } }
  }
  /// Pinned conversations, in the owner's order.
  var pins: [ConversationId] = []
  /// Most-recently-used targets (conversations & Feature Map) for `Control + Tab` quick switching.
  var recentSwitchTargets: [QuickSwitchTarget] = []
  /// Conversations with a run going, their own or a subagent's.
  var working: Set<ConversationId> = [] {
    didSet {
      let currentViewing = viewing
      let newlyFinished = oldValue.subtracting(working).filter { $0 != currentViewing }
      if !newlyFinished.isEmpty {
        finished.formUnion(newlyFinished)
      }
      syncDerivedShellState()
    }
  }
  /// Runs that ended while the owner was looking elsewhere, until they open the conversation. The app keeps this
  /// itself, so it does not outlast a launch, and it cannot tell an answer from a failure.
  var finished: Set<ConversationId> = []
  /// Active reminders (fired and pending) owned by the core's pulse module.
  var reminders: [Reminder] = []
  /// Quiet-hours schedule synced with core pulse.
  var quietHours = QuietHours.default
  var conversation = Conversation() {
    didSet { syncDerivedShellState() }
  }
  /// Fine-grained shell flags derived from `conversation`, `submissions`, `interactions`, and `working` with
  /// equality guards so streaming tokens or composer keystrokes never invalidate `ContentView` or `Sidebar`.
  var conversationIsEmpty = true
  var currentTitleActivity = TitleActivity.idle
  var waitingAskForSelection = false
  var submittingConversations: Set<ConversationId> = []
  var place = Place.conversation
  /// The settings section last looked at; settings open there again.
  var section = Session.isolatedTest ? .appearance : (SettingsSection(rawValue: UserDefaults.standard.string(forKey: "settings.section") ?? "") ?? .appearance) {
    didSet { if !design, !Self.isolatedTest { UserDefaults.standard.set(section.rawValue, forKey: "settings.section") } }
  }
  /// Words for the next composer to open with, put there by a page that sends the owner off to ask for something.
  var draft: String?
  @ObservationIgnored private(set) lazy var settings = SettingsStore(session: self)
  @ObservationIgnored private(set) lazy var windowSheet = WindowSheetHost()
  @ObservationIgnored private(set) lazy var mind = MindStore(session: self)
  @ObservationIgnored private(set) lazy var schedule = ScheduleStore()
  @ObservationIgnored private(set) lazy var featureMap = FeatureMapStore(session: self)
  @ObservationIgnored private(set) lazy var bookmarks = WivynBookmarkStore(channel: runtimePaths.channel)
  /// Latest qualitative emotional tone read from `emotion.thread`, used to tint optical chrome without raw figures.
  var latestMoodTone: MindDay.Tone?
  /// Top open concern summary refreshed quietly for QuickPanel's ambient whisper strip.
  var ambientConcernSummary: String?
  /// The `presenceComposedAt` value already acknowledged when the owner visited MindPage.
  var acknowledgedWakeBeaconAt: String?
  /// True when Wivyn recently woke up with a fresh presence line the owner hasn't seen yet.
  var hasUnseenWakeBeacon: Bool {
    guard AtmospherePreferences.shared.moodOpticsEnabled,
          presence != nil,
          let composedAt = presenceComposedAt,
          place != .mind
    else { return false }
    return acknowledgedWakeBeaconAt != composedAt
  }
  /// Qualitative optical expression derived from real mind state and time of day.
  var moodOptics: MoodOpticsProfile {
    guard AtmospherePreferences.shared.moodOpticsEnabled else { return .neutral }
    let tone = latestMoodTone ?? mind.days.first?.tone
    return MoodOpticsProfile.resolve(tone: tone, state: mind.state)
  }
  /// Live LSP language-server overview (built-in + custom `lsp.json`, plus active instances).
  var lsp: LspOverview?
  /// Current workspace Git status for the active project (pulled on demand and after turns).
  var gitStatus: GitStatus?
  var gitRefreshing = false
  /// Quoted excerpts queued above the composer input, per conversation (or draft).
  var draftQuotes: [ConversationId: [QuoteDraft]] = [:]
  var fallbackQuotes: [QuoteDraft] = []
  /// Bumped whenever an action (quote, edit queued, git quick prompt) asks the composer to take focus.
  var composerFocusNonce = 0
  /// What she woke up wanting to say, shown once on a new conversation's page; nothing when she has nothing to say.
  var presence: String?
  /// When that line was composed, which is what the core is told back once the owner has seen it.
  /// Observable so the sidebar wake beacon and QuickPanel whisper react immediately when acknowledged.
  var presenceComposedAt: String?
  var selection: ConversationId? {
    didSet {
      // Choosing a conversation leaves settings, also when it is the one already open.
      if place != .conversation { place = .conversation }
      if let oldValue, oldValue != selection, conversation.loaded, !design {
        cacheConversation(conversation, for: oldValue)
      }
      if let selection {
        if finished.contains(selection) { finished.remove(selection) }
        rememberPersonalSelection(selection)
        recordSwitchVisit(.conversation(selection))
      }
      syncDerivedShellState()
      guard selection != oldValue else { return }
      if selection != exploring { exploring = nil }
      if selection != focus?.conversationId { focus = nil }
      if !isViewingPersonalConversation { wivynMindDrillIn = false }
      rewindSheet = nil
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
  /// The sidebar's search, expansion state, owner dock overlay, and the row being renamed.
  var searching = false
  var query = ""
  var searchFocusNonce = 0
  var searchHighlightIndex = 0
  var expandedShowAllProjects: Set<String> = []
  var expandedOtherConversations = false
  var expandedShowAllOther = false
  var ownerDockExpanded = UserDefaults.standard.bool(forKey: "dockExpanded")
  var renaming: ConversationId?
  var rewindSheet: RewindSheetState?
  var core: Core?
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
  var hotKeyTaken = false
  var sidebarDocked = !Session.remembers || UserDefaults.standard.object(forKey: "sidebar.docked") as? Bool ?? true {
    didSet { if Self.remembers { UserDefaults.standard.set(sidebarDocked, forKey: "sidebar.docked") } }
  }
  var wivynRightSidebarOpen = !Session.remembers || UserDefaults.standard.object(forKey: "wivyn.rightSidebarOpen") as? Bool ?? true {
    didSet { if Self.remembers { UserDefaults.standard.set(wivynRightSidebarOpen, forKey: "wivyn.rightSidebarOpen") } }
  }
  var wivynMindDrillIn = false
  /// Opens a new main window after the owner closed the last one; set by the window, which has SwiftUI's action.
  @ObservationIgnored var openMainWindow: (() -> Void)?
  @ObservationIgnored let hotKey = GlobalHotKey()
  @ObservationIgnored var noticeGate = NoticeGate()
  @ObservationIgnored lazy var quickPanel = QuickPanelController(session: self)
  let runtimePaths = CoreCommand.runtimePaths()

  let supervisor: CoreSupervisor
  @ObservationIgnored var fence = SessionGenerationFence()

  init() {
    self.supervisor = CoreSupervisor(asyncCommand: { await CoreCommand.make() })
  }
  @ObservationIgnored var lifecycleTask: Task<Void, Never>?
  @ObservationIgnored var hadConnectedCore = false
  var creatingConversation = false
  @ObservationIgnored var arriving: Task<Void, Never>?
  @ObservationIgnored var subscriptionTask: Task<Void, Never>?
  @ObservationIgnored var activeStream: (core: Core, streamId: String)?
  @ObservationIgnored var transcriptState = TranscriptState()
  /// Bounded stale-while-revalidate snapshot cache so switching back to recent conversations renders in <0.1ms.
  @ObservationIgnored var conversationCache: [ConversationId: Conversation] = [:]
  @ObservationIgnored var conversationCacheOrder: [ConversationId] = []
  @ObservationIgnored var deferredConversationUpdate: Conversation?
  @ObservationIgnored var scrollFlushObserverId: UUID?
  var justSentRequestId: String?
  var submissions: [ConversationId: ConversationSubmissionState] = [:] {
    didSet { syncDerivedShellState() }
  }
  var fallbackSubmission = ConversationSubmissionState()
  var interactions: [ConversationId: ConversationInteractionState] = [:] {
    didSet { syncDerivedShellState() }
  }
  var attachmentDrafts: [ConversationId: [Attachment]] = [:]
  var fallbackAttachments: [Attachment] = []
  var draftProject: ConversationProject?
  var draftModel: (id: String, provider: String)?
  var draftThinking: ThinkingLevel?
  var draftPlanMode = false
  @ObservationIgnored var thinkingClock = 0
  @ObservationIgnored var pendingThinking: [ConversationId: (seq: Int, level: ThinkingLevel)] = [:]
  @ObservationIgnored var pollWaiter: (id: UUID, continuation: CheckedContinuation<Void, Never>)?
  @ObservationIgnored var pendingPollWake = false
  @ObservationIgnored var needsSnapshotRefresh = false
  @ObservationIgnored var needsStateRefresh = false
  @ObservationIgnored var restarted = false
  @ObservationIgnored var lastRefreshedFeatureMapCwds: [String]?

  var selected: ConversationMetadata? { conversations.first { $0.conversationId == selection } }
  var activeProject: ConversationProject? { selection != nil ? selected?.project : draftProject }
  var activeProjectCwd: String? { activeProject?.cwd ?? projects.first?.cwd }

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

  func startDesign(generation: Int) async {
    conversations = DesignFixtures.conversations
    projects = DesignFixtures.projects
    pins = DesignFixtures.pins
    working = DesignFixtures.working
    finished = DesignFixtures.finished
    if expandedProjects.isEmpty, let first = projects.first?.cwd { expandedProjects.insert(first) }
    let samplePresence = UserDefaults.standard.string(forKey: "presence") == "none" ? nil : DesignFixtures.mind.presence
    hear(text: samplePresence, composedAt: samplePresence == nil ? nil : "design-presence-1")
    mind.load()
    schedule.loadDesignSample(DesignFixtures.scheduleOverview())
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
      if !restarted, UserDefaults.standard.bool(forKey: "quickPanel") {
        Task { @MainActor in
          try? await Task.sleep(for: .milliseconds(350))
          self.showQuickPanel()
        }
      }
    }
  }

  func connectCore(generation: Int) async {
    var candidate: Core?
    do {
      guard let spawned = try await supervisor.openNext(
        generation: generation,
        isCurrent: { self.fence.acceptsConnection($0) }
      ) else { return }
      candidate = spawned
      self.core = spawned
      conversationCache.removeAll(keepingCapacity: true)
      conversationCacheOrder.removeAll(keepingCapacity: true)
      async let readinessCall = spawned.call(Modules.Models.Readiness.self)
      async let reloadCall = reload(from: spawned, connectionGeneration: generation)
      let (latestReadiness, persistedSelection) = try await (readinessCall, reloadCall)
      guard isCurrentConnection(spawned, generation) else { return }
      readiness = latestReadiness
      hadConnectedCore = true
      Task { [weak self] in
        guard let self else { return }
        async let p: Void = self.refreshPresence(from: spawned, connectionGeneration: generation)
        async let r: Void = self.refreshReminders(from: spawned, connectionGeneration: generation)
        async let q: Void = self.refreshQuietHours(from: spawned, connectionGeneration: generation)
        async let l: Void = self.refreshLsp(from: spawned, connectionGeneration: generation)
        async let m: Void = self.refreshAmbientMind(from: spawned, connectionGeneration: generation)
        _ = await (p, r, q, l, m)
      }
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
      schedule.attach(core: spawned)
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

  func handleUnexpectedDisconnect(detail: String) {
    creatingConversation = false
    schedule.detach()
    releaseSubscription(detachFrom: nil)
    working.removeAll()
    transcriptState.clearActivity()
    transcriptState.cancelLoadingOlder()
    conversation.items = transcriptState.items
    conversation.isLoadingOlder = false
    phase = .failed(.init(lost: true, detail: detail))
  }

  func handleCoreEvent(_ event: Core.RawEvent, from core: Core, connectionGeneration: Int) async {
    guard let decoded = CoreEvent.decode(from: event) else { return }
    switch decoded {
    case .notificationPosted(let notice):
      notify(notice)
    case .presenceUpdated(let text, let composedAt):
      hear(text: text, composedAt: composedAt)
      Task { [weak self] in
        await self?.refreshAmbientMind(from: core, connectionGeneration: connectionGeneration)
      }
    case .reminderFired(let reminder):
      handleReminderFired(reminder)
    case .mcpChanged:
      settings.refreshMcpServers()
    case .mindChanged(let area):
      switch area {
      case .memory:
        mind.memoryChanged()
      case .pulse:
        mind.pulseChanged()
        await refreshReminders(from: core, connectionGeneration: connectionGeneration)
        await refreshQuietHours(from: core, connectionGeneration: connectionGeneration)
      case .emotion, .self:
        mind.threadChanged()
        Task { [weak self] in
          await self?.refreshAmbientMind(from: core, connectionGeneration: connectionGeneration)
        }
      }
    case .conversationChanged(let conversationId):
      _ = try? await reload(from: core, connectionGeneration: connectionGeneration)
      if conversationId == selection, isCurrentConnection(core, connectionGeneration) {
        wakePoll(refreshSnapshot: true)
      }
    case .projectsChanged:
      _ = try? await reload(from: core, connectionGeneration: connectionGeneration)
    case .todoChanged(let conversationId):
      guard conversationId == selection else { return }
      needsStateRefresh = true
      let token = fence.token()
      if let todos = try? await core.call(Modules.Todo.Read.self, .init(conversationId: conversationId)),
        isCurrent(core, token)
      {
        updateConversation { if $0.todos != todos.todos { $0.todos = todos.todos } }
      }
      wakePoll(refreshSnapshot: false)
    case .processesChanged(let conversationId):
      if conversationId == selection {
        await refreshProcesses(conversationId, from: core)
      }
    case .processOutput(let conversationId, let processId):
      if conversationId == selection, watchingProcesses {
        await readProcessOutput(processId, in: conversationId, from: core)
      }
    case .lspChanged(let overview):
      lsp = overview
    case .changesChanged(let conversationId):
      guard conversationId == selection else { return }
      needsStateRefresh = true
      let token = fence.token()
      if let list = try? await core.call(Modules.Changes.List.self, .init(conversationId: conversationId)),
        isCurrent(core, token)
      {
        let mapped = Dictionary(uniqueKeysWithValues: list.turns.map { ($0.requestId, $0) })
        updateConversation { if $0.turnChanges != mapped { $0.turnChanges = mapped } }
      }
      wakePoll(refreshSnapshot: false)
    case .planChanged(let conversationId):
      guard conversationId == selection else { return }
      needsStateRefresh = true
      let token = fence.token()
      if let plan = try? await core.call(Modules.Plan.Read.self, .init(conversationId: conversationId)),
        isCurrent(core, token)
      {
        updateConversation { if $0.plan != plan { $0.plan = plan } }
        let current = deferredConversationUpdate ?? conversation
        interactions[conversationId, default: .init()].reconcile(
          items: current.items,
          turns: current.turns,
          plan: plan
        )
      }
      wakePoll(refreshSnapshot: false)
    }
  }

  /// The turn a memory's evidence leads back to, which the transcript scrolls to and marks once it is loaded.
  var focus: (conversationId: ConversationId, requestId: String)?
  /// The exploration open now, which the owner reads but cannot write in, rewind or fork.
  var exploring: ConversationId?
  /// What the processes panel shows of each process's output: its latest characters, and where to read on from.
  struct ProcessTail: Equatable {
    var text = ""
    var next = 0
    static let keep = 6_000
  }
  var processTails: [String: ProcessTail] = [:]
  /// The processes panel is open, so new output is read as it comes.
  var watchingProcesses = false
}
