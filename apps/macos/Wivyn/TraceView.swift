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
  /// Symmetric duration for both expand and collapse so height, tiles, well, and rows move on the same spring.
  static let toggleDuration: Double = 0.30
  @State private var open = TraceView.expanded
  @State private var bodyMounted = TraceView.expanded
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
  /// The steps that have ended, the last few of them, newest first: what the pile on the closed line is made of and
  /// the order the expanded rows unfold in, so each tile lands on the first row that belongs to it.
  private var pile: [Step] { Array(tools.filter { $0.state != .running && $0.state != .waiting }.suffix(5).reversed()) }

  var body: some View {
    let pileSeqs = Set(pile.map(\.tool.seq))
    VStack(alignment: .leading, spacing: 0) {
      Button {
        guard hasSteps else { return }
        let anim = Motion.spring(Self.toggleDuration) ?? Motion.leave
        if open {
          withAnimation(anim) {
            open = false
          }
        } else {
          withAnimation(anim) {
            bodyMounted = true
            open = true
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

      if bodyMounted && hasSteps {
        AnimatedCollapse(
          expanded: isExpanded,
          initiallyExpanded: TraceView.expanded,
          duration: Self.toggleDuration,
          clipsToBounds: false,
          fadeContent: false,
          onCollapseComplete: {
            if !open { bodyMounted = false }
          }
        ) {
          VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(steps.reversed().enumerated()), id: \.element.seq) { _, step in
              switch step {
              case .tool(let tool):
                StepRow(
                  step: Step(tool),
                  space: space,
                  inPile: pileSeqs.contains(tool.seq),
                  traceExpanded: isExpanded,
                  active: running?.tool.seq == tool.seq
                )
              case .reasoning(let reasoning) where !reasoning.text.isEmpty:
                ReasoningRow(
                  text: reasoning.text,
                  traceExpanded: isExpanded,
                  active: reasoning.live && running == nil
                )
              default: EmptyView()
              }
            }
          }
          .padding(.horizontal, 6).padding(.bottom, 6)
        }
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
            StepTile(step: step)
              .matchedGeometryEffect(id: step.tool.seq, in: space)
              .zIndex(-Double(step.tool.seq))
              .transition(.opacity)
          }
        }
      }
      ZStack(alignment: .leading) {
        Text(title)
          .font(.system(size: Metrics.ui + 0.5, weight: .medium))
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
        .font(Typeface.ui(8.5, weight: .semibold))
        .foregroundStyle(Palette.ink4)
        .rotationEffect(.degrees(isExpanded ? 90 : 0))
        .opacity(hasSteps ? 1 : 0)
    }
    .padding(.horizontal, 10)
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

/// A band of light crosses live text on Core Animation's Render Server (zero main-thread ticks).
private struct Shimmer: ViewModifier {
  let on: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(AgentWorkClock.self) private var clock

  func body(content: Content) -> some View {
    content.overlay {
      if on && !reduceMotion {
        SheenSweepLayerView(
          isRunning: clock.isRunning,
          period: Metrics.traceFlowPeriod,
          sweepDuration: Metrics.traceFlowPeriod,
          bandWidth: Metrics.traceGleamWidth,
          silverOpacity: 0.60
        )
        .mask(content)
        .allowsHitTesting(false)
      }
    }
  }
}

