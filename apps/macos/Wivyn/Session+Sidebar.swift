import AppKit
import Foundation
import Observation
import SwiftUI
import WivynKit

extension Session {
  // MARK: The sidebar

  func newConversation(cwd: String? = nil) {
    searching = false
    query = ""
    ownerDockExpanded = false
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

  func consumePendingDraft(into id: ConversationId) {
    guard let pending = draft else { return }
    draft = nil
    submissions[id, default: .init()].setDraftText(pending)
  }

  func rememberPersonalSelection(_ id: ConversationId) {
    guard id != exploring,
          let meta = conversations.first(where: { $0.conversationId == id }),
          SidebarGrouping.isPersonalConversation(meta)
    else { return }
    lastPersonalConversationId = id
  }

  /// Non-project conversations aggregated under Wivyn's singular personal entry, newest first.
  var personalConversations: [ConversationMetadata] {
    SidebarGrouping.personalConversations(from: conversations)
  }

  /// Canonical personal conversation opened when clicking the top Wivyn hero.
  var primaryPersonalConversation: ConversationMetadata? {
    SidebarGrouping.primaryPersonalConversation(from: conversations, preferredId: lastPersonalConversationId)
  }

  var primaryPersonalConversationId: ConversationId? {
    primaryPersonalConversation?.conversationId
  }

  /// True when the owner is currently viewing Wivyn's personal main conversation (or an unsent personal draft).
  var isViewingPersonalConversation: Bool {
    guard place == .conversation else { return false }
    guard let id = selection else { return draftProject == nil }
    guard exploring != id else { return false }
    guard let meta = conversations.first(where: { $0.conversationId == id }) else { return false }
    return meta.project == nil
  }

  /// True when any personal conversation has an active run or unsent personal submission in flight.
  var isPersonalWorking: Bool {
    if selection == nil, draftProject == nil, fallbackSubmission.isSubmitting { return true }
    return personalConversations.contains { isConversationWorking($0.conversationId) }
  }

  /// True when any personal conversation finished in the background while the owner was elsewhere.
  var isPersonalFinished: Bool {
    personalConversations.contains { finished.contains($0.conversationId) }
  }

  /// Switches back to Wivyn's singular personal main conversation, preferring an unread finished or working
  /// personal thread when one exists, or starting a fresh personal draft if none exist yet.
  func openWivynConversation() {
    searching = false
    query = ""
    ownerDockExpanded = false
    wivynMindDrillIn = false
    place = .conversation
    let personal = personalConversations
    if let unread = personal.first(where: { finished.contains($0.conversationId) && $0.conversationId != selection }) {
      selection = unread.conversationId
      return
    }
    if let active = personal.first(where: { isConversationWorking($0.conversationId) }) {
      selection = active.conversationId
      return
    }
    if let primary = primaryPersonalConversationId {
      selection = primary
    } else {
      newConversation(cwd: nil)
    }
  }

  /// Each conversation has one row in the sidebar, in its own group: a listed project's under the project, the rest
  /// loose. A pinned one stays where it lives and rises to the top of that group, in the owner's order.
  var looseConversations: [ConversationMetadata] {
    SidebarGrouping.looseConversations(from: conversations, projects: projects, pins: pins)
  }

  /// Unarchived conversations whose project folder was removed from the sidebar; shown under "其他对话".
  var detachedProjectConversations: [ConversationMetadata] {
    SidebarGrouping.detachedProjectConversations(from: conversations, projects: projects, pins: pins)
  }

  /// Unique display names for listed projects (folder name when unique; parent-qualified on duplicates).
  var projectDisplayNames: [String: String] {
    SidebarGrouping.projectDisplayNames(for: projects.map(\.cwd))
  }

  func conversations(in project: SidebarProject) -> [ConversationMetadata] {
    SidebarGrouping.conversations(in: project, from: conversations, pins: pins)
  }

  var finishedConversations: [ConversationMetadata] {
    SidebarGrouping.finishedConversations(from: conversations, finished: finished)
  }

  func isConversationWorking(_ id: ConversationId) -> Bool {
    if id == selection, waitingAskForSelection { return false }
    return working.contains(id) || submittingConversations.contains(id)
  }

  func syncDerivedShellState() {
    let nextEmpty = conversation.items.isEmpty
    if conversationIsEmpty != nextEmpty { conversationIsEmpty = nextEmpty }

    let confirmed = selection.flatMap { interactions[$0]?.confirmedAnswers } ?? [:]
    let nextWaitingAsk = WaitingAsk.current(in: conversation.items, confirmedAnswers: confirmed) != nil
    if waitingAskForSelection != nextWaitingAsk { waitingAskForSelection = nextWaitingAsk }

    var nextSubmitting = Set<ConversationId>()
    for (id, state) in submissions where state.isSubmitting {
      nextSubmitting.insert(id)
    }
    if submittingConversations != nextSubmitting { submittingConversations = nextSubmitting }

    let nextTitle: TitleActivity = {
      switch conversation.items.last {
      case .partial(let partial) where partial.live: return .replying
      case .message(let message) where message.role == .wivyn && message.live: return .replying
      default: break
      }
      if nextWaitingAsk { return .idle }
      let turn = conversation.turns.last
      if turn?.status == .failed { return .failed }
      let activeWork = turn?.status == .pending
        || (selection.map { working.contains($0) || nextSubmitting.contains($0) } ?? false)
      return activeWork ? .thinking : .idle
    }()
    if currentTitleActivity != nextTitle { currentTitleActivity = nextTitle }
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
      case .remove(let value):
        projects.removeAll { $0.cwd == value.cwd }
        expandedProjects.remove(value.cwd)
        expandedShowAllProjects.remove(value.cwd)
        if conversations.contains(where: { !$0.archived && $0.project?.cwd == value.cwd }) {
          expandedOtherConversations = true
        }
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
        switch change {
        case .add:
          if let added = self.projects.first(where: { $0.cwd == URL(filePath: change.cwd).resolvingSymlinksInPath().path }) {
            self.expandedProjects.insert(added.cwd)
          }
        case .remove(let value):
          self.expandedProjects.remove(value.cwd)
          self.expandedShowAllProjects.remove(value.cwd)
          if self.conversations.contains(where: { !$0.archived && $0.project?.cwd == value.cwd }) {
            self.expandedOtherConversations = true
          }
        case .pin:
          break
        }
      } catch {
        guard self.isCurrentConnection(activeCore, connectionGen) else { return }
        self.projectError(error)
      }
    }
  }

  func projectError(_ error: Error) {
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
    if archived, lastPersonalConversationId == id { lastPersonalConversationId = nil }
    update(.archive(.init(conversationId: id, archived: archived)))
    if archived, selection == id, !searching {
      if let next = primaryPersonalConversationId
        ?? conversations.filter({ !$0.archived && $0.conversationId != id }).max(by: { $0.updatedAt < $1.updatedAt })?.conversationId
      {
        selection = next
      } else {
        newConversation()
      }
    }
  }

  /// The row changes at once; the core's reply, or its changed event, has the last word.
  func update(_ change: ConversationUpdate) {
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
}
