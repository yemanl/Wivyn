import Foundation
import Observation
import WivynKit

/// What one conversation shows: its items, how each turn stands, Wivyn's task list and whether it plans first.
struct Conversation {
  var items: [TranscriptItem] = []
  var turns: [Turn] = []
  var todos: [Todo] = []
  var plan: PlanState?
  /// What the composer offers: the models, the one this conversation uses and how full its context is.
  var composer: ComposerValue?
  /// The Skills a message can ask for with `/name`.
  var skills: [FileSkill] = []
}

/// What the page shows: a conversation, the memory page, or settings, which also take the sidebar.
enum Place { case conversation, memory, settings }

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
  var expandedProjects = Set(UserDefaults.standard.stringArray(forKey: "sidebar.expandedProjects") ?? []) {
    didSet { if !design { UserDefaults.standard.set(Array(expandedProjects), forKey: "sidebar.expandedProjects") } }
  }
  /// Pinned conversations, in the owner's order.
  private(set) var pins: [ConversationId] = []
  /// Conversations with a run going, their own or a subagent's.
  private(set) var working: Set<ConversationId> = [] {
    didSet { finished.formUnion(oldValue.subtracting(working).filter { $0 != selection }) }
  }
  /// Runs that ended while the owner was looking elsewhere, until they open the conversation. The app keeps this
  /// itself, so it does not outlast a launch, and it cannot tell an answer from a failure.
  private(set) var finished: Set<ConversationId> = []
  private(set) var conversation = Conversation()
  private(set) var place = Place.conversation
  /// The settings section last looked at; settings open there again.
  var section = SettingsSection(rawValue: UserDefaults.standard.string(forKey: "settings.section") ?? "") ?? .appearance {
    didSet { if !design { UserDefaults.standard.set(section.rawValue, forKey: "settings.section") } }
  }
  /// Words for the next composer to open with, put there by a page that sends the owner off to ask for something.
  var draft: String?
  @ObservationIgnored private(set) lazy var settings = SettingsStore(session: self)
  @ObservationIgnored private(set) lazy var memory = MemoryStore(session: self)
  var selection: ConversationId? {
    didSet {
      // Choosing a conversation leaves memory or settings, also when it is the one already open.
      place = .conversation
      guard selection != oldValue else { return }
      if let selection {
        finished.remove(selection)
        consumePendingDraft(into: selection)
      }
      beginConversationSubscription()
      // The core keeps the selection, so the app opens where the owner left it.
      if let selection, let core {
        Task { try? await core.call(Modules.Conversations.Select.self, .init(conversationId: selection)) }
      }
    }
  }
  /// The sidebar's search and the row being renamed, here so the menu bar's commands reach them.
  var searching = false
  var query = ""
  var renaming: ConversationId?
  private(set) var core: Core?
  /// Sample data instead of a core: `-design YES`.
  let design = UserDefaults.standard.bool(forKey: "design")

  private var arriving: Task<Void, Never>?
  private var subscriptionTask: Task<Void, Never>?
  private var activeStream: (core: Core, streamId: String)?
  private var transcriptGeneration = 0
  private var transcriptState = TranscriptState()
  private var submissions: [ConversationId: ConversationSubmissionState] = [:]
  private var fallbackSubmission = ConversationSubmissionState()
  private var pollWaiter: (id: UUID, continuation: CheckedContinuation<Void, Never>)?
  private var pendingPollWake = false
  private var needsSnapshotRefresh = false
  private var restarted = false

  var selected: ConversationMetadata? { conversations.first { $0.conversationId == selection } }

  func start() async {
    if design {
      conversations = DesignFixtures.conversations
      projects = DesignFixtures.projects
      pins = DesignFixtures.pins
      working = DesignFixtures.working
      finished = DesignFixtures.finished
      // The background sample ends after a while, so the bud can be watched opening.
      Task {
        try? await Task.sleep(for: .seconds(10))
        working.remove(DesignFixtures.conversations[5].conversationId)
      }
      // `-conversation 3` opens on another sample, for looking at one screen directly.
      selection = conversations[min(UserDefaults.standard.integer(forKey: "conversation"), conversations.count - 1)].conversationId
      // `-page new|starting|failed|lost` opens on a page that has no transcript; a restart from there comes up.
      switch restarted ? nil : UserDefaults.standard.string(forKey: "page") {
      // `-page settings -section models|skills|mcp|web` and `-page memory` open on a second-level page.
      case "settings":
        phase = .running
        openSettings(UserDefaults.standard.string(forKey: "section").flatMap(SettingsSection.init(rawValue:)))
      case "memory":
        phase = .running
        openMemory()
      case "starting": return
      case "failed": phase = .failed(.init(lost: false, detail: "The file “node” doesn’t exist."))
      case "lost": phase = .failed(.init(lost: true, detail: "core_exited"))
      case "new":
        phase = .running
        newConversation()
      default:
        if restarted { try? await Task.sleep(for: .seconds(2.4)) }
        phase = .running
      }
      return
    }
    guard core == nil else { return }
    do {
      let core = try Core(CoreCommand.development())
      self.core = core
      readiness = try await core.call(Modules.Models.Readiness.self)
      let restoredSelection = try await reload(from: core) ?? conversations.first(where: { !$0.archived })?.conversationId
      if selection == restoredSelection {
        beginConversationSubscription()
      } else {
        selection = restoredSelection
      }
      phase = .running
      for await event in core.events() {
        guard self.core === core else { break }
        await handleCoreEvent(event, from: core)
      }
      // A core that was replaced on purpose ends its events too; only the current one going away is a loss.
      if self.core === core {
        releaseSubscription(detachFrom: nil)
        phase = .failed(.init(lost: true, detail: "core_exited"))
      }
    } catch {
      releaseSubscription(detachFrom: nil)
      phase = .failed(.init(lost: readiness != nil, detail: (error as? CoreError)?.code ?? error.localizedDescription))
    }
  }

  private func handleCoreEvent(_ event: Core.RawEvent, from core: Core) async {
    if event.module == "conversations", ["changed", "projectsChanged"].contains(event.event) {
      _ = try? await reload(from: core)
      if let payload = event.decode(Modules.Conversations.ChangedEvent.self),
        payload.conversationId == selection
      {
        wakePoll(refreshSnapshot: true)
      }
      return
    }
    if let payload = event.decode(Modules.Todo.ChangedEvent.self),
      payload.conversationId == selection
    {
      let generation = transcriptGeneration
      if let todos = try? await core.call(Modules.Todo.Read.self, .init(conversationId: payload.conversationId)),
        isCurrent(core, payload.conversationId, generation)
      {
        conversation.todos = todos.todos
      }
      return
    }
    if let payload = event.decode(Modules.Plan.ChangedEvent.self),
      payload.conversationId == selection
    {
      let generation = transcriptGeneration
      if let plan = try? await core.call(Modules.Plan.Read.self, .init(conversationId: payload.conversationId)),
        isCurrent(core, payload.conversationId, generation)
      {
        conversation.plan = plan
      }
    }
  }

  // MARK: Places

  func openSettings(_ section: SettingsSection? = nil) {
    if let section { self.section = section }
    place = .settings
    settings.load()
  }

  func openMemory(project: String? = nil) {
    place = .memory
    memory.load(project: project)
  }

  func back() { place = .conversation }

  /// Starts the core again: after it failed, or because a setting it reads only at startup changed. Conversations
  /// live in the core's database, so nothing is lost by it.
  func restart() {
    phase = .starting
    restarted = true
    readiness = nil
    let old = core
    core = nil
    releaseSubscription(detachFrom: old)
    Task {
      await old?.close()
      await start()
    }
  }

  func refreshModels() async {
    guard !design, let activeCore = core else { return }
    let latestReadiness = try? await activeCore.call(Modules.Models.Readiness.self)
    guard self.core === activeCore else { return }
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
      let generation = transcriptGeneration
      if let composer = try? await activeCore.call(Modules.Models.Composer.self, .init(conversationId: conversationId)),
        isCurrent(activeCore, conversationId, generation)
      {
        conversation.composer = composer
      }
    }
  }

  @discardableResult private func reload(from targetCore: Core? = nil) async throws -> ConversationId? {
    guard let activeCore = targetCore ?? core else { return nil }
    let list = try await activeCore.call(Modules.Conversations.List.self)
    let latestPins = (try? await activeCore.call(Modules.Pins.Read.self))?.conversationIds
    guard self.core === activeCore else { return nil }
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
    // Already on a blank conversation for this folder: another would only add an empty row. The core names a new
    // conversation "Conversation" until its first message; the sample data says 新对话.
    if let selected, ["Conversation", "新对话"].contains(selected.title), selected.project?.cwd == cwd,
      conversation.turns.isEmpty, conversation.items.isEmpty
    {
      if let initialDraft { setDraftText(initialDraft, for: selected.conversationId) }
      return
    }
    let id = UUID().uuidString.lowercased()
    if let initialDraft {
      submissions[id, default: .init()].setDraftText(initialDraft)
    }
    if design {
      let now = Date().formatted(.iso8601)
      conversations.append(ConversationMetadata(conversationId: id, title: "新对话", createdAt: now, updatedAt: now, archived: false, project: cwd.map { ConversationProject(cwd: $0, branch: nil) }))
      selection = id
      return
    }
    guard let activeCore = core else {
      if let initialDraft { draft = initialDraft }
      return
    }
    Task {
      do {
        let created = try await activeCore.call(Modules.Conversations.Create.self, .init(conversationId: id, cwd: cwd))
        guard self.core === activeCore else { return }
        if !conversations.contains(where: { $0.conversationId == id }) { conversations.append(created) }
        selection = id
      } catch {
        projectError(error)
      }
    }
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

  /// Conversations with a run going, newest first.
  var workingConversations: [ConversationMetadata] {
    conversations.filter { working.contains($0.conversationId) }.sorted { $0.updatedAt > $1.updatedAt }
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
    Task {
      do {
        let updated = try await activeCore.call(Modules.Conversations.Project.self, change)
        guard self.core === activeCore else { return }
        projects = updated
        if case .add = change, let added = projects.first(where: { $0.cwd == URL(filePath: change.cwd).resolvingSymlinksInPath().path }) {
          expandedProjects.insert(added.cwd)
        }
      } catch { projectError(error) }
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
    Task {
      if let result = try? await activeCore.call(Modules.Pins.Set.self, .init(conversationId: id, pinned: pinned)), self.core === activeCore {
        pins = result.conversationIds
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
  }

  /// The row changes at once; the core's reply, or its changed event, has the last word.
  private func update(_ change: ConversationUpdate) {
    guard !design, let activeCore = core else { return }
    Task {
      if (try? await activeCore.call(Modules.Conversations.Update.self, change)) == nil, self.core === activeCore {
        _ = try? await reload(from: activeCore)
      }
    }
  }

  // MARK: Live conversation subscription & snapshot calibration

  private func isCurrent(_ targetCore: Core, _ conversationId: ConversationId, _ generation: Int) -> Bool {
    self.core === targetCore && self.selection == conversationId && self.transcriptGeneration == generation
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
    if let stream = activeStream {
      activeStream = nil
      let targetCore = fallbackCore ?? stream.core
      let streamId = stream.streamId
      Task { try? await targetCore.call(Modules.Activity.Detach.self, .init(streamId: streamId)) }
    }
  }

  private func beginConversationSubscription() {
    transcriptGeneration += 1
    let generation = transcriptGeneration
    releaseSubscription(detachFrom: nil)
    transcriptState = TranscriptState()
    guard let conversationId = selection else {
      conversation = Conversation()
      return
    }
    if design {
      loadDesignTranscript(for: conversationId, generation: generation)
      return
    }
    conversation = Conversation()
    guard let activeCore = core else { return }
    subscriptionTask = Task { [weak self] in
      await self?.runLiveConversation(core: activeCore, conversationId: conversationId, generation: generation)
    }
  }

  private func loadDesignTranscript(for conversationId: ConversationId, generation: Int) {
    let index = conversations.firstIndex { $0.conversationId == conversationId } ?? 0
    let sample = DesignFixtures.sample(index)
    let dress = { (frame: Conversation) in
      var frame = frame
      frame.composer = DesignFixtures.composer(index)
      frame.skills = DesignFixtures.skills
      return frame
    }
    conversation = dress(sample.first)
    if let script = sample.script {
      arriving = Task { [weak self] in
        for await frame in script where !Task.isCancelled {
          guard let self, self.selection == conversationId, self.transcriptGeneration == generation else { break }
          self.conversation = dress(frame)
        }
      }
    }
  }

  private func runLiveConversation(core activeCore: Core, conversationId: ConversationId, generation: Int) async {
    let snapshot = try? await activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
    let todos = try? await activeCore.call(Modules.Todo.Read.self, .init(conversationId: conversationId))
    let plan = try? await activeCore.call(Modules.Plan.Read.self, .init(conversationId: conversationId))
    let composer = try? await activeCore.call(Modules.Models.Composer.self, .init(conversationId: conversationId))
    let skills = try? await activeCore.call(Modules.Skills.List.self, .init(conversationId: conversationId))
    guard !Task.isCancelled, isCurrent(activeCore, conversationId, generation) else { return }

    if let snapshot {
      transcriptState.apply(snapshot: snapshot)
      submissions[conversationId, default: .init()].reconcile(turns: snapshot.turns)
    }
    conversation = Conversation(
      items: transcriptState.items,
      turns: transcriptState.turns,
      todos: todos?.todos ?? [],
      plan: plan,
      composer: composer,
      skills: skills ?? []
    )

    while !Task.isCancelled, isCurrent(activeCore, conversationId, generation) {
      do {
        let attached = try await activeCore.call(Modules.Activity.Attach.self, .init(conversationId: conversationId))
        guard !Task.isCancelled, isCurrent(activeCore, conversationId, generation) else {
          _ = try? await activeCore.call(Modules.Activity.Detach.self, .init(streamId: attached.streamId))
          return
        }
        activeStream = (activeCore, attached.streamId)
        var tracker = ActivityStreamTracker(conversationId: conversationId, streamId: attached.streamId)

        while !Task.isCancelled, isCurrent(activeCore, conversationId, generation) {
          let events = try await activeCore.call(Modules.Activity.Poll.self, .init(streamId: attached.streamId))
          guard !Task.isCancelled, isCurrent(activeCore, conversationId, generation) else { break }

          switch tracker.apply(events) {
          case .unchanged:
            if needsSnapshotRefresh {
              needsSnapshotRefresh = false
              await calibrateSnapshot(core: activeCore, conversationId: conversationId, generation: generation)
            }
          case .updated(let projection):
            needsSnapshotRefresh = false
            transcriptState.apply(activity: projection)
            conversation.items = transcriptState.items
            await calibrateSnapshot(core: activeCore, conversationId: conversationId, generation: generation)
          case .resyncRequired:
            needsSnapshotRefresh = false
            activeStream = nil
            _ = try? await activeCore.call(Modules.Activity.Detach.self, .init(streamId: attached.streamId))
            transcriptState.clearActivity()
            await calibrateSnapshot(core: activeCore, conversationId: conversationId, generation: generation)
            break
          }

          guard activeStream?.streamId == attached.streamId else { break }
          if events.count >= 8 { continue }
          await waitForNextPoll(transcriptState.isWorking ? .milliseconds(60) : .milliseconds(250))
        }
      } catch {
        guard !Task.isCancelled, isCurrent(activeCore, conversationId, generation) else { return }
        let code = (error as? CoreError)?.code
        if code == "core_exited" || code == "unknown_conversation" { return }
        if let stream = activeStream {
          activeStream = nil
          if code != "unknown_stream" {
            _ = try? await activeCore.call(Modules.Activity.Detach.self, .init(streamId: stream.streamId))
          }
        }
        transcriptState.clearActivity()
        await calibrateSnapshot(core: activeCore, conversationId: conversationId, generation: generation)
        await waitForNextPoll(.milliseconds(250))
      }
    }
  }

  private func calibrateSnapshot(core activeCore: Core, conversationId: ConversationId, generation: Int) async {
    let wasWorking = transcriptState.isWorking
    guard let snapshot = try? await activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId)),
      isCurrent(activeCore, conversationId, generation)
    else { return }

    transcriptState.apply(snapshot: snapshot)
    submissions[conversationId, default: .init()].reconcile(turns: snapshot.turns)
    conversation.turns = transcriptState.turns
    conversation.items = transcriptState.items

    if wasWorking, !transcriptState.isWorking {
      let composer = try? await activeCore.call(Modules.Models.Composer.self, .init(conversationId: conversationId))
      let todos = try? await activeCore.call(Modules.Todo.Read.self, .init(conversationId: conversationId))
      let plan = try? await activeCore.call(Modules.Plan.Read.self, .init(conversationId: conversationId))
      let latestReadiness = try? await activeCore.call(Modules.Models.Readiness.self)
      guard isCurrent(activeCore, conversationId, generation) else { return }
      if let composer { conversation.composer = composer }
      if let todos { conversation.todos = todos.todos }
      conversation.plan = plan
      if let latestReadiness { readiness = latestReadiness }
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
    guard let id else { return fallbackSubmission.isSubmitting }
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
      send()
    case .restartCore:
      restart()
    }
  }

  /// Files of the conversation's project for an `@` mention, best match first.
  func files(_ query: String) async -> [String] {
    guard let selection, selected?.project != nil else { return [] }
    if design { return DesignFixtures.files.filter { query.isEmpty || $0.localizedCaseInsensitiveContains(query) } }
    return (try? await core?.call(Modules.Tools.Files.self, .init(conversationId: selection, query: query)))?.files ?? []
  }

  func choose(_ model: ComposerModel) {
    if design {
      conversation.composer?.current = model.id
      conversation.composer?.currentProvider = model.provider
      return
    }
    guard let activeCore = core, let conversationId = selection else { return }
    let generation = transcriptGeneration
    Task {
      if let composer = try? await activeCore.call(Modules.Models.Choose.self, .init(conversationId: conversationId, modelId: model.id, provider: model.provider)),
        isCurrent(activeCore, conversationId, generation)
      {
        conversation.composer = composer
      }
    }
  }

  @discardableResult func send(hasAttachments: Bool = false) -> Bool {
    let targetId = selection
    if design {
      let text = draftText(for: targetId).trimmingCharacters(in: .whitespacesAndNewlines)
      guard !text.isEmpty || hasAttachments else { return false }
      setDraftText("", for: targetId)
      setComposerNotice(nil, for: targetId)
      playSampleTurn(message: text.isEmpty ? "（附件）" : text, for: targetId)
      return true
    }

    guard let conversationId = targetId else { return false }
    if hasAttachments {
      submissions[conversationId, default: .init()].notice = ComposerNotice(message: "附件发送将在下一步接入，请先移除附件后再发送文字。")
      return false
    }
    guard !conversation.turns.contains(where: { $0.status == .pending }) else { return false }
    guard let activeCore = core, case .running = phase else {
      submissions[conversationId, default: .init()].notice = ComposerNotice(
        message: "核心当前不可用，草稿已保留；重新启动后再发送。",
        action: .restartCore
      )
      return false
    }
    guard let attempt = submissions[conversationId, default: .init()].beginSend(conversationId: conversationId) else {
      return false
    }
    Task { await submitAttempt(attempt, on: activeCore) }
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
      playSampleTurn(message: targetTurn?.message ?? fallbackMessage, for: conversationId)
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
      message: turn.message
    ) else { return }
    Task { await submitAttempt(attempt, on: activeCore) }
  }

  private func playSampleTurn(message: String, for conversationId: ConversationId?) {
    arriving?.cancel()
    let request = UUID().uuidString.lowercased()
    let seq = (conversation.items.last?.seq ?? 0) + 1
    let generation = transcriptGeneration
    conversation.items.append(.message(.init(seq: seq, requestId: request, live: false, role: .owner, text: message)))
    conversation.turns.append(Turn(requestId: request, message: message, status: .pending))
    arriving = Task { [weak self] in
      try? await Task.sleep(for: .seconds(4))
      guard !Task.isCancelled, let self, self.selection == conversationId, self.transcriptGeneration == generation,
        let turn = self.conversation.turns.lastIndex(where: { $0.requestId == request })
      else { return }
      self.conversation.items.append(.message(.init(seq: seq + 1, requestId: request, live: false, role: .wivyn, text: "样张里没有模型，这句只是让这一轮有个收尾。")))
      self.conversation.turns[turn].status = .answered
    }
  }

  private func submitAttempt(_ attempt: PendingSubmission, on activeCore: Core) async {
    let conversationId = attempt.conversationId
    let generation = transcriptGeneration
    do {
      _ = try await activeCore.call(Modules.Conversations.Submit.self, attempt.submission)
      submissions[conversationId, default: .init()].confirmAdmission(attempt)
      if self.core === activeCore {
        working.insert(conversationId)
        if selection == conversationId {
          await calibrateSnapshot(core: activeCore, conversationId: conversationId, generation: generation)
          wakePoll(refreshSnapshot: true)
        }
      }
    } catch {
      let code = (error as? CoreError)?.code ?? error.localizedDescription
      if ConversationSubmissionState.isUncertainSubmitError(code) {
        if self.core === activeCore,
          let snapshot = try? await activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId)),
          snapshot.turns.contains(where: { $0.requestId == attempt.requestId })
        {
          submissions[conversationId, default: .init()].confirmAdmission(attempt)
          if isCurrent(activeCore, conversationId, generation) {
            transcriptState.apply(snapshot: snapshot)
            conversation.turns = transcriptState.turns
            conversation.items = transcriptState.items
            wakePoll(refreshSnapshot: true)
          }
          return
        }
        let lost = code == "core_exited" || self.core !== activeCore
        submissions[conversationId, default: .init()].markUncertain(attempt, coreLost: lost)
      } else {
        if code == "agent_not_configured", self.core === activeCore {
          readiness = (try? await activeCore.call(Modules.Models.Readiness.self)) ?? readiness
        }
        let currentReadiness = self.core === activeCore ? readiness : nil
        submissions[conversationId, default: .init()].refuse(attempt, code: code, readiness: currentReadiness)
      }
    }
  }

  func stop() {
    if design {
      guard let turn = conversation.turns.lastIndex(where: { $0.status == .pending }) else { return }
      arriving?.cancel()
      conversation.turns[turn].status = .cancelled
      return
    }
    guard let conversationId = selection,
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
    let generation = transcriptGeneration
    Task {
      do {
        _ = try await activeCore.call(
          Modules.Conversations.Cancel.self,
          .init(conversationId: conversationId, requestId: turn.requestId)
        )
        submissions[conversationId]?.cancellingRequestId = nil
        if isCurrent(activeCore, conversationId, generation) {
          await calibrateSnapshot(core: activeCore, conversationId: conversationId, generation: generation)
          wakePoll(refreshSnapshot: true)
        }
      } catch {
        submissions[conversationId]?.cancellingRequestId = nil
        let code = (error as? CoreError)?.code ?? error.localizedDescription
        if code == "core_exited" || self.core !== activeCore {
          submissions[conversationId, default: .init()].notice = ComposerNotice(
            message: "核心连接中断，停止请求未能确认。",
            action: .restartCore
          )
        } else {
          submissions[conversationId, default: .init()].notice = ComposerNotice(message: "没能停下这一轮（\(code)）。")
        }
      }
    }
  }

  func setProject(_ cwd: String?) {
    guard let id = selection, let index = conversations.firstIndex(where: { $0.conversationId == id }) else { return }
    if design {
      conversations[index].project = cwd.map { ConversationProject(cwd: $0, branch: nil) }
      if let cwd { updateProject(.add(.init(cwd: cwd))) }
      return
    }
    guard let activeCore = core else { return }
    Task {
      do {
        let updated = try await activeCore.call(Modules.Conversations.Update.self, .project(.init(conversationId: id, cwd: cwd)))
        guard self.core === activeCore else { return }
        if let index = conversations.firstIndex(where: { $0.conversationId == id }) { conversations[index] = updated }
        try await reload(from: activeCore)
        if selection == id { beginConversationSubscription() }
      } catch { projectError(error) }
    }
  }
}
