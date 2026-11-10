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
      if let selection { finished.remove(selection) }
      Task { await loadTranscript() }
      // The core keeps the selection, so the app opens where the owner left it.
      if let selection, let core { Task { try? await core.call(Modules.Conversations.Select.self, .init(conversationId: selection)) } }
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
      selection = try await reload() ?? conversations.first(where: { !$0.archived })?.conversationId
      phase = .running
      for await event in core.events() where event.module == "conversations" && ["changed", "projectsChanged"].contains(event.event) {
        _ = try? await reload()
      }
      // A core that was replaced on purpose ends its events too; only the current one going away is a loss.
      if self.core === core { phase = .failed(.init(lost: true, detail: "core_exited")) }
    } catch {
      phase = .failed(.init(lost: readiness != nil, detail: (error as? CoreError)?.code ?? error.localizedDescription))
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
    Task {
      // The old process may still be going down; it is asked to close and not waited for.
      Task { await old?.close() }
      await start()
    }
  }

  @discardableResult private func reload() async throws -> ConversationId? {
    guard let core else { return nil }
    let list = try await core.call(Modules.Conversations.List.self)
    projects = list.projects
    conversations = list.conversations
    working = Set(list.working)
    pins = (try? await core.call(Modules.Pins.Read.self))?.conversationIds ?? pins
    return list.selectedConversationId
  }

  // MARK: The sidebar

  func newConversation(cwd: String? = nil) {
    searching = false
    query = ""
    place = .conversation
    // Already on a blank conversation for this folder: another would only add an empty row. The core names a new
    // conversation "Conversation" until its first message; the sample data says 新对话.
    if let selected, ["Conversation", "新对话"].contains(selected.title), selected.project?.cwd == cwd,
      conversation.turns.isEmpty, conversation.items.isEmpty { return }
    let id = UUID().uuidString.lowercased()
    if design {
      let now = Date().formatted(.iso8601)
      conversations.append(ConversationMetadata(conversationId: id, title: "新对话", createdAt: now, updatedAt: now, archived: false, project: cwd.map { ConversationProject(cwd: $0, branch: nil) }))
      selection = id
      return
    }
    guard let core else { return }
    Task {
      do {
        let created = try await core.call(Modules.Conversations.Create.self, .init(conversationId: id, cwd: cwd))
        if !conversations.contains(where: { $0.conversationId == id }) { conversations.append(created) }
        selection = id
      } catch { projectError(error) }
    }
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
    guard let core else { return }
    Task {
      do {
        projects = try await core.call(Modules.Conversations.Project.self, change)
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
    guard let core else { return }
    Task {
      if let result = try? await core.call(Modules.Pins.Set.self, .init(conversationId: id, pinned: pinned)) { pins = result.conversationIds }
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
    // An archived conversation leaves the pins, as it leaves the list.
    if archived, pins.contains(id) { setPinned(id, false) }
    update(.archive(.init(conversationId: id, archived: archived)))
  }

  /// The row changes at once; the core's reply, or its changed event, has the last word.
  private func update(_ change: ConversationUpdate) {
    guard !design, let core else { return }
    Task {
      if (try? await core.call(Modules.Conversations.Update.self, change)) == nil { _ = try? await reload() }
    }
  }

  private func loadTranscript() async {
    guard let selection else { conversation = Conversation(); return }
    if design {
      arriving?.cancel()
      let sample = DesignFixtures.sample(conversations.firstIndex { $0.conversationId == selection } ?? 0)
      let index = conversations.firstIndex { $0.conversationId == selection } ?? 0
      let dress = { (frame: Conversation) in
        var frame = frame
        frame.composer = DesignFixtures.composer(index)
        frame.skills = DesignFixtures.skills
        return frame
      }
      conversation = dress(sample.first)
      if let script = sample.script {
        arriving = Task {
          for await frame in script where !Task.isCancelled { conversation = dress(frame) }
        }
      }
      return
    }
    guard let core else { return }
    let snapshot = try? await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: selection))
    let todos = try? await core.call(Modules.Todo.Read.self, .init(conversationId: selection))
    let plan = try? await core.call(Modules.Plan.Read.self, .init(conversationId: selection))
    let composer = try? await core.call(Modules.Models.Composer.self, .init(conversationId: selection))
    let skills = try? await core.call(Modules.Skills.List.self, .init(conversationId: selection))
    conversation = Conversation(items: snapshot?.items ?? [], turns: snapshot?.turns ?? [], todos: todos?.todos ?? [], plan: plan, composer: composer, skills: skills ?? [])
  }

  // MARK: The composer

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
    guard let core, let selection else { return }
    Task {
      if let composer = try? await core.call(Modules.Models.Choose.self, .init(conversationId: selection, modelId: model.id, provider: model.provider)) {
        conversation.composer = composer
      }
    }
  }

  /// Sending and stopping are not wired to the core yet: on sample data they play out a turn, so
  /// the composer can be felt; live, they do nothing and the draft stays.
  @discardableResult func send(_ text: String) -> Bool {
    guard design else { return false }
    arriving?.cancel()
    let request = UUID().uuidString
    let seq = (conversation.items.last?.seq ?? 0) + 1
    conversation.items.append(.message(.init(seq: seq, requestId: request, live: false, role: .owner, text: text)))
    conversation.turns.append(Turn(requestId: request, message: text, status: .pending))
    arriving = Task {
      try? await Task.sleep(for: .seconds(4))
      guard !Task.isCancelled, let turn = conversation.turns.lastIndex(where: { $0.requestId == request }) else { return }
      conversation.items.append(.message(.init(seq: seq + 1, requestId: request, live: false, role: .wivyn, text: "样张里没有模型，这句只是让这一轮有个收尾。")))
      conversation.turns[turn].status = .answered
    }
    return true
  }

  func stop() {
    guard design, let turn = conversation.turns.lastIndex(where: { $0.status == .pending }) else { return }
    arriving?.cancel()
    conversation.turns[turn].status = .cancelled
  }

  func setProject(_ cwd: String?) {
    guard let id = selection, let index = conversations.firstIndex(where: { $0.conversationId == id }) else { return }
    if design {
      conversations[index].project = cwd.map { ConversationProject(cwd: $0, branch: nil) }
      if let cwd { updateProject(.add(.init(cwd: cwd))) }
      return
    }
    guard let core else { return }
    Task {
      do {
        let updated = try await core.call(Modules.Conversations.Update.self, .project(.init(conversationId: id, cwd: cwd)))
        if let index = conversations.firstIndex(where: { $0.conversationId == id }) { conversations[index] = updated }
        try await reload()
        if selection == id { await loadTranscript() }
      } catch { projectError(error) }
    }
  }
}
