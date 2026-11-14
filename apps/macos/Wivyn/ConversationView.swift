import SwiftUI
import WivynKit

/// The reading column and the composer under it.
struct ConversationView: View {
  let conversation: Conversation
  @Environment(Session.self) private var session

  private var busy: Bool {
    conversation.turns.contains { $0.status == .pending } || session.isSubmitting(session.selection)
  }

  var body: some View {
    let blocks = TranscriptBlock.group(
      conversation.items,
      turns: conversation.turns,
      confirmedAnswers: session.confirmedAnswers(for: session.selection)
    )
    let settledTurnIds = Set(conversation.turns.filter { $0.status != .pending }.map(\.requestId))
    let lastBlockForTurn: [String: String] = blocks.reduce(into: [:]) { acc, block in
      if let reqId = block.turnRequestId, settledTurnIds.contains(reqId) {
        acc[reqId] = block.id
      }
    }
    VStack(spacing: 0) {
      if conversation.items.isEmpty {
        StartPage(conversation: conversation)
      } else {
        ScrollViewReader { reader in
          ScrollView {
            VStack(alignment: .leading, spacing: 18) {
              if conversation.hasMoreHistory || conversation.isLoadingOlder {
                OlderHistoryHeader(loading: conversation.isLoadingOlder) {
                  let anchorId = blocks.first?.id
                  Task { @MainActor in
                    let loaded = await session.loadOlderHistory()
                    guard loaded, let anchorId else { return }
                    withTransaction(Transaction(animation: nil)) {
                      reader.scrollTo(anchorId, anchor: .top)
                    }
                    await Task.yield()
                    withTransaction(Transaction(animation: nil)) {
                      reader.scrollTo(anchorId, anchor: .top)
                    }
                  }
                }
                .id("older-history-header")
              }
              ForEach(blocks) { block in
                VStack(alignment: .leading, spacing: 8) {
                  blockView(block)
                  if let reqId = block.turnRequestId,
                     lastBlockForTurn[reqId] == block.id,
                     let summary = conversation.turnChanges[reqId],
                     !summary.files.isEmpty
                  {
                    TurnChangesNote(summary: summary, canRewind: !busy) {
                      session.openRewind(requestId: reqId)
                    }
                  }
                }
                .id(block.id)
              }
            }
            .frame(maxWidth: Metrics.column)
            .padding(.horizontal, 32)
            .padding(.top, 28)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity)
          }
          .defaultScrollAnchor(.bottom)
          .id(session.selection)
        }
        Composer(conversation: conversation, todos: docked, placeholder: composerPlaceholder)
          .frame(maxWidth: Metrics.column + Composer.bleed * 2).padding(.horizontal, 32 - Composer.bleed).padding(.bottom, 16)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .sheet(session.rewindSheet != nil, close: { session.closeRewind() }) { RewindSheet() }
  }

  @ViewBuilder
  private func blockView(_ block: TranscriptBlock) -> some View {
    switch block {
    case .owner(let message):
      OwnerMessage(
        message: message,
        canRewind: !busy && message.requestId != nil,
        onRewind: {
          if let reqId = message.requestId {
            session.openRewind(requestId: reqId)
          }
        }
      )
    case .wivyn(let message): Prose(text: message.text, live: message.live).equatable().padding(.horizontal, -Prose.bleed)
    case .trace(_, let steps, let turnThinking): TraceView(steps: steps, turnThinking: turnThinking).equatable()
    case .ask(let tool): AskCard(step: Step(tool))
    case .plan(let tool):
      PlanCard(
        step: Step(tool),
        ready: session.isPlanActionable(callId: tool.callId),
        busy: busy
      )
    case .failed(_, let requestId):
      FailureNote(canRetry: !busy) { session.retryFailedTurn(requestId) }
    case .stopped: StoppedNote()
    }
  }
}

private extension ConversationView {
  /// The task list while there is work left (or while a running turn finishes its final completed step). A plan that
  /// waits for the owner already lists its steps.
  var docked: [Todo] {
    let hasOpenPlan = conversation.plan?.on == true && conversation.plan?.ready != nil
    let hasIncomplete = conversation.todos.contains { $0.status != .completed }
    let finishingRun = !conversation.todos.isEmpty && conversation.turns.contains { $0.status == .pending }
    return !hasOpenPlan && (hasIncomplete || finishingRun) ? conversation.todos : []
  }

  /// Placeholder reflecting whether Wivyn waits on `ask_owner` and whether free-text answers are allowed.
  var composerPlaceholder: String {
    guard let waiting = session.waitingAsk else { return "和 Wivyn 说点什么…" }
    guard waiting.question.allowsText else { return "请从上面的选项里选一个回答…" }
    return waiting.question.options.isEmpty ? "直接输入你的回答…" : "回答 Wivyn，或者选一个…"
  }
}

private extension TranscriptBlock {
  var turnRequestId: String? {
    switch self {
    case .owner(let msg), .wivyn(let msg): msg.requestId
    case .trace(_, let steps, _):
      steps.lazy.compactMap { item -> String? in
        switch item {
        case .tool(let t): t.requestId
        case .reasoning(let r): r.requestId
        case .message(let m): m.requestId
        case .error(let e): e.requestId
        case .partial(let p): p.requestId
        }
      }.first
    case .ask(let tool), .plan(let tool): tool.requestId
    case .failed(_, let reqId): reqId
    case .stopped: nil
    }
  }
}

/// The owner's words and any attached images/files: set apart by a quiet tinted ground on the right.
private struct OwnerMessage: View {
  let message: TranscriptItem.Message
  var canRewind = false
  var onRewind: () -> Void = {}
  @State private var hovered = false

  private var imageCount: Int { message.images ?? 0 }
  private var files: [String] { message.files ?? [] }
  private var hasAttachments: Bool { imageCount > 0 || !files.isEmpty }

  var body: some View {
    HStack(alignment: .center, spacing: 8) {
      Spacer(minLength: 72)
      if canRewind {
        Button(action: onRewind) {
          Image(systemName: "arrow.uturn.backward")
            .font(.system(size: 10.5, weight: .medium))
            .foregroundStyle(Palette.ink3)
            .frame(width: 24, height: 24)
            .background(Palette.surface.opacity(hovered ? 1 : 0), in: .rect(cornerRadius: 6))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        // Faint but visible at rest: a hover-only control was never found (WIVYN-118).
        .opacity(hovered ? 1 : 0.45)
        .help("回退到此轮之前…")
        .accessibilityLabel("回退到此轮之前")
        .accessibilityIdentifier("transcript.rewind.\(message.requestId ?? "")")
      }
      VStack(alignment: .trailing, spacing: 6) {
        if hasAttachments {
          HStack(spacing: 6) {
            if imageCount > 0 {
              attachmentBadge(symbol: "photo", label: "\(imageCount) 张图片", helpText: nil)
            }
            ForEach(Array(files.enumerated()), id: \.offset) { _, path in
              let isFolder = path.hasSuffix("/")
              let cleaned = isFolder && path != "/" ? String(path.dropLast()) : path
              let leaf = URL(filePath: cleaned).lastPathComponent
              let display = leaf.isEmpty ? path : leaf
              attachmentBadge(
                symbol: isFolder ? "folder" : fileSymbol(for: display),
                label: display,
                helpText: path
              )
            }
          }
        }
        if !message.text.isEmpty {
          Text(message.text)
            .font(.system(size: Metrics.body))
            .lineSpacing(Metrics.bodyLeading)
            .tracking(Metrics.bodyTracking)
            .foregroundStyle(Palette.ink)
            .textSelection(.enabled)
            .accessibilityIdentifier("transcript.owner")
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .background(Palette.wisteriaSoft, in: .rect(cornerRadius: Metrics.radius))
      .contextMenu {
        if canRewind {
          Button("回退到此轮之前…", systemImage: "arrow.uturn.backward", action: onRewind)
        }
      }
    }
    .onHover { hovered = $0 }
    .animation(Motion.hoverOut, value: hovered)
  }

  private func attachmentBadge(symbol: String, label: String, helpText: String?) -> some View {
    HStack(spacing: 4) {
      Image(systemName: symbol)
        .font(.system(size: 10.5))
        .foregroundStyle(Palette.wisteriaInk)
      Text(label)
        .font(.system(size: Metrics.meta, weight: .medium))
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
        .truncationMode(.middle)
        .frame(maxWidth: 160)
    }
    .padding(.horizontal, 7)
    .padding(.vertical, 3.5)
    .background(Palette.surface.opacity(0.76), in: .rect(cornerRadius: 6))
    .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Palette.line, lineWidth: 0.5))
    .help(helpText ?? label)
  }
}

private struct OlderHistoryHeader: View {
  let loading: Bool
  let action: () -> Void

  var body: some View {
    HStack {
      Spacer(minLength: 0)
      if loading {
        HStack(spacing: 6) {
          Spinner(size: 10)
          Text("正在加载更早的消息…")
            .font(.system(size: Metrics.label))
            .foregroundStyle(Palette.ink3)
        }
        .frame(height: 26)
      } else {
        Button("加载更早的消息", action: action)
          .buttonStyle(QuietButton())
          .accessibilityIdentifier("conversation.loadOlder")
      }
      Spacer(minLength: 0)
    }
    .padding(.bottom, 4)
  }
}
