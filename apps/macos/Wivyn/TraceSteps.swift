import KubaiIcons
import SwiftUI
import WivynKit

/// What kind of step it was and how it stands, on a small tile: the same tile in the pile on the closed line and at
/// the head of its row.
struct StepTile: View {
  let step: Step

  var body: some View {
    Group {
      switch step.state {
      case .running:
        WivynIcon(icon, size: 11.5, color: Palette.wisteriaInk, emphasized: true, background: Palette.wisteriaSoft, active: true)
      case .waiting:
        WivynIcon(.moreHorizontal, size: 11.5, color: Palette.fog, background: Palette.surface)
      case .failed:
        WivynIcon(.exclamationMark, size: 11.5, color: Palette.rose, strokeWidth: 2.0, background: Palette.surface)
      case .interrupted:
        WivynIcon(.minus, size: 11.5, color: Palette.ink4, background: Palette.surface)
      case .done:
        WivynIcon(icon, size: 11.5, color: Palette.wisteriaInk, background: Palette.surface)
      }
    }
    .frame(width: Metrics.traceMark, height: Metrics.traceMark)
    .background(step.state == .running ? Palette.wisteriaSoft : Palette.surface,
      in: .rect(cornerRadius: Metrics.traceTileRadius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.traceTileRadius)
      .strokeBorder(step.state == .running ? Palette.petal.opacity(0.65) : Palette.line2, lineWidth: 0.5))
  }

  private var icon: KubaiLineName {
    if step.isImageGeneration { return .image }
    return switch step.kind {
    case .read: .fileText
    case .write: .squarePen
    case .edit: .diff
    case .command, .process: .terminal
    case .grep, .find: .search
    case .lsp:
      switch step.tool.arguments["action"]?.string {
      case "definition": .cornerDownRight
      case "references": .link
      case "symbols": .listTree
      case "diagnostics": .shieldCheck
      default: .braces
      }
    case .webSearch, .webFetch: .globe
    case .memory: .bookStack
    case .todo: .listChecks
    case .ask: .messageCircleQuestion
    case .plan: .listTodo
    case .task: .gitBranch
    case .mcp, .other: .puzzle
    }
  }
}

/// One tool call: its tile, what was done to what, and how it ended. It opens onto its output when it has any.
struct StepRow: View {
  let step: Step
  let space: Namespace.ID
  var inPile = false
  var traceExpanded = true
  var active = false
  @State private var open = TraceView.expanded
  @State private var bodyMounted = TraceView.expanded
  @State private var revealed = TraceView.expanded

  private var hasBody: Bool {
    switch step.kind {
    case .todo: !step.todos.isEmpty
    case .edit: !step.diff.isEmpty || !step.tool.output.isEmpty
    case .write: step.tool.arguments["content"]?.string?.isEmpty == false
    default: !step.tool.output.isEmpty
    }
  }

  private static let stepToggleDuration: Double = 0.28

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        let anim = Motion.spring(Self.stepToggleDuration) ?? Motion.leave
        if open {
          withAnimation(anim) { open = false }
        } else {
          withAnimation(anim) {
            bodyMounted = true
            open = true
          }
        }
      } label: {
        HStack(spacing: 8) {
          if inPile {
            if traceExpanded {
              StepTile(step: step)
                .matchedGeometryEffect(id: step.tool.seq, in: space)
                .anchorPreference(key: TraceActivityAnchors.self, value: .bounds) { active ? ["active": $0] : [:] }
                .transition(.opacity)
            } else {
              Color.clear.frame(width: Metrics.traceMark, height: Metrics.traceMark)
            }
          } else {
            StepTile(step: step)
              .anchorPreference(key: TraceActivityAnchors.self, value: .bounds) { active ? ["active": $0] : [:] }
              .offset(y: revealed ? 0 : -4)
              .opacity(revealed ? 1 : 0)
          }
          Group {
            Text(step.state == .running ? step.doing : step.verb).font(.system(size: Metrics.label + 0.5, weight: .medium))
              .foregroundStyle(active ? Palette.wisteriaInk : Palette.ink2).fixedSize()
            Text(step.target)
              .font(.system(size: Metrics.label, design: .monospaced))
              .foregroundStyle(active ? Palette.wisteriaInk : Palette.ink3)
              .lineLimit(1)
              .truncationMode(.middle)
            Spacer(minLength: 8)
            ForEach(Array(step.meta.enumerated()), id: \.offset) { _, meta in
              Text(meta.text).font(.system(size: Metrics.meta, design: .monospaced)).foregroundStyle(color(meta.tone)).fixedSize()
            }
            WivynIcon(.chevronRight, size: 10.5, color: Palette.ink4, background: Palette.paper)
              .rotationEffect(.degrees(open ? 90 : 0))
              .opacity(hasBody ? 1 : 0)
          }
          .offset(y: revealed ? 0 : -4)
          .opacity(revealed ? 1 : 0)
        }
        .padding(.horizontal, 6)
        .frame(height: Metrics.traceRow)
        .background {
          if active {
            LinearGradient(colors: [Palette.wisteriaSoft.opacity(0.6), Palette.wisteriaSoft.opacity(0)],
              startPoint: .leading, endPoint: .trailing).padding(.leading, 30)
          }
        }
        .modifier(Haze(active: hasBody, instant: true))
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      // Not `disabled`, which greys the label: a step without output is no lesser, it just does not open.
      .allowsHitTesting(hasBody)

      if bodyMounted && hasBody {
        AnimatedCollapse(
          expanded: open,
          initiallyExpanded: TraceView.expanded,
          duration: Self.stepToggleDuration,
          clipsToBounds: true,
          fadeContent: true,
          onCollapseComplete: {
            if !open { bodyMounted = false }
          }
        ) {
          StepBody(step: step).padding(.leading, 30).padding(.trailing, 6).padding(.top, 2).padding(.bottom, 6)
        }
      }
    }
    .onAppear {
      if traceExpanded && !revealed {
        withAnimation(Motion.spring(TraceView.toggleDuration) ?? Motion.leave) { revealed = true }
      }
    }
    .onChange(of: traceExpanded) { _, expanded in
      withAnimation(Motion.spring(TraceView.toggleDuration) ?? Motion.leave) { revealed = expanded }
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
struct ReasoningRow: View {
  let text: String
  var traceExpanded = true
  var active = false
  @State private var open = false
  @State private var revealed = TraceView.expanded

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      WivynIcon(.sparkle, size: 11.5, color: active ? Palette.wisteriaInk : Palette.petal, emphasized: active, background: Palette.well, active: active)
        .frame(width: Metrics.traceMark, height: Metrics.traceMark)
        .background(Palette.well)
        .anchorPreference(key: TraceActivityAnchors.self, value: .bounds) { active ? ["active": $0] : [:] }
      Text(text)
        .font(.system(size: Metrics.label))
        .lineSpacing(4)
        .foregroundStyle(Palette.ink3)
        .lineLimit(open ? nil : 3)
        .textSelection(.enabled)
      Spacer(minLength: 0)
    }
    .padding(.vertical, 7).padding(.horizontal, 6)
    .offset(y: revealed ? 0 : -4)
    .opacity(revealed ? 1 : 0)
    .contentShape(.rect)
    .onTapGesture { open.toggle() }
    .onAppear {
      if traceExpanded && !revealed {
        withAnimation(Motion.spring(TraceView.toggleDuration) ?? Motion.leave) { revealed = true }
      }
    }
    .onChange(of: traceExpanded) { _, expanded in
      withAnimation(Motion.spring(TraceView.toggleDuration) ?? Motion.leave) { revealed = expanded }
    }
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
    case .grep where step.state == .done, .find where step.state == .done: Hits(hits: step.hits)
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
        Text("\(Text("$ ").foregroundStyle(Palette.ink4))\(Text(prompt).foregroundStyle(Palette.ink2))")
      }
      if tail && hidden > 0 { more(hidden, "earlier") }
      SidewaysScroll {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 10, verticalSpacing: 3) {
          ForEach(Array(shown.enumerated()), id: \.offset) { index, line in
            let parsed = numbered ? Self.parseNumbered(line) : nil
            let displayNumber = parsed?.number ?? (first + index)
            let displayText = parsed?.text ?? line
            GridRow {
              if numbered { Text(String(displayNumber)).foregroundStyle(Palette.ink4).gridColumnAlignment(.trailing) }
              Text(displayText.isEmpty ? " " : displayText).foregroundStyle(failed ? Palette.roseInk : Palette.ink2).fixedSize()
            }
          }
        }
      }
      if !tail && hidden > 0 { more(hidden, "more") }
    }
  }

  private static func parseNumbered(_ line: String) -> (number: Int, text: String)? {
    guard let match = line.wholeMatch(of: /\s*(\d+)\| ?(.*)/), let number = Int(match.1) else { return nil }
    return (number, String(match.2))
  }

  private func more(_ count: Int, _ which: String) -> some View {
    Button { all = true } label: { Text("\(count) \(which) \(count == 1 ? "line" : "lines")").foregroundStyle(Palette.wisteriaInk).contentShape(.rect) }.buttonStyle(.plain)
  }
}

/// A numbered diff: added and removed lines on a faint tint, with their sign, so colour is not the only signal.
private struct Diff: View {
  let lines: [DiffLine]

  var body: some View {
    Inset(padded: false) {
      SidewaysScroll(fillsWidth: true) {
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
      if hits.files.isEmpty { Text("No matches").foregroundStyle(Palette.ink4) }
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
        Button { all = true } label: { Text("\(hits.files.count - limit) more \(hits.files.count - limit == 1 ? "file" : "files")").foregroundStyle(Palette.wisteriaInk) }.buttonStyle(.plain)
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
      HStack(spacing: 4) {
        Text(Step.address(page.url)).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).lineLimit(1).truncationMode(.middle)
        if let provider = page.provider {
          Text("· \(Self.providerLabel(provider))").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).fixedSize()
        }
      }
      if !page.snippet.isEmpty {
        Text(page.snippet).font(.system(size: Metrics.label)).lineSpacing(3.5).foregroundStyle(Palette.ink3).lineLimit(lines).textSelection(.enabled).padding(.top, 1)
      }
    }
  }

  private static func providerLabel(_ raw: String) -> String {
    switch raw.lowercased() {
    case "exa": "Exa"
    case "tavily": "Tavily"
    default: raw.prefix(1).uppercased() + raw.dropFirst()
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
            case .completed: WivynIcon(.circleCheck, size: 13, color: Palette.moss, emphasized: true, background: Palette.well)
            case .inProgress: WivynIcon(.circleDotDashed, size: 13, color: Palette.wisteria, background: Palette.well, active: true)
            case .pending: WivynIcon(.circle, size: 13, color: Palette.line2, background: Palette.well)
            }
          }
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
      .padding(.horizontal, padded ? 12 : 0)
      .padding(.vertical, padded ? 10 : 0)
      .frame(maxWidth: .infinity, alignment: .leading)
      // The run it belongs to is a well already, so the output lies on paper inside it.
      .background(Palette.paper, in: .rect(cornerRadius: Metrics.smallRadius))
      .clipShape(.rect(cornerRadius: Metrics.smallRadius))
      .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(Palette.line, lineWidth: 0.5))
  }
}

private extension Array where Element == String {
  func trimmingEmptyEnd() -> [String] {
    var out = self
    while out.last?.isEmpty == true { out.removeLast() }
    return out
  }
}
