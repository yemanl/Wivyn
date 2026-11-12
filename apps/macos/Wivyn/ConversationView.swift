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
    let blocks = Block.group(conversation.items, turns: conversation.turns)
    VStack(spacing: 0) {
      if conversation.items.isEmpty {
        StartPage(conversation: conversation)
      } else {
        ScrollViewReader { reader in
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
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
                blockView(block)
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
        }
        Composer(conversation: conversation, todos: docked, placeholder: asking ? "回答 Wivyn，或者选一个…" : "和 Wivyn 说点什么…")
          .frame(maxWidth: Metrics.column + Composer.bleed * 2).padding(.horizontal, 32 - Composer.bleed).padding(.bottom, 16)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  @ViewBuilder
  private func blockView(_ block: Block) -> some View {
    switch block {
    case .owner(let message): OwnerMessage(text: message.text)
    case .wivyn(let message): Prose(text: message.text, live: message.live).padding(.horizontal, -Prose.bleed)
    case .trace(let steps): TraceView(steps: steps)
    case .ask(let tool): AskCard(step: Step(tool))
    case .plan(let tool): PlanCard(step: Step(tool), ready: conversation.plan?.ready == tool.callId)
    case .failed(_, let requestId):
      FailureNote(canRetry: !busy) { session.retryFailedTurn(requestId) }
    case .stopped: StoppedNote()
    }
  }
}

private extension ConversationView {
  /// The task list while there is work left. A plan that waits for the owner already lists its steps.
  var docked: [Todo] {
    conversation.plan?.ready == nil && conversation.todos.contains { $0.status != .completed } ? conversation.todos : []
  }

  /// Whether Wivyn waits for an answer: then the composer is where the owner's own words go.
  var asking: Bool {
    conversation.items.contains { if case .tool(let tool) = $0 { Step(tool).state == .waiting } else { false } }
  }
}

/// What stands in the column. Consecutive reasoning and tool items read as one trace between two messages; a question
/// and a plan wait on the owner, so each is a card of its own; a failed or stopped turn says so where it ends.
enum Block: Identifiable {
  case owner(TranscriptItem.Message)
  case wivyn(TranscriptItem.Message)
  case trace([TranscriptItem])
  case ask(TranscriptItem.Tool)
  case plan(TranscriptItem.Tool)
  case failed(Int, String?)
  case stopped(Int)

  var id: String {
    switch self {
    case .owner(let message), .wivyn(let message): "m\(message.seq)"
    case .trace(let steps): "t\(steps.first?.seq ?? 0)"
    case .ask(let tool), .plan(let tool): "c\(tool.callId)"
    case .failed(let seq, _): "f\(seq)"
    case .stopped(let seq): "s\(seq)"
    }
  }

  static func group(_ items: [TranscriptItem], turns: [Turn]) -> [Block] {
    let cancelled = Set(turns.filter { $0.status == .cancelled }.map(\.requestId))
    var blocks: [Block] = []
    for (index, item) in items.enumerated() {
      switch item {
      case .message(let message): blocks.append(message.role == .owner ? .owner(message) : .wivyn(message))
      case .tool(let tool) where StepKind(tool: tool.name) == .ask: blocks.append(.ask(tool))
      case .tool(let tool) where StepKind(tool: tool.name) == .plan: blocks.append(.plan(tool))
      case .reasoning, .tool:
        if case .trace(let steps) = blocks.last { blocks[blocks.count - 1] = .trace(steps + [item]) } else { blocks.append(.trace([item])) }
      case .partial(let partial): blocks.append(.wivyn(.init(seq: partial.seq, live: partial.live, role: .wivyn, text: partial.text)))
      case .error(let error): blocks.append(.failed(error.seq, error.requestId))
      }
      // A stopped turn is marked after its last item.
      if let request = item.requestId, cancelled.contains(request), index + 1 == items.count || items[index + 1].requestId != request {
        blocks.append(.stopped(item.seq))
      }
    }
    return blocks
  }
}

/// The owner's words: the same size as Wivyn's, set apart by a quiet tinted ground on the right.
private struct OwnerMessage: View {
  let text: String
  var body: some View {
    HStack {
      Spacer(minLength: 80)
      Text(text)
        .font(.system(size: Metrics.body))
        .lineSpacing(Metrics.bodyLeading)
        .tracking(Metrics.bodyTracking)
        .foregroundStyle(Palette.ink)
        .textSelection(.enabled)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Palette.wisteriaSoft, in: .rect(cornerRadius: Metrics.radius))
    }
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
