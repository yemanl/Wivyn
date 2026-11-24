import AppKit
import Foundation
import Observation
import SwiftUI
import WivynKit

extension Session {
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
        let defaults = RewindLogic.defaultDecisions(for: preview)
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

  static func rewindErrorMessage(_ error: Error) -> String {
    switch (error as? CoreError)?.code {
    case "conversation_busy": "这一轮还在运行，等它停下后再回退。"
    case "stale_preview": "磁盘文件或对话刚刚发生了新变化，已为你刷新预览，请再确认一次。"
    case "unresolved_conflicts": "请先为外部修改过的文件选择保留或覆盖。"
    case "unknown_request": "找不到要回退到的那一轮。"
    default: "回退未能完成：\((error as? CoreError)?.code ?? error.localizedDescription)"
    }
  }

  // MARK: Background processes (WIVYN-111)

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

  func refreshProcesses(_ conversationId: ConversationId, from activeCore: Core) async {
    let token = fence.token()
    guard let list = try? await activeCore.call(Modules.Processes.List.self, .init(conversationId: conversationId)),
      isCurrent(activeCore, token)
    else { return }
    conversation.processes = list.processes
  }

  func readProcessOutput(_ id: String, in conversationId: ConversationId, from activeCore: Core) async {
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

  func refreshReminders(from activeCore: Core, connectionGeneration: Int) async {
    guard let list = try? await activeCore.call(Modules.Pulse.Reminders.self, .init()),
      isCurrentConnection(activeCore, connectionGeneration)
    else { return }
    reminders = list.reminders
  }

  func refreshQuietHours(from activeCore: Core, connectionGeneration: Int) async {
    guard let settings = try? await activeCore.call(Modules.Pulse.QuietHours.self, .init()),
      isCurrentConnection(activeCore, connectionGeneration)
    else { return }
    quietHours = settings
  }

  func handleReminderFired(_ reminder: Reminder) {
    if let index = reminders.firstIndex(where: { $0.id == reminder.id }) {
      reminders[index] = reminder
    } else {
      reminders.insert(reminder, at: 0)
    }
    guard notificationsEnabled else { return }
    WivynSoundEngine.shared.trigger(.wakeChime)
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
    LspWorkspaceMatcher.activeServers(in: lsp, for: projectCwd)
  }

  func refreshLsp() {
    guard !design, let activeCore = core else { return }
    let generation = fence.connection
    Task { [weak self] in
      await self?.refreshLsp(from: activeCore, connectionGeneration: generation)
    }
  }

  func refreshLsp(from activeCore: Core, connectionGeneration: Int) async {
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


  // MARK: Workspace Git Status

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
