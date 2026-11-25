import AppKit
import Foundation
import Observation
import SwiftUI
import WivynKit

extension Session {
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
    let stops = Thinking.stops(for: model.thinkingLevels)
    let supported = stops.map(\.protocolLevel)
    let fallback = Thinking.defaultStop(in: stops).protocolLevel
    let nextThinking: ThinkingLevel = model.reasoning == false
      ? .off
      : (configuredThinking.flatMap { supported.contains($0) ? $0 : nil } ?? fallback)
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
}
