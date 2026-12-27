import AppKit
import Foundation
import Observation
import SwiftUI
import WivynKit

extension Session {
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
      conversation.turns.first { $0.requestId == failedRequestId && $0.status == .failed && $0.source == nil }
    } else {
      conversation.turns.last { $0.status == .failed && $0.source == nil }
    }

    if design {
      if failedRequestId != nil && targetTurn == nil { return }
      let fallbackMessage = conversation.items.reversed().compactMap { item -> String? in
        guard case .message(let message) = item, message.role == .owner, message.source == nil else { return nil }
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

  func playSampleTurn(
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
      conversation.turns.append(Turn(requestId: request, message: message, images: images, files: files, createdAt: Date().formatted(.iso8601), status: .pending))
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

  func submitAttempt(_ attempt: PendingSubmission, on activeCore: Core) async {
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
}
