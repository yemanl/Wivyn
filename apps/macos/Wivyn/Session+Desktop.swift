import AppKit
import Foundation
import Observation
import SwiftUI
import WivynKit

extension Session {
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

  func applyHotKey() {
    hotKeyTaken = !hotKey.register(hotKeyEnabled ? hotKeyCombo : nil)
  }

  /// The conversation the owner has in front of them now, if any: Wivyn active, its window up, on a conversation.
  var viewing: ConversationId? {
    guard NSApp.isActive, let window = MainWindow.current, window.isVisible, !window.isMiniaturized, place == .conversation else { return nil }
    return selection
  }

  func notify(_ notice: Notice) {
    guard noticeGate.admit(notice, enabled: notificationsEnabled, viewing: viewing) else { return }
    if !quietHours.isQuiet() {
      WivynSoundEngine.shared.trigger(.turnComplete)
    }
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

  func bringForward() {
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
  func focusComposer(attempts: Int) {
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

  static func composer(in view: NSView?) -> NSView? {
    guard let view else { return nil }
    if view.accessibilityIdentifier() == "composer.input" { return view }
    for child in view.subviews { if let found = composer(in: child) { return found } }
    return nil
  }
}
