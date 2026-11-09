import SwiftUI
import WivynKit

/// The reading column and the composer under it.
struct ConversationView: View {
  let items: [TranscriptItem]
  let isNew: Bool

  var body: some View {
    VStack(spacing: 0) {
      if isNew {
        Spacer()
        VStack(spacing: 6) {
          Text("今天想聊什么？").font(.system(size: Metrics.hero, weight: .medium)).tracking(Metrics.bodyTracking).foregroundStyle(Palette.ink)
          Text("Wivyn 记得你们之前说过的事。").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
        }
        .padding(.bottom, 20)
        Composer().frame(maxWidth: Metrics.column).padding(.horizontal, 32)
        Spacer()
        Spacer()
      } else {
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 18) {
            ForEach(Block.group(items)) { block in
              switch block {
              case .owner(let message): OwnerMessage(text: message.text)
              case .wivyn(let message): WivynMessage(text: message.text)
              case .trace(let steps): Trace(steps: steps)
              }
            }
          }
          .frame(maxWidth: Metrics.column)
          .padding(.horizontal, 32)
          .padding(.top, 28)
          .padding(.bottom, 24)
          .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.bottom)
        Composer().frame(maxWidth: Metrics.column).padding(.horizontal, 32).padding(.bottom, 18)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

/// Consecutive reasoning and tool items read as one trace between two messages.
enum Block: Identifiable {
  case owner(TranscriptItem.Message)
  case wivyn(TranscriptItem.Message)
  case trace([TranscriptItem])

  var id: Int {
    switch self {
    case .owner(let message), .wivyn(let message): message.seq
    case .trace(let steps): steps.first?.seq ?? 0
    }
  }

  static func group(_ items: [TranscriptItem]) -> [Block] {
    var blocks: [Block] = []
    for item in items {
      switch item {
      case .message(let message): blocks.append(message.role == .owner ? .owner(message) : .wivyn(message))
      case .reasoning, .tool:
        if case .trace(let steps) = blocks.last { blocks[blocks.count - 1] = .trace(steps + [item]) } else { blocks.append(.trace([item])) }
      case .partial(let partial): blocks.append(.wivyn(.init(seq: partial.seq, live: true, role: .wivyn, text: partial.text)))
      case .error: break
      }
    }
    return blocks
  }
}

private func reading(_ text: String) -> AttributedString {
  (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
}

/// The owner's words: the same size as Wivyn's, set apart by a quiet tinted ground on the right.
private struct OwnerMessage: View {
  let text: String
  var body: some View {
    HStack {
      Spacer(minLength: 80)
      Text(reading(text))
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

private struct WivynMessage: View {
  let text: String
  var body: some View {
    Text(reading(text))
      .font(.system(size: Metrics.body))
      .lineSpacing(Metrics.bodyLeading)
      .tracking(Metrics.bodyTracking)
      .foregroundStyle(Palette.ink)
      .tint(Palette.wisteriaInk)
      .textSelection(.enabled)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// Steps on one line each (icon, what, detail, state), joined by a hairline connector. Folded once finished.
private struct Trace: View {
  let steps: [TranscriptItem]
  @State private var open: Bool?

  private var live: Bool { steps.contains { if case .tool(let tool) = $0 { tool.status == .running } else if case .reasoning(let r) = $0 { r.live } else { false } } }
  private var expanded: Bool { open ?? live }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button { open = !expanded } label: {
        HStack(spacing: 6) {
          if live { Spinner() }
          Text(live ? "正在处理" : "\(toolCount) 个步骤")
            .font(.system(size: Metrics.label))
            .foregroundStyle(live ? Palette.wisteriaInk : Palette.ink3)
          Image(systemName: "chevron.right")
            .font(.system(size: 9, weight: .semibold))
            .foregroundStyle(Palette.ink4)
            .rotationEffect(.degrees(expanded ? 90 : 0))
        }
        .contentShape(.rect)
      }
      .buttonStyle(.plain)

      if expanded {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
            TraceStep(step: step, last: index == steps.count - 1)
          }
        }
        .padding(.top, 10)
        .transition(.opacity)
      }
    }
    .animation(.easeOut(duration: 0.18), value: expanded)
  }

  private var toolCount: Int { steps.count { if case .tool = $0 { true } else { false } } }
}

private struct TraceStep: View {
  let step: TranscriptItem
  let last: Bool

  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      VStack(spacing: 0) {
        icon.frame(width: 18, height: 18)
        if !last { Rectangle().fill(Palette.line2).frame(width: 1).frame(maxHeight: .infinity) }
      }
      VStack(alignment: .leading, spacing: 2) {
        content
      }
      .padding(.bottom, last ? 0 : 12)
      Spacer(minLength: 0)
    }
    .fixedSize(horizontal: false, vertical: true)
  }

  @ViewBuilder private var icon: some View {
    switch step {
    case .tool(let tool):
      switch tool.status {
      case .running, .pending: Spinner()
      case .done: Image(systemName: symbol(tool.contentType)).font(.system(size: 10.5)).foregroundStyle(Palette.ink3)
      case .error: Image(systemName: "exclamationmark.circle").font(.system(size: 10.5)).foregroundStyle(Palette.rose)
      }
    default:
      Image(systemName: "sparkle").font(.system(size: 10)).foregroundStyle(Palette.petal)
    }
  }

  @ViewBuilder private var content: some View {
    switch step {
    case .tool(let tool):
      HStack(spacing: 6) {
        Text(verb(tool.name)).font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.ink2)
        Text(target(tool)).font(.system(size: Metrics.label, design: .monospaced)).foregroundStyle(Palette.ink3).lineLimit(1).truncationMode(.middle)
      }
      if !tool.output.isEmpty {
        Text(tool.output).font(.system(size: Metrics.meta)).foregroundStyle(tool.status == .error ? Palette.roseInk : Palette.ink4)
      }
    case .reasoning(let reasoning):
      Text(reasoning.text).font(.system(size: Metrics.label)).lineSpacing(4).foregroundStyle(Palette.ink3).italic(false)
    default:
      EmptyView()
    }
  }

  private func verb(_ name: String) -> String {
    ["read": "读取", "write": "写入", "edit": "编辑", "bash": "运行", "grep": "搜索", "find": "查找", "web_fetch": "打开", "web_search": "搜索网页"][name] ?? name
  }

  private func target(_ tool: TranscriptItem.Tool) -> String {
    if case .object(let arguments) = tool.arguments, case .string(let value) = arguments["path"] ?? arguments["command"] ?? arguments["pattern"] ?? .null { return value }
    return ""
  }

  private func symbol(_ type: ToolContentType) -> String {
    switch type {
    case .terminal: "terminal"
    case .diff: "plusminus"
    case .file: "doc.text"
    case .search: "magnifyingglass"
    case .text, .json: "text.alignleft"
    }
  }
}
