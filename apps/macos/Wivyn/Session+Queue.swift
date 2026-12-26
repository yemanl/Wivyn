import AppKit
import Foundation
import Observation
import SwiftUI
import WivynKit

extension Session {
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

  @discardableResult func enqueueWhileBusy(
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
    guard item.source == nil, let conversationId = selection else { return }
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
    guard item.source == nil, let conversationId = selection else { return }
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
    guard item.source == nil, item.mode != .steer, let conversationId = selection else { return }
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
}
