import SwiftUI
import WivynKit

/// A run of reasoning and tool calls between two messages, on one line: while it works the line says what is being
/// done now and changes in place; once settled it says what was done, after a small pile of tiles, one for each of
/// the last steps. Opened, the pile comes apart, each tile going to the head of its own row, and the run becomes a
/// shallow well; a row opens onto its output. Nothing here grows the transcript unless the owner asks.
/// The words of a run are English (verbs, counts, states): they sit among paths and commands.
struct TraceView: View, Equatable {
  let steps: [TranscriptItem]
  var turnThinking = false

  nonisolated static func == (lhs: TraceView, rhs: TraceView) -> Bool {
    lhs.steps == rhs.steps && lhs.turnThinking == rhs.turnThinking
  }
  /// `-expand YES` opens every trace and step, for looking at them all in one screenshot.
  static let expanded = UserDefaults.standard.bool(forKey: "expand")
  @State private var open = TraceView.expanded
  @State private var clock = AgentWorkClock()
  @State private var visible = false
  @Environment(\.appearsActive) private var appearsActive
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Namespace private var space

  private var hasSteps: Bool { !steps.isEmpty }
  private var isExpanded: Bool { open && hasSteps }
  private var tools: [Step] { steps.compactMap { if case .tool(let tool) = $0 { Step(tool) } else { nil } } }
  private var running: Step? { tools.last { $0.state == .running } }
  private var lastReasoningLive: Bool { if case .reasoning(let reasoning) = steps.last { reasoning.live } else { false } }
  private var thinking: Bool { lastReasoningLive || (turnThinking && running == nil) }
  private var live: Bool { running != nil || thinking }
  /// A new live step acknowledges a state change; streamed text alone does not retrigger the particles.
  private var activity: Int? { running?.tool.seq ?? (thinking ? (steps.last?.seq ?? -1) : nil) }
  private var failed: Int { tools.count { $0.state == .failed } }
  private var interrupted: Int { tools.count { $0.state == .interrupted } }
  /// The steps that have ended, the last few of them: what the pile on the closed line is made of.
  private var pile: [Step] { tools.filter { $0.state != .running && $0.state != .waiting }.suffix(5) }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        if hasSteps {
          withAnimation(open ? (Motion.spring(0.26) ?? Motion.leave) : (Motion.spring(0.34) ?? Motion.leave)) {
            open.toggle()
          }
        }
      } label: { header }
        .buttonStyle(.plain)
        .allowsHitTesting(hasSteps)
        .accessibilityLabel(isExpanded ? "收起步骤" : "展开步骤")
        .accessibilityValue(title)

      if let generating = running, generating.isImageGeneration {
        ImageGenerationCard(step: generating)
          .padding(.horizontal, 8)
          .padding(.top, 6)
          .padding(.bottom, isExpanded ? 6 : 2)
          .transition(.mist(blur: 6, scale: 0.98))
      }

      if isExpanded {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(Array(steps.enumerated()), id: \.element.seq) { order, step in
            switch step {
            case .tool(let tool): StepRow(step: Step(tool), order: order, space: space, active: running?.tool.seq == tool.seq)
            case .reasoning(let reasoning) where !reasoning.text.isEmpty:
              ReasoningRow(text: reasoning.text, active: reasoning.live && running == nil)
            default: EmptyView()
            }
          }
        }
        .padding(.horizontal, 4).padding(.bottom, 4)
        .clipped()
        .transition(.asymmetric(insertion: .opacity.combined(with: .offset(y: -4)), removal: .opacity))
      }
    }
    .backgroundPreferenceValue(TraceActivityAnchors.self) { anchors in
      if isExpanded && live {
        GeometryReader { area in
          if let source = anchors["source"], let destination = anchors["active"] {
            TraceActivityFlow(source: area[source], destination: area[destination])
          }
        }
        .transition(.opacity)
      }
    }
    .background(Palette.well.opacity(isExpanded ? 1 : 0), in: .rect(cornerRadius: Metrics.traceRadius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.traceRadius).strokeBorder(Palette.line.opacity(isExpanded ? 1 : 0), lineWidth: 0.5))
    .clipShape(.rect(cornerRadius: Metrics.traceRadius))
    // The line's own inset is taken back, so closed its words start where the reply's do.
    .padding(.horizontal, -8)
    .animation(isExpanded ? Motion.spring(0.34) ?? Motion.leave : Motion.spring(0.24) ?? Motion.leave, value: isExpanded)
    .animation(Motion.spring(0.32) ?? Motion.leave, value: pile.map(\.tool.seq))
    .animation(Motion.spring(0.32) ?? Motion.leave, value: live)
    .environment(clock)
    .onAppear { visible = true }
    .onDisappear { visible = false; clock.setRunning(false) }
    .onChange(of: visible && live && appearsActive && !reduceMotion, initial: true) { _, active in
      clock.setRunning(active)
    }
    .onChange(of: activity, initial: true) { _, step in
      if step != nil && !reduceMotion { clock.trigger() }
    }
  }

  private var header: some View {
    HStack(spacing: 8) {
      if live {
        AgentWorkIndicator().frame(width: Metrics.traceMark, height: Metrics.traceMark)
          .anchorPreference(key: TraceActivityAnchors.self, value: .bounds) { ["source": $0] }
          .transition(.mist(blur: 3, scale: 0.5))
      }
      if !isExpanded && !pile.isEmpty {
        // Overlapped only as far as each tile's margin, so every symbol stays whole.
        HStack(spacing: -3) {
          ForEach(pile, id: \.tool.seq) { step in
            StepTile(step: step).matchedGeometryEffect(id: step.tool.seq, in: space).zIndex(-Double(step.tool.seq))
              .transition(.mist(blur: 3, scale: 0.5))
          }
        }
      }
      ZStack(alignment: .leading) {
        Text(title)
          .font(.system(size: Metrics.ui, weight: .medium))
          .foregroundStyle(live ? Palette.wisteriaInk : Palette.ink2)
          .lineLimit(1)
          .truncationMode(.middle)
          .id(title)
          .transition(.asymmetric(insertion: .mist(blur: 4, y: 6), removal: .mist(blur: 4, y: -6)))
      }
      .animation(Motion.spring(0.3) ?? Motion.leave, value: title)
      .modifier(Shimmer(on: live))
      Spacer(minLength: 12)
      Group {
        if live, tools.count > 1 {
          Text("step \(tools.count)").foregroundStyle(Palette.ink4).contentTransition(.numericText(value: Double(tools.count)))
        }
        if !live, failed > 0 { Text("\(failed) failed").foregroundStyle(Palette.roseInk) }
        if !live, interrupted > 0 { Text("\(interrupted) interrupted").foregroundStyle(Palette.ink4) }
        if !live, tools.count > 1 { Text("\(tools.count) steps").foregroundStyle(Palette.ink4) }
      }
      .font(.system(size: Metrics.meta, design: .monospaced))
      .animation(Motion.spring(0.3) ?? Motion.leave, value: tools.count)
      Image(systemName: "chevron.right")
        .font(.system(size: 8.5, weight: .semibold))
        .foregroundStyle(Palette.ink4)
        .rotationEffect(.degrees(isExpanded ? 90 : 0))
        .opacity(hasSteps ? 1 : 0)
    }
    .padding(.horizontal, 8)
    .frame(height: Metrics.traceHeader)
    .modifier(Haze(radius: 9, active: hasSteps))
    .contentShape(.rect)
  }

  private var title: String {
    if let running { return [running.doing, running.shortTarget].filter { !$0.isEmpty }.joined(separator: " ") }
    if thinking { return "Thinking" }
    return Step.summary(steps)
  }
}

/// A band of light crosses live text on the trace's own clock.
private struct Shimmer: ViewModifier {
  let on: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(AgentWorkClock.self) private var clock

  func body(content: Content) -> some View {
    content.overlay {
      if on && !reduceMotion {
        TimelineView(.animation(paused: !clock.isRunning)) { timeline in
          let phase = AgentParticleGeometry.wrap(clock.time(at: timeline.date) - 0.2,
            duration: Metrics.traceFlowPeriod) / Metrics.traceFlowPeriod
          GeometryReader { area in
            LinearGradient(colors: [.clear, Palette.agentFlowSilver.opacity(0.60), .clear], startPoint: .leading, endPoint: .trailing)
              .frame(width: Metrics.traceGleamWidth)
              .offset(x: (area.size.width + Metrics.traceGleamWidth) * phase - Metrics.traceGleamWidth)
          }
        }
        .mask(content)
        .allowsHitTesting(false)
      }
    }
  }
}

/// What kind of step it was and how it stands, on a small tile: the same tile in the pile on the closed line and at
/// the head of its row.
private struct StepTile: View {
  let step: Step

  var body: some View {
    Group {
      switch step.state {
      case .running:
        Image(systemName: symbol).foregroundStyle(Palette.wisteriaInk)
          .overlay { TraceToolSheen().mask(Image(systemName: symbol)) }
      case .waiting: Image(systemName: "ellipsis").foregroundStyle(Palette.fog)
      case .failed: Image(systemName: "exclamationmark").foregroundStyle(Palette.rose)
      case .interrupted: Image(systemName: "minus").foregroundStyle(Palette.ink4)
      case .done: Image(systemName: symbol).foregroundStyle(Palette.wisteriaInk)
      }
    }
    .font(.system(size: 9.5, weight: .medium))
    .frame(width: Metrics.traceMark, height: Metrics.traceMark)
    .background(step.state == .running ? Palette.wisteriaSoft : Palette.surface,
      in: .rect(cornerRadius: Metrics.traceTileRadius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.traceTileRadius)
      .strokeBorder(step.state == .running ? Palette.petal.opacity(0.65) : Palette.line2, lineWidth: 0.5))
  }

  private var symbol: String {
    if step.isImageGeneration { return "photo.artframe" }
    return switch step.kind {
    case .read: "doc.text"
    case .write: "square.and.pencil"
    case .edit: "plusminus"
    case .command, .process: "terminal"
    case .grep, .find: "magnifyingglass"
    case .lsp:
      switch step.tool.arguments["action"]?.string {
      case "definition": "arrow.turn.down.right"
      case "references": "link"
      case "symbols": "list.bullet.indent"
      case "diagnostics": "checkmark.shield"
      default: "curlybraces"
      }
    case .webSearch, .webFetch: "globe"
    case .memory: "books.vertical"
    case .todo: "checklist"
    case .ask: "questionmark.bubble"
    case .plan: "list.bullet.rectangle"
    case .task: "arrow.triangle.branch"
    case .mcp, .other: "puzzlepiece.extension"
    }
  }
}

/// One tool call: its tile, what was done to what, and how it ended. It opens onto its output when it has any.
private struct StepRow: View {
  let step: Step
  /// Its place in the run: the rows come into focus one after another as the run opens.
  let order: Int
  let space: Namespace.ID
  var active = false
  @State private var open = TraceView.expanded
  @State private var shown = false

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
        HStack(spacing: 8) {
          StepTile(step: step).matchedGeometryEffect(id: step.tool.seq, in: space)
            .anchorPreference(key: TraceActivityAnchors.self, value: .bounds) { active ? ["active": $0] : [:] }
          Group {
            Text(step.state == .running ? step.doing : step.verb).font(.system(size: Metrics.label, weight: .medium))
              .foregroundStyle(active ? Palette.wisteriaInk : Palette.ink2).fixedSize()
            Text(step.target)
              .font(.system(size: Metrics.label - 0.5, design: .monospaced))
              .foregroundStyle(active ? Palette.wisteriaInk : Palette.ink3)
              .lineLimit(1)
              .truncationMode(.middle)
            Spacer(minLength: 8)
            ForEach(Array(step.meta.enumerated()), id: \.offset) { _, meta in
              Text(meta.text).font(.system(size: Metrics.meta, design: .monospaced)).foregroundStyle(color(meta.tone)).fixedSize()
            }
            Image(systemName: "chevron.right").font(.system(size: 7.5, weight: .semibold)).foregroundStyle(Palette.ink4)
              .rotationEffect(.degrees(open ? 90 : 0))
              .opacity(hasBody ? 1 : 0)
          }
          .modifier(Mist(blur: shown ? 0 : 4, y: shown ? 0 : -5, opacity: shown ? 1 : 0))
        }
        .padding(.horizontal, 4)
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

      if open && hasBody {
        StepBody(step: step).padding(.leading, 30).padding(.trailing, 4).padding(.top, 2).padding(.bottom, 6)
          .transition(.mist(blur: 5, y: -4))
      }
    }
    .animation(Motion.reveal ?? Motion.leave, value: open)
    .onAppear {
      withAnimation((Motion.spring(0.32) ?? Motion.leave).delay(Double(min(order, 8)) * 0.045 * Motion.slow)) { shown = true }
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
  var active = false
  @State private var open = false

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: "sparkle").font(.system(size: 9.5))
        .foregroundStyle(active ? Palette.wisteriaInk : Palette.petal)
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
    .padding(.vertical, 5).padding(.horizontal, 4)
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
