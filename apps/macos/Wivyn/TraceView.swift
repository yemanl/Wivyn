import SwiftUI
import WivynKit

/// A run of reasoning and tool calls between two messages, on one line: while it works the line says what is being
/// done now and changes in place; once settled it says what was done. The steps are behind it, one compact row each,
/// and a row opens onto its output. Nothing here grows the transcript unless the owner asks.
struct TraceView: View {
  let steps: [TranscriptItem]
  /// `-expand YES` opens every trace and step, for looking at them all in one screenshot.
  static let expanded = UserDefaults.standard.bool(forKey: "expand")
  @State private var open = TraceView.expanded
  @State private var hovered = false

  private var tools: [Step] { steps.compactMap { if case .tool(let tool) = $0 { Step(tool) } else { nil } } }
  private var running: Step? { tools.last { $0.state == .running } }
  private var thinking: Bool { if case .reasoning(let reasoning) = steps.last { reasoning.live } else { false } }
  private var live: Bool { running != nil || thinking }
  private var failed: Int { tools.count { $0.state == .failed } }
  private var interrupted: Int { tools.count { $0.state == .interrupted } }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button { open.toggle() } label: { header }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .accessibilityLabel(open ? "收起步骤" : "展开步骤")

      if open {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(steps, id: \.seq) { step in
            switch step {
            case .tool(let tool): StepRow(step: Step(tool))
            case .reasoning(let reasoning): ReasoningRow(text: reasoning.text)
            default: EmptyView()
            }
          }
        }
        .padding(.top, 6)
        .transition(.opacity)
      }
    }
    .animation(.easeOut(duration: 0.18), value: open)
  }

  private var header: some View {
    HStack(spacing: 6) {
      if live { Spinner() }
      Text(title)
        .font(.system(size: Metrics.label))
        .foregroundStyle(live ? Palette.wisteriaInk : hovered ? Palette.ink2 : Palette.ink3)
        .lineLimit(1)
        .truncationMode(.middle)
        .contentTransition(.opacity)
        .animation(.easeOut(duration: 0.24), value: title)
        .modifier(Shimmer(on: live))
      if live, tools.count > 1 {
        Text("第 \(tools.count) 步").font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(Palette.ink4)
      }
      if !live, failed > 0 {
        Text("\(failed) 步失败").font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk)
      }
      if !live, interrupted > 0 {
        Text("\(interrupted) 步中断").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
      }
      Image(systemName: "chevron.right")
        .font(.system(size: 8.5, weight: .semibold))
        .foregroundStyle(Palette.ink4)
        .rotationEffect(.degrees(open ? 90 : 0))
        .opacity(open || hovered ? 1 : 0.55)
    }
    .frame(height: 22)
    .contentShape(.rect)
  }

  private var title: String {
    if let running { return [running.doing, running.shortTarget].filter { !$0.isEmpty }.joined(separator: " ") }
    if thinking { return "正在思考" }
    return Step.summary(steps)
  }
}

/// A band of light that crosses live text, so work reads as under way without anything moving on the page.
private struct Shimmer: ViewModifier {
  let on: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var crossed = false

  func body(content: Content) -> some View {
    content.overlay {
      if on && !reduceMotion {
        GeometryReader { area in
          LinearGradient(colors: [.clear, Palette.paper.opacity(0.7), .clear], startPoint: .leading, endPoint: .trailing)
            .frame(width: 56)
            .offset(x: crossed ? area.size.width : -56)
            .animation(.linear(duration: 1.7).repeatForever(autoreverses: false), value: crossed)
            .onAppear { crossed = true }
        }
        .mask(content)
        .allowsHitTesting(false)
      }
    }
  }
}

/// One tool call: what, to what, and how it ended. It opens onto its output when it has any.
private struct StepRow: View {
  let step: Step
  @State private var open = TraceView.expanded
  @State private var hovered = false

  private var hasBody: Bool {
    switch step.kind {
    case .todo: !step.todos.isEmpty
    case .edit: !step.diff.isEmpty || !step.tool.output.isEmpty
    case .write: step.tool.arguments["content"]?.string?.isEmpty == false
    default: !step.tool.output.isEmpty
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button { open.toggle() } label: {
        HStack(spacing: 7) {
          icon.frame(width: 14)
          Text(step.verb).font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.ink2).fixedSize()
          Text(step.target)
            .font(.system(size: Metrics.label - 0.5, design: .monospaced))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
            .truncationMode(.middle)
          Spacer(minLength: 8)
          ForEach(Array(step.meta.enumerated()), id: \.offset) { _, meta in
            Text(meta.text).font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(color(meta.tone)).fixedSize()
          }
        }
        .padding(.horizontal, 6)
        .frame(height: 24)
        .background(hovered && hasBody ? Palette.hover : .clear, in: .rect(cornerRadius: 6))
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .disabled(!hasBody)
      .onHover { hovered = $0 }

      if open && hasBody {
        StepBody(step: step).padding(.leading, 27).padding(.trailing, 6).padding(.top, 2).padding(.bottom, 8).transition(.opacity)
      }
    }
    .padding(.horizontal, -6)
    .animation(.easeOut(duration: 0.16), value: open)
  }

  @ViewBuilder private var icon: some View {
    switch step.state {
    case .running: Spinner(size: 10)
    case .waiting: Image(systemName: "ellipsis").font(.system(size: 10)).foregroundStyle(Palette.fog)
    case .failed: Image(systemName: "exclamationmark.circle").font(.system(size: 10.5)).foregroundStyle(Palette.rose)
    case .interrupted: Image(systemName: "minus.circle").font(.system(size: 10.5)).foregroundStyle(Palette.ink4)
    case .done: Image(systemName: symbol).font(.system(size: 10.5)).foregroundStyle(Palette.ink3)
    }
  }

  private var symbol: String {
    switch step.kind {
    case .read: "doc.text"
    case .write: "square.and.pencil"
    case .edit: "plusminus"
    case .command, .process: "terminal"
    case .grep, .find: "magnifyingglass"
    case .webSearch, .webFetch: "globe"
    case .memory: "books.vertical"
    case .todo: "checklist"
    case .ask: "questionmark.bubble"
    case .plan: "list.bullet.rectangle"
    case .mcp, .other: "puzzlepiece.extension"
    }
  }
}

private func color(_ tone: StepMeta.Tone) -> Color {
  switch tone {
  case .quiet: Palette.ink4
  case .added: Palette.moss
  case .removed, .failed: Palette.roseInk
  }
}

/// A thought among the steps: three lines, and all of it on a click.
private struct ReasoningRow: View {
  let text: String
  @State private var open = false

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 7) {
      Image(systemName: "sparkle").font(.system(size: 9.5)).foregroundStyle(Palette.petal).frame(width: 14)
      Text(text)
        .font(.system(size: Metrics.label))
        .lineSpacing(4)
        .foregroundStyle(Palette.ink3)
        .lineLimit(open ? nil : 3)
        .textSelection(.enabled)
      Spacer(minLength: 0)
    }
    .padding(.vertical, 4)
    .contentShape(.rect)
    .onTapGesture { open.toggle() }
  }
}

// MARK: What a step opens onto

/// A step's output in the shape it has. Long output shows its first lines and the rest on request, so opening a step
/// never puts a scroll inside the scroll.
private struct StepBody: View {
  let step: Step

  var body: some View {
    switch step.kind {
    case .edit where !step.diff.isEmpty: Diff(lines: step.diff)
    case .write: Listing(text: step.tool.arguments["content"]?.string ?? "", numbered: true)
    case .read: Listing(text: step.tool.output, numbered: step.state == .done, failed: step.state == .failed)
    case .command, .process: Listing(text: step.tool.output, prompt: step.tool.arguments["command"]?.string.flatMap { $0.contains("\n") ? $0 : nil }, tail: true)
    case .grep, .find where step.state == .done: Hits(hits: step.hits)
    case .webSearch where !step.webResults.isEmpty: VStack(alignment: .leading, spacing: 10) { ForEach(step.webResults, id: \.url) { Page(page: $0, lines: 2) } }
    case .webFetch where step.webPage != nil: Page(page: step.webPage!, lines: 5)
    case .todo: Checklist(todos: step.todos)
    default: Listing(text: step.tool.output, failed: step.state == .failed)
    }
  }
}

/// Monospaced lines on the inset ground: a file, a terminal, or plain output.
private struct Listing: View {
  let text: String
  var numbered = false
  var prompt: String?
  /// A terminal is read from its end, so that is the part kept when it is long.
  var tail = false
  var failed = false
  @State private var all = false
  private let limit = 12

  var body: some View {
    let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init).trimmingEmptyEnd()
    let hidden = all ? 0 : max(0, lines.count - limit)
    let shown = Array(tail ? lines.suffix(lines.count - hidden) : lines.prefix(lines.count - hidden))
    let first = tail ? hidden + 1 : 1
    Inset {
      if let prompt {
        Text("$ ").foregroundStyle(Palette.ink4) + Text(prompt).foregroundStyle(Palette.ink2)
      }
      if tail && hidden > 0 { more(hidden, "前面还有") }
      ScrollView(.horizontal) {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 10, verticalSpacing: 3) {
          ForEach(Array(shown.enumerated()), id: \.offset) { index, line in
            GridRow {
              if numbered { Text(String(first + index)).foregroundStyle(Palette.ink4).gridColumnAlignment(.trailing) }
              Text(line.isEmpty ? " " : line).foregroundStyle(failed ? Palette.roseInk : Palette.ink2).fixedSize()
            }
          }
        }
      }
      if !tail && hidden > 0 { more(hidden, "还有") }
    }
  }

  private func more(_ count: Int, _ lead: String) -> some View {
    Button { all = true } label: { Text("\(lead) \(count) 行").foregroundStyle(Palette.wisteriaInk).contentShape(.rect) }.buttonStyle(.plain)
  }
}

/// A numbered diff: added and removed lines on a faint tint, with their sign, so colour is not the only signal.
private struct Diff: View {
  let lines: [DiffLine]

  var body: some View {
    Inset(padded: false) {
      ScrollView(.horizontal) {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
            HStack(spacing: 0) {
              Text(line.number.map(String.init) ?? "⋯").foregroundStyle(Palette.ink4).frame(width: 34, alignment: .trailing)
              Text(line.kind == .added ? "+" : line.kind == .removed ? "−" : " ").foregroundStyle(tint(line.kind)).frame(width: 18)
              Text(line.text.isEmpty ? " " : line.text).foregroundStyle(line.kind == .context ? Palette.ink3 : Palette.ink).fixedSize()
              Spacer(minLength: 12)
            }
            .frame(height: 19)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(line.kind == .added ? Palette.moss.opacity(0.16) : line.kind == .removed ? Palette.rose.opacity(0.1) : .clear)
          }
        }
        .padding(.vertical, 6)
        .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
      }
    }
  }

  private func tint(_ kind: DiffLine.Kind) -> Color {
    switch kind {
    case .added: Palette.moss
    case .removed: Palette.rose
    case .context, .gap: Palette.ink4
    }
  }
}

/// What a search found, by file.
private struct Hits: View {
  let hits: SearchHits
  @State private var all = false
  private let limit = 6

  var body: some View {
    let files = all ? hits.files : Array(hits.files.prefix(limit))
    Inset {
      if hits.files.isEmpty { Text("没有找到").foregroundStyle(Palette.ink4) }
      ForEach(Array(files.enumerated()), id: \.offset) { _, file in
        VStack(alignment: .leading, spacing: 3) {
          Text(file.path).foregroundStyle(Palette.ink2).lineLimit(1).truncationMode(.middle)
          ForEach(Array(file.lines.enumerated()), id: \.offset) { _, line in
            HStack(alignment: .firstTextBaseline, spacing: 10) {
              Text(String(line.number)).foregroundStyle(Palette.ink4).frame(width: 28, alignment: .trailing)
              Text(line.text.trimmingCharacters(in: .whitespaces)).foregroundStyle(Palette.ink3).lineLimit(1)
            }
          }
        }
        .padding(.bottom, file.lines.isEmpty ? 0 : 3)
      }
      if !all && hits.files.count > limit {
        Button { all = true } label: { Text("还有 \(hits.files.count - limit) 个文件").foregroundStyle(Palette.wisteriaInk) }.buttonStyle(.plain)
      }
      if let more = hits.more { Text(more).foregroundStyle(Palette.ink4) }
    }
  }
}

/// A web page: its title, where it is, and some of what it says.
private struct Page: View {
  let page: WebResult
  let lines: Int

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      if let url = URL(string: page.url) {
        Link(destination: url) { Text(page.title.isEmpty ? Step.address(page.url) : page.title).font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.wisteriaInk).lineLimit(1) }
          .pointerStyle(.link)
      }
      Text(Step.address(page.url)).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).lineLimit(1).truncationMode(.middle)
      if !page.snippet.isEmpty {
        Text(page.snippet).font(.system(size: Metrics.label)).lineSpacing(3.5).foregroundStyle(Palette.ink3).lineLimit(lines).textSelection(.enabled).padding(.top, 1)
      }
    }
  }
}

/// A task list: done is struck through and checked, the one under way carries the accent.
struct Checklist: View {
  let todos: [Todo]

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      ForEach(Array(todos.enumerated()), id: \.offset) { _, todo in
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Group {
            switch todo.status {
            case .completed: Image(systemName: "checkmark.circle.fill").foregroundStyle(Palette.moss)
            case .inProgress: Image(systemName: "circle.dotted.circle").foregroundStyle(Palette.wisteria)
            case .pending: Image(systemName: "circle").foregroundStyle(Palette.line2)
            }
          }
          .font(.system(size: 11))
          .frame(width: 14)
          Text(todo.content)
            .font(.system(size: Metrics.label, weight: todo.status == .inProgress ? .medium : .regular))
            .foregroundStyle(todo.status == .completed ? Palette.ink4 : todo.status == .inProgress ? Palette.ink : Palette.ink2)
            .strikethrough(todo.status == .completed, color: Palette.ink4)
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(todo.status == .completed ? "已完成" : todo.status == .inProgress ? "进行中" : "未开始")
      }
    }
  }
}

/// The inset ground a step's output sits on, as a code block does in a reply.
private struct Inset<Content: View>: View {
  var padded = true
  @ViewBuilder let content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: 5) { content }
      .font(.system(size: Metrics.meta, design: .monospaced))
      .textSelection(.enabled)
      .padding(.horizontal, padded ? 10 : 0)
      .padding(.vertical, padded ? 8 : 0)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Palette.well, in: .rect(cornerRadius: Metrics.smallRadius))
      .clipShape(.rect(cornerRadius: Metrics.smallRadius))
  }
}

private extension Array where Element == String {
  func trimmingEmptyEnd() -> [String] {
    var out = self
    while out.last?.isEmpty == true { out.removeLast() }
    return out
  }
}
