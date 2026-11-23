import AppKit
import Foundation
import Observation
import SwiftUI
import WivynKit

extension Session {
  // MARK: Ask (`ask.answer`) & Plan (`plan.read/set` + execution)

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

  func isUpdatingPlan(_ id: ConversationId? = nil) -> Bool {
    guard let target = id ?? selection, let state = interactions[target] else { return false }
    return state.isUpdatingPlan || state.startingPlanCallId != nil
  }

  func isStartingPlan(_ callId: String, for id: ConversationId? = nil) -> Bool {
    guard let target = id ?? selection else { return false }
    return interactions[target]?.startingPlanCallId == callId
  }

  func isPlanActionable(callId: String, for id: ConversationId? = nil) -> Bool {
    let target = id ?? selection
    guard let target, let state = interactions[target] else {
      return conversation.plan?.on == true && conversation.plan?.ready == callId
    }
    return state.isPlanActionable(callId: callId, plan: conversation.plan)
  }

  func wasPlanStarted(callId: String, for id: ConversationId? = nil) -> Bool {
    let state = (id ?? selection).flatMap { interactions[$0] } ?? ConversationInteractionState()
    return state.wasPlanStarted(callId: callId, items: conversation.items)
  }

  func planError(for callId: String, in id: ConversationId? = nil) -> String? {
    guard let target = id ?? selection, let error = interactions[target]?.planError, error.callId == callId else {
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

  func setPlanMode(_ on: Bool) {
    guard let conversationId = selection else {
      guard !isSubmitting(nil) else { return }
      draftPlanMode = on
      conversation.plan = on ? PlanState(conversationId: "", on: true, ready: nil) : nil
      return
    }
    guard !conversation.turns.contains(where: { $0.status == .pending }),
      !isSubmitting(conversationId),
      !isUpdatingPlan(conversationId)
    else { return }

    if design {
      conversation.plan = PlanState(conversationId: conversationId, on: on, ready: nil)
      return
    }

    guard let activeCore = core, case .running = phase else {
      submissions[conversationId, default: .init()].notice = ComposerNotice(
        message: "核心连接中断，未能切换计划模式。",
        action: .restartCore
      )
      return
    }

    interactions[conversationId, default: .init()].isUpdatingPlan = true
    let token = fence.token()
    Task { [weak self] in
      guard let self else { return }
      defer { self.interactions[conversationId, default: .init()].isUpdatingPlan = false }
      do {
        let updated = try await activeCore.call(Modules.Plan.Set.self, .init(conversationId: conversationId, on: on))
        if self.isCurrent(activeCore, token) {
          self.conversation.plan = updated
          self.interactions[conversationId, default: .init()].reconcile(
            items: self.conversation.items,
            turns: self.conversation.turns,
            plan: updated
          )
        }
      } catch {
        let code = (error as? CoreError)?.code ?? error.localizedDescription
        if code == "conversation_busy" {
          self.submissions[conversationId, default: .init()].notice = ComposerNotice(
            message: "当前对话仍在忙碌，等这一轮结束后再切换计划模式。"
          )
        } else if code == "core_exited" || !self.isCurrentConnection(activeCore, token.connection) {
          self.submissions[conversationId, default: .init()].notice = ComposerNotice(
            message: "核心连接中断，未能切换计划模式。",
            action: .restartCore
          )
        } else {
          self.submissions[conversationId, default: .init()].notice = ComposerNotice(
            message: "切换计划模式未完成（\(code)）。"
          )
        }
        if self.isCurrent(activeCore, token),
          let latest = try? await activeCore.call(Modules.Plan.Read.self, .init(conversationId: conversationId)),
          self.isCurrent(activeCore, token)
        {
          self.conversation.plan = latest
        }
      }
    }
  }

  func startPlan(callId: String) {
    guard let conversationId = selection else { return }
    guard isPlanActionable(callId: callId, for: conversationId),
      !conversation.turns.contains(where: { $0.status == .pending }),
      !isSubmitting(conversationId)
    else { return }

    if design {
      conversation.plan = PlanState(conversationId: conversationId, on: false, ready: nil)
      interactions[conversationId, default: .init()].confirmPlanExecution(callId: callId)
      playSampleTurn(message: ConversationInteractionState.planExecutionMessage, for: conversationId)
      return
    }

    guard let activeCore = core, case .running = phase else {
      interactions[conversationId, default: .init()].failPlanExecution(
        callId: callId,
        message: "核心连接中断，重新启动后再点“开始执行”。"
      )
      submissions[conversationId, default: .init()].notice = ComposerNotice(
        message: "核心连接中断，重新启动后再开始执行计划。",
        action: .restartCore
      )
      return
    }

    guard let planAttempt = interactions[conversationId, default: .init()].beginPlanExecution(callId: callId) else {
      return
    }
    let token = fence.token()

    Task { [weak self] in
      guard let self else { return }
      // Step 1: Exit Plan Mode first if still on.
      if self.conversation.plan?.on != false {
        do {
          let updated = try await activeCore.call(Modules.Plan.Set.self, .init(conversationId: conversationId, on: false))
          if self.isCurrent(activeCore, token) {
            self.conversation.plan = updated
          }
        } catch {
          let code = (error as? CoreError)?.code ?? error.localizedDescription
          let lost = code == "core_exited" || !self.isCurrentConnection(activeCore, token.connection)
          let message = switch code {
          case "conversation_busy": "当前对话仍在忙碌，请稍候再开始执行。"
          case "core_exited", "runtime_unavailable": "核心连接中断，尚未退出计划模式；重连后可继续开始。"
          default: "退出计划模式失败（\(code)），请重试。"
          }
          self.interactions[conversationId, default: .init()].failPlanExecution(callId: callId, message: message)
          if lost {
            self.submissions[conversationId, default: .init()].notice = ComposerNotice(
              message: message,
              action: .restartCore
            )
          }
          if self.isCurrent(activeCore, token),
            let latest = try? await activeCore.call(Modules.Plan.Read.self, .init(conversationId: conversationId)),
            self.isCurrent(activeCore, token)
          {
            self.conversation.plan = latest
          }
          return
        }
      }

      // Step 2: Submit the execution message once under the pinned requestId for `callId`.
      guard let submissionAttempt = self.submissions[conversationId, default: .init()].beginPlanExecution(
        conversationId: conversationId,
        callId: callId,
        requestId: planAttempt.requestId
      ) else {
        self.interactions[conversationId, default: .init()].failPlanExecution(
          callId: callId,
          message: "上一条请求正在发送中，请稍候重试。"
        )
        return
      }

      await self.submitAttempt(submissionAttempt, on: activeCore)
      if self.interactions[conversationId]?.startedPlanCallIds.contains(callId) != true {
        let fallback = self.submissions[conversationId]?.notice?.message ?? "启动计划未完成，再点一次会用同一请求安全重试。"
        self.interactions[conversationId, default: .init()].failPlanExecution(callId: callId, message: fallback)
      }
    }
  }
}
