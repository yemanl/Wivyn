import AppKit
import Foundation
import Observation
import SwiftUI
import WivynKit

extension Session {
  // MARK: Ask (`ask.answer`)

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
}
