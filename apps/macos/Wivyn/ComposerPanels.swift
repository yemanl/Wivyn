import AppKit
import SwiftUI
import WivynKit

/// How long Wivyn thinks before it answers, kept per model in `config.json` and per conversation in the core.
enum Thinking: Int, CaseIterable, Identifiable {
  case off, minimal, low, medium, high, xhigh, max, ultra
  var id: Self { self }

  static let fallbackStops: [Thinking] = [.off, .low, .medium, .high, .max]

  static func stops(for levels: [ThinkingLevel]?) -> [Thinking] {
    guard let levels, !levels.isEmpty else { return fallbackStops }
    var seen = Set<Thinking>()
    let mapped = levels.map(Thinking.init).filter { seen.insert($0).inserted }
    return mapped.isEmpty ? fallbackStops : mapped
  }

  static func defaultStop(in stops: [Thinking]) -> Thinking {
    if stops.contains(.medium) { return .medium }
    if stops.contains(.high) { return .high }
    if stops.contains(.low) { return .low }
    if stops.contains(.minimal) { return .minimal }
    return stops.first(where: { $0 != .off }) ?? stops.first ?? .medium
  }

  init(_ level: ThinkingLevel?) {
    switch level {
    case .off: self = .off
    case .minimal: self = .minimal
    case .low: self = .low
    case .medium, nil: self = .medium
    case .high: self = .high
    case .xhigh: self = .xhigh
    case .max: self = .max
    case .ultra: self = .ultra
    }
  }

  var protocolLevel: ThinkingLevel {
    switch self {
    case .off: .off
    case .minimal: .minimal
    case .low: .low
    case .medium: .medium
    case .high: .high
    case .xhigh: .xhigh
    case .max: .max
    case .ultra: .ultra
    }
  }

  /// In English, as the makers name them.
  var title: String {
    switch self {
    case .off: "Off"
    case .minimal: "Minimal"
    case .low: "Low"
    case .medium: "Medium"
    case .high: "High"
    case .xhigh: "XHigh"
    case .max: "Max"
    case .ultra: "Ultra"
    }
  }

  /// On the rail and scale, where stops share a compact cadence.
  var short: String {
    switch self {
    case .minimal: "Min"
    case .medium: "Med"
    default: title
    }
  }

  /// Quiet Chinese hint shown in the thinking panel header.
  var note: String {
    switch self {
    case .off: "直接回答"
    case .minimal: "极简思考"
    case .low: "轻度思考"
    case .medium: "均衡推演"
    case .high: "深度拆解"
    case .xhigh: "极致思考"
    case .max: "穷尽推演"
    case .ultra: "超维推演"
    }
  }
}

// MARK: Floating

/// A panel that floats just above what opened it. Drawn by the app rather than as a system popover, whose glass and
/// arrow belong to no theme. A click anywhere outside closes it.
private struct Floating<Panel: View>: ViewModifier {
  let open: Bool
  let edge: HorizontalAlignment
  /// As wide as what it floats over, rather than as wide as its content.
  let fill: Bool
  let close: (NSEvent) -> Void
  @ViewBuilder let panel: Panel

  private var anchor: UnitPoint {
    switch edge {
    case .trailing: .bottomTrailing
    case .center: .bottom
    default: .bottomLeading
    }
  }

  func body(content: Content) -> some View {
    // A line along the top of what opened it; the panel stands on that line and grows out of its anchor corner.
    content.overlay(alignment: .top) {
      Color.clear.frame(maxWidth: .infinity).frame(height: 0).overlay(alignment: Alignment(horizontal: edge, vertical: .bottom)) {
        AnchoredPanel(isPresented: open, anchor: anchor) {
          panel
            .frame(maxWidth: fill ? .infinity : nil, alignment: .leading)
            .fixedSize(horizontal: !fill, vertical: true)
        }
        .background {
          if open { OutsideClick(action: close) }
        }
        .padding(.bottom, 8)
      }
    }
  }
}

extension View {
  func floating(_ open: Bool, edge: HorizontalAlignment = .leading, fill: Bool = false, close: @escaping (NSEvent) -> Void, @ViewBuilder panel: () -> some View) -> some View {
    modifier(Floating(open: open, edge: edge, fill: fill, close: close, panel: panel))
  }
}

/// Watches for a press outside the view it backs.
private struct OutsideClick: NSViewRepresentable {
  let action: (NSEvent) -> Void

  func makeNSView(context: Context) -> Watcher { Watcher() }
  func updateNSView(_ view: Watcher, context: Context) { view.action = action }
  static func dismantleNSView(_ view: Watcher, coordinator: ()) { view.stop() }

  final class Watcher: NSView {
    var action: ((NSEvent) -> Void)?
    private var monitor: Any?
    private var moveMonitor: Any?
    private var tracking: NSTrackingArea?

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      stop()
      guard window != nil else { return }
      PanelCover.panels.append(self)
      let area = NSTrackingArea(
        rect: .zero,
        options: [.mouseEnteredAndExited, .mouseMoved, .cursorUpdate, .activeInKeyWindow, .inVisibleRect],
        owner: self,
        userInfo: nil
      )
      addTrackingArea(area)
      tracking = area
      monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
        if let self, event.window === window, !bounds.contains(convert(event.locationInWindow, from: nil)) { action?(event) }
        return event
      }
      moveMonitor = NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged]) { [weak self] event in
        if let self, event.window === window, bounds.contains(convert(event.locationInWindow, from: nil)) {
          NSCursor.arrow.set()
        }
        return event
      }
    }

    override func layout() {
      super.layout()
      window?.invalidateCursorRects(for: self)
    }

    override func cursorUpdate(with event: NSEvent) { NSCursor.arrow.set() }
    override func mouseMoved(with event: NSEvent) { NSCursor.arrow.set() }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .arrow) }

    func stop() {
      PanelCover.panels.removeAll { $0 === self }
      if let tracking { removeTrackingArea(tracking) }
      tracking = nil
      if let monitor { NSEvent.removeMonitor(monitor) }
      monitor = nil
      if let moveMonitor { NSEvent.removeMonitor(moveMonitor) }
      moveMonitor = nil
    }
  }
}

/// The panels on screen. A text view lying under one must not show its I-beam through it, so the app's text views ask
/// here before they set their cursor.
@MainActor enum PanelCover {
  fileprivate static var panels: [NSView] = []

  static func covers(_ event: NSEvent) -> Bool {
    panels.contains { $0.window === event.window && $0.bounds.contains($0.convert(event.locationInWindow, from: nil)) }
  }
}

/// One row of a panel's list. The highlight follows the pointer, as in a menu; the current choice is told by a tick.
private struct PanelRow<Content: View>: View {
  var current: Bool?
  let action: () -> Void
  @ViewBuilder let content: Content

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8) {
        content
        if let current {
          Image(systemName: "checkmark").font(Typeface.ui(9.5, weight: .bold)).foregroundStyle(Palette.wisteria)
            .frame(width: 12).opacity(current ? 1 : 0)
        }
      }
      .padding(.horizontal, 8)
      .frame(height: 30)
      .frame(maxWidth: .infinity, alignment: .leading)
      .modifier(Haze(instant: true))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(current == true ? .isSelected : [])
  }
}

private struct PanelLabel: View {
  let text: String
  var body: some View {
    Text(text).font(.system(size: Metrics.meta, weight: .medium)).foregroundStyle(Palette.ink4)
      .padding(.horizontal, 8).padding(.top, 6).padding(.bottom, 3)
  }
}

struct Hairline: View {
  var body: some View { Rectangle().fill(Palette.lineSoft).frame(height: 0.5) }
}

/// 76400 reads as 76.4k, 1000000 as 1M.
func compact(_ tokens: Int) -> String {
  if tokens >= 1_000_000 { return (Double(tokens) / 1_000_000).formatted(.number.precision(.fractionLength(0...1))) + "M" }
  if tokens >= 1_000 { return (Double(tokens) / 1_000).formatted(.number.precision(.fractionLength(0...1))) + "k" }
  return "\(tokens)"
}

// MARK: Model and thinking

/// A model's maker, by its own mark (Assets.xcassets/Models, from lobe-icons). The model's name decides before the
/// provider does, so Qwen served by Ollama is still Qwen. A maker without a mark here gets its initial.
struct ModelMark: View {
  let model: ComposerModel
  var size: CGFloat = 14

  private static let makers: [(asset: String, keys: [String])] = [
    ("claude", ["claude", "anthropic"]), ("openai", ["gpt", "openai", "o1", "o3", "o4", "codex"]), ("gemini", ["gemini", "google"]),
    ("deepseek", ["deepseek"]), ("qwen", ["qwen", "qwq", "tongyi", "dashscope"]), ("grok", ["grok", "xai"]), ("mistral", ["mistral", "codestral", "pixtral"]),
    ("kimi", ["kimi"]), ("moonshot", ["moonshot"]), ("zhipu", ["glm", "zhipu"]), ("doubao", ["doubao", "volc"]), ("meta", ["llama", "meta"]),
    ("minimax", ["minimax", "abab"]), ("openrouter", ["openrouter"]), ("ollama", ["ollama"]),
  ]

  private var asset: String? {
    for text in [model.id, model.label, model.provider, model.providerName ?? ""].map({ $0.lowercased() }) {
      // A key matches as a word of the name, so "o3" is not found inside "qwen3-coder-o3x".
      let words = Set(text.split { !$0.isLetter && !$0.isNumber }.map(String.init))
      if let maker = Self.makers.first(where: { $0.keys.contains { key in words.contains { $0.hasPrefix(key) } } }) { return maker.asset }
    }
    return nil
  }

  var body: some View {
    Group {
      if let asset {
        Image("Models/\(asset)").resizable().aspectRatio(contentMode: .fit).foregroundStyle(Palette.ink)
      } else {
        Text((model.providerName ?? model.provider).prefix(1).uppercased())
          .font(.system(size: size * 0.62, weight: .semibold)).foregroundStyle(Palette.ink3)
          .frame(width: size, height: size).background(Palette.select, in: .rect(cornerRadius: size * 0.28))
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

/// Splits gateway/channel prefixes (`antigravity/gemini-3.8-flash`) from the distinguishing model stem at the end,
/// so the tail that tells `flash` from `pro` or `sonnet` from `haiku` is never sacrificed first.
struct ModelNameParts {
  let namespace: String?
  let name: String

  init(_ raw: String) {
    if let slash = raw.lastIndex(of: "/"), slash > raw.startIndex, raw.index(after: slash) < raw.endIndex {
      self.namespace = String(raw[..<slash])
      self.name = String(raw[raw.index(after: slash)...])
    } else {
      self.namespace = nil
      self.name = raw
    }
  }
}

/// The models by provider. Width adapts within `[288, 368]` so normal `namespace/model` names fit without ellipsis,
/// while extra-long identifiers tuck their namespace under the model name and middle-elide rather than cutting the tail.
struct ModelPanel: View {
  let models: [ComposerModel]
  let current: ComposerModel?
  let manage: () -> Void
  let choose: (ComposerModel) -> Void

  private static let minPanelWidth: CGFloat = 288
  private static let maxPanelWidth: CGFloat = 368

  /// Providers in the order their first model comes.
  private var providers: [(name: String, models: [ComposerModel])] {
    var order: [String] = []
    var groups: [String: [ComposerModel]] = [:]
    for model in models {
      let name = model.providerName ?? model.provider
      if groups[name] == nil { order.append(name) }
      groups[name, default: []].append(model)
    }
    return order.map { ($0, groups[$0] ?? []) }
  }

  static func inlineTextWidth(for model: ComposerModel) -> CGFloat {
    let parts = ModelNameParts(model.label)
    let nameWidth = (parts.name as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: Metrics.ui, weight: .medium)]).width
    guard let ns = parts.namespace else { return ceil(nameWidth) }
    let prefixWidth = ((ns + "/") as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: Metrics.label)]).width
    return ceil(prefixWidth + 1 + nameWidth)
  }

  private static func chromeWidth(for model: ComposerModel) -> CGFloat {
    // Panel padding (12) + row padding (16) + mark & spacing (23) + spacer (14) + checkmark (20) + optional context window (40).
    model.contextWindow != nil ? 125 : 85
  }

  private var panelWidth: CGFloat {
    let desired = models.map { Self.inlineTextWidth(for: $0) + Self.chromeWidth(for: $0) }.max() ?? Self.minPanelWidth
    return min(max(desired, Self.minPanelWidth), Self.maxPanelWidth)
  }

  private func needsStackedNamespace(_ model: ComposerModel, in width: CGFloat) -> Bool {
    guard ModelNameParts(model.label).namespace != nil else { return false }
    return Self.inlineTextWidth(for: model) + Self.chromeWidth(for: model) > width + 1
  }

  var body: some View {
    let width = panelWidth
    VStack(alignment: .leading, spacing: 0) {
      ScrollView {
        VStack(alignment: .leading, spacing: 1) {
          ForEach(providers, id: \.name) { provider in
            PanelLabel(text: provider.name)
            ForEach(provider.models, id: \.self) { model in
              let isSelected = model == current
              let parts = ModelNameParts(model.label)
              let stacked = needsStackedNamespace(model, in: width)
              let overflows = Self.inlineTextWidth(for: model) + Self.chromeWidth(for: model) > width + 1
              ModelRowButton(current: isSelected, tall: stacked, action: { choose(model) }) {
                ModelMark(model: model, size: 15)
                if stacked, let ns = parts.namespace {
                  VStack(alignment: .leading, spacing: 1.5) {
                    Text(parts.name)
                      .font(.system(size: Metrics.ui, weight: isSelected ? .medium : .regular))
                      .foregroundStyle(Palette.ink)
                      .lineLimit(1)
                      .truncationMode(.middle)
                    Text(ns)
                      .font(Typeface.ui(10.5))
                      .foregroundStyle(Palette.ink4)
                      .lineLimit(1)
                      .truncationMode(.middle)
                  }
                } else if let ns = parts.namespace {
                  HStack(alignment: .firstTextBaseline, spacing: 1) {
                    Text(ns + "/")
                      .font(.system(size: Metrics.label))
                      .foregroundStyle(Palette.ink3)
                      .lineLimit(1)
                      .truncationMode(.middle)
                    Text(parts.name)
                      .font(.system(size: Metrics.ui, weight: isSelected ? .medium : .regular))
                      .foregroundStyle(Palette.ink)
                      .lineLimit(1)
                      .truncationMode(.middle)
                      .layoutPriority(1)
                  }
                } else {
                  Text(parts.name)
                    .font(.system(size: Metrics.ui, weight: isSelected ? .medium : .regular))
                    .foregroundStyle(Palette.ink)
                    .lineLimit(1)
                    .truncationMode(.middle)
                }
                Spacer(minLength: 12)
                if let window = model.contextWindow {
                  Text(compact(window)).font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(Palette.ink4)
                }
              }
              .help(overflows ? model.label : "")
            }
          }
        }
        .padding(.horizontal, 6)
        .padding(.top, 6)
        .padding(.bottom, 4)
      }
      .scrollIndicators(.automatic)
      .frame(maxHeight: 420)
      .fixedSize(horizontal: false, vertical: true)

      Hairline()

      VStack(spacing: 0) {
        PanelRow(action: manage) {
          Image(systemName: "slider.horizontal.3").font(Typeface.ui(11.5)).foregroundStyle(Palette.ink3).frame(width: 15)
          Text("管理模型…").font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.ink2)
          Spacer(minLength: 8)
          Image(systemName: "chevron.right").font(Typeface.ui(8.5, weight: .semibold)).foregroundStyle(Palette.ink4)
            .frame(width: 12)
        }
      }
      .padding(.horizontal, 6)
      .padding(.top, 4)
      .padding(.bottom, 6)
    }
    .frame(width: width)
  }
}

private struct ModelRowButton<Content: View>: View {
  let current: Bool
  let tall: Bool
  let action: () -> Void
  @ViewBuilder let content: Content

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8) {
        content
        Image(systemName: "checkmark").font(Typeface.ui(9.5, weight: .bold)).foregroundStyle(Palette.wisteria)
          .frame(width: 12).opacity(current ? 1 : 0)
      }
      .padding(.horizontal, 8)
      .padding(.vertical, tall ? 6 : 0)
      .frame(minHeight: tall ? 40 : 30)
      .frame(maxWidth: .infinity, alignment: .leading)
      .modifier(Haze(instant: true))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(current ? .isSelected : [])
  }
}

/// The thinking level at a glance: rising bars lit proportionally to the model's own scale.
struct ThinkingMeter: View {
  let level: Thinking
  var stops: [Thinking] = Thinking.fallbackStops

  private var nonOffStops: [Thinking] { stops.filter { $0 != .off } }

  private var barCount: Int {
    let count = nonOffStops.count
    return count > 0 ? min(count, 4) : 4
  }

  private var litBars: Int {
    guard level != .off, !nonOffStops.isEmpty else { return 0 }
    guard let index = nonOffStops.firstIndex(of: level) else {
      return min(barCount, max(1, Int(round(Double(level.rawValue) / Double(Thinking.allCases.count - 1) * Double(barCount)))))
    }
    if nonOffStops.count <= 4 { return index + 1 }
    return min(barCount, max(1, Int(round(Double(index + 1) / Double(nonOffStops.count) * Double(barCount)))))
  }

  var body: some View {
    HStack(alignment: .bottom, spacing: 2) {
      ForEach(1...barCount, id: \.self) { bar in
        RoundedRectangle(cornerRadius: 1)
          .fill(bar <= litBars ? Palette.wisteria : Palette.line2)
          .frame(width: 3, height: 3 + CGFloat(bar) * (8.0 / CGFloat(barCount)))
      }
    }
    .frame(height: 11, alignment: .bottom)
    .animation(Motion.hoverOut, value: level)
    .accessibilityHidden(true)
  }
}

/// Tactile stops in a recessed track matching the active model's supported thinking levels: the chosen stop rides on
/// Wivyn's stretching `SelectionSlip`, each stop shows its rising bar cadence above a constant-weight label, and
/// scrubbing across stops applies boundary hysteresis so pointer micro-tremors never chatter.
struct ThinkingPanel: View {
  @Binding var level: Thinking
  let stops: [Thinking]
  @State private var hovered: Thinking?
  @State private var scrubbing = false

  private var effectiveStops: [Thinking] { stops.isEmpty ? Thinking.fallbackStops : stops }
  private var nonOffStops: [Thinking] { effectiveStops.filter { $0 != .off } }
  private var activeIndex: Int { effectiveStops.firstIndex(of: level) ?? 0 }
  private var panelWidth: CGFloat { max(210, CGFloat(effectiveStops.count) * 52 + 8) }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .firstTextBaseline, spacing: 5) {
        Text("Thinking").font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.ink2)
        Spacer(minLength: 8)
        Text(level.note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
        Text("·").font(.system(size: Metrics.meta)).foregroundStyle(Palette.line2)
        Text(level.title)
          .font(.system(size: Metrics.label, weight: .medium))
          .foregroundStyle(level == .off ? Palette.ink3 : Palette.wisteriaInk)
      }
      .animation(Motion.hoverOut, value: level)

      scale
    }
    .padding(.horizontal, 12)
    .padding(.top, 11)
    .padding(.bottom, 12)
    .frame(width: panelWidth)
  }

  private var scale: some View {
    GeometryReader { geometry in
      let allStops = effectiveStops
      let count = max(allStops.count, 1)
      let cellWidth = max(geometry.size.width / CGFloat(count), 1)
      HStack(spacing: 0) {
        ForEach(Array(allStops.enumerated()), id: \.element.id) { index, stop in
          let selected = stop == level
          VStack(spacing: 4) {
            stopGlyph(for: stop, index: index, selected: selected)
              .frame(height: 12, alignment: .bottom)
            Text(stop.short)
              .font(Typeface.ui(10.5, weight: .medium))
              .foregroundStyle(selected ? Palette.ink : hovered == stop ? Palette.ink2 : Palette.ink3)
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .contentShape(.rect)
          .slipMark(selected ? stop : nil)
          .onHover { over in hovered = over ? stop : (hovered == stop ? nil : hovered) }
        }
      }
      .modifier(SlipTrack(axis: .horizontal))
      .contentShape(.rect)
      .gesture(
        DragGesture(minimumDistance: 0)
          .onChanged { value in
            let x = min(max(value.location.x, 0), geometry.size.width - 0.01)
            if !scrubbing {
              scrubbing = true
              let picked = min(max(Int(x / cellWidth), 0), count - 1)
              let next = allStops[picked]
              if next != level { level = next }
              return
            }
            // Hysteresis deadzone (±5pt around active stop borders) prevents boundary chatter while dragging.
            let currentIdx = activeIndex
            let leftEdge = CGFloat(currentIdx) * cellWidth
            let rightEdge = CGFloat(currentIdx + 1) * cellWidth
            let deadzone: CGFloat = 5
            guard x < leftEdge - deadzone || x > rightEdge + deadzone else { return }
            let picked = min(max(Int(x / cellWidth), 0), count - 1)
            let next = allStops[picked]
            if next != level { level = next }
          }
          .onEnded { _ in scrubbing = false }
      )
    }
    .frame(height: 40)
    .padding(3)
    .background(Palette.well, in: .rect(cornerRadius: 10))
    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
    .animation(Motion.hoverOut, value: level)
    .animation(Motion.hoverOut, value: hovered)
    .accessibilityElement()
    .accessibilityLabel("Thinking")
    .accessibilityValue(level.title)
    .accessibilityAdjustableAction { direction in
      let allStops = effectiveStops
      let nextIndex = min(max(activeIndex + (direction == .increment ? 1 : -1), 0), allStops.count - 1)
      level = allStops[nextIndex]
    }
  }

  @ViewBuilder
  private func stopGlyph(for stop: Thinking, index: Int, selected: Bool) -> some View {
    if stop == .off {
      Circle()
        .strokeBorder(selected ? Palette.ink2 : Palette.ink4.opacity(0.75), lineWidth: 1.25)
        .frame(width: 6, height: 6)
        .padding(.bottom, 1.5)
    } else {
      let nonOff = nonOffStops
      let bars = (nonOff.firstIndex(of: stop) ?? 0) + 1
      let passed = index < activeIndex
      let compact = nonOff.count > 4
      let barWidth: CGFloat = compact ? 2.1 : 2.6
      let barSpacing: CGFloat = compact ? 1.35 : 1.75
      let heightStep: CGFloat = compact ? (8.5 / CGFloat(max(nonOff.count, 1))) : 2.0
      let baseHeight: CGFloat = compact ? 3.0 : 3.5
      HStack(alignment: .bottom, spacing: barSpacing) {
        ForEach(1...bars, id: \.self) { bar in
          RoundedRectangle(cornerRadius: 1)
            .fill(selected ? Palette.wisteria : passed ? Palette.wisteria.opacity(0.46) : Palette.ink4.opacity(0.32))
            .frame(width: barWidth, height: baseHeight + CGFloat(bar) * heightStep)
        }
      }
    }
  }
}

// MARK: Context

extension ComposerContext {
  var fraction: Double { min(Double(tokens) / Double(max(limit, 1)), 1) }

  /// Quiet while there is room, misty once old turns are about to be folded, rose when the window is nearly full.
  var tone: Color {
    if tokens >= compaction.blockingAt { return Palette.rose }
    if let folding = compaction.backgroundAt, compaction.enabled, tokens >= folding { return Palette.fog }
    return Palette.ink3
  }
}

/// How full the context is: an open arc, so it never reads as the task list's ring.
struct ContextGauge: View {
  let context: ComposerContext

  var body: some View {
    ZStack {
      Circle().trim(from: 0, to: 0.75).stroke(Palette.line2, style: StrokeStyle(lineWidth: 1.6, lineCap: .round))
      Circle().trim(from: 0, to: 0.75 * context.fraction).stroke(context.tone, style: StrokeStyle(lineWidth: 1.6, lineCap: .round))
    }
    .rotationEffect(.degrees(135))
    .frame(width: 11, height: 11)
    .animation(Motion.reveal ?? Motion.leave, value: context.tokens)
  }
}

struct ContextPanel: View {
  let context: ComposerContext

  var body: some View {
    VStack(alignment: .leading, spacing: 9) {
      HStack(alignment: .firstTextBaseline) {
        Text("上下文").font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.ink2)
        Spacer()
        Text("\(compact(context.tokens)) / \(compact(context.limit))")
          .font(.system(size: Metrics.label).monospacedDigit())
          .foregroundStyle(Palette.ink)
          .contentTransition(.numericText(value: Double(context.tokens)))
          .animation(Motion.reveal ?? Motion.leave, value: context.tokens)
      }
      GeometryReader { geometry in
        ZStack(alignment: .leading) {
          Capsule().fill(Palette.line)
          Capsule().fill(context.tone == Palette.ink3 ? Palette.wisteria : context.tone).frame(width: max(geometry.size.width * context.fraction, 4))
          // Where old turns start being folded into a summary.
          if let folding = context.compaction.backgroundAt, context.compaction.enabled {
            Rectangle().fill(Palette.ink3).frame(width: 1, height: 10)
              .offset(x: geometry.size.width * Double(folding) / Double(max(context.limit, 1)))
          }
        }
      }
      .frame(height: 4)
      .padding(.vertical, 3)

      if let cacheRead = context.cacheRead, cacheRead > 0 {
        let writeSuffix = (context.cacheWrite ?? 0) > 0 ? " · 新写入 \(compact(context.cacheWrite ?? 0))" : ""
        Text("缓存读回 \(compact(cacheRead))\(writeSuffix)").foregroundStyle(Palette.ink3).monospacedDigit()
      }

      if context.compacting {
        HStack(spacing: 6) {
          Spinner(size: 10)
          Text("正在把较早的对话收成摘要…").foregroundStyle(Palette.ink2)
        }
      } else if let folding = context.compaction.backgroundAt, context.compaction.enabled {
        Text("到 \(compact(folding)) 时，较早的对话会收成摘要，留出地方。").foregroundStyle(Palette.ink3)
      } else {
        Text("到 \(compact(context.compaction.blockingAt)) 就装不下了，得先压缩才能继续。").foregroundStyle(Palette.ink3)
      }
    }
    .font(.system(size: Metrics.meta))
    .lineSpacing(3)
    .padding(14)
    .frame(minWidth: 264, maxWidth: .infinity, alignment: .leading)
  }
}

// MARK: Project

struct ProjectPanel: View {
  let current: ConversationProject?
  let recent: [ConversationProject]
  let choose: (String?) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      if !recent.isEmpty {
        PanelLabel(text: "项目")
        ForEach(recent, id: \.cwd) { project in
          PanelRow(current: project.cwd == current?.cwd, action: { choose(project.cwd) }) {
            Image(systemName: "folder").font(Typeface.ui(12)).foregroundStyle(Palette.ink3).frame(width: 16)
            Text(URL(filePath: project.cwd).lastPathComponent).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink).lineLimit(1)
            Text(abbreviated(project.cwd)).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).lineLimit(1).truncationMode(.head)
            Spacer(minLength: 8)
          }
        }
        Hairline().padding(.vertical, 5).padding(.horizontal, 8)
      }
      PanelRow(action: pick) {
        Image(systemName: "folder.badge.plus").font(Typeface.ui(12)).foregroundStyle(Palette.ink3).frame(width: 16)
        Text("选择文件夹…").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
      }
      if current != nil {
        PanelRow(action: { choose(nil) }) {
          Image(systemName: "bubble").font(Typeface.ui(12)).foregroundStyle(Palette.ink3).frame(width: 16)
          Text("不用项目，只是聊聊").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
        }
      }
    }
    .padding(6)
    .frame(width: 300)
  }

  private func pick() {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.prompt = "选择"
    if panel.runModal() == .OK, let url = panel.url { choose(url.path) }
  }

  private func abbreviated(_ path: String) -> String {
    (URL(filePath: path).deletingLastPathComponent().path as NSString).abbreviatingWithTildeInPath
  }
}

// MARK: Suggestions

/// What `@` or `/` offers: a file of the project, or a Skill to use.
struct Suggestion: Identifiable, Equatable {
  var id: String { insert }
  let symbol: String
  let title: String
  let detail: String
  /// What takes the place of the mark and the query.
  let insert: String
}

struct SuggestionPanel: View {
  let title: String
  let suggestions: [Suggestion]
  let picked: Int
  let hover: (Int) -> Void
  let accept: (Suggestion) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      PanelLabel(text: title)
      ForEach(Array(suggestions.enumerated()), id: \.element.id) { index, suggestion in
        HStack(spacing: 8) {
          Image(systemName: suggestion.symbol).font(Typeface.ui(11.5)).foregroundStyle(index == picked ? Palette.wisteriaInk : Palette.ink3).frame(width: 16)
          Text(suggestion.title).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink).lineLimit(1).layoutPriority(1)
          Text(suggestion.detail).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink4).lineLimit(1).truncationMode(.head)
          Spacer(minLength: 8)
          if index == picked {
            Image(systemName: "return").font(Typeface.ui(9.5, weight: .medium)).foregroundStyle(Palette.ink3)
          }
        }
        .padding(.horizontal, 8)
        .frame(height: 30)
        // The pick moves with the arrow keys as well as the pointer, so the haze is held on it.
        .modifier(Haze(forced: index == picked, active: index == picked, instant: true))
        .contentShape(.rect)
        .onHover { if $0 { hover(index) } }
        .onTapGesture { accept(suggestion) }
        .accessibilityAddTraits(index == picked ? [.isButton, .isSelected] : .isButton)
      }
    }
    .padding(6)
  }
}

// MARK: Background processes

/// The background processes of this conversation: each command, how it stands, the tail of what it wrote and a way to
/// end it. Read-only and small on purpose: a glance and a stop, not a terminal.
struct ProcessesPanel: View {
  let processes: [WivynKit.Process]
  @Environment(Session.self) private var session

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(processes.enumerated()), id: \.element.id) { index, process in
          if index > 0 { Hairline().padding(.vertical, 8) }
          row(process)
        }
      }
      .padding(12)
    }
    .scrollIndicators(.never)
    .frame(width: 420)
    .frame(maxHeight: 360)
    .fixedSize(horizontal: false, vertical: true)
    .onAppear { session.watchProcesses(true) }
    .onDisappear { session.watchProcesses(false) }
  }

  private func row(_ process: WivynKit.Process) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text(process.command.split(separator: "\n").first.map(String.init) ?? process.command)
          .font(.system(size: Metrics.meta, design: .monospaced))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
          .truncationMode(.tail)
        Spacer(minLength: 6)
        Tag(text: standing(process), tone: process.status == .running ? Palette.moss : Palette.ink3)
        if process.status == .running {
          Button("终止") { session.killProcess(process.id) }
            .buttonStyle(QuietButton())
            .accessibilityIdentifier("processes.kill.\(process.id)")
        }
      }
      let tail = session.processTails[process.id]?.text ?? ""
      if !tail.isEmpty {
        Text(lastLines(tail))
          .font(Typeface.mono(10.5))
          .foregroundStyle(Palette.ink2)
          .lineSpacing(1.5)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 8).padding(.vertical, 6)
          .background(Palette.well, in: .rect(cornerRadius: 6))
      }
    }
  }

  private func standing(_ process: WivynKit.Process) -> String {
    switch process.status {
    case .running: "运行中"
    case .killed: "已终止"
    case .exited: process.exitCode.map { "退出 \($0)" } ?? "被信号结束"
    }
  }

  private func lastLines(_ text: String) -> String {
    text.split(separator: "\n", omittingEmptySubsequences: false).suffix(12).joined(separator: "\n").trimmingCharacters(in: .newlines)
  }
}

// MARK: Active LSP servers

extension LspServerStatus {
  /// Compact badge name shown on the composer rail capsule.
  var shortBadge: String {
    switch id {
    case "typescript": "TS"
    case "swift": "Swift"
    case "rust": "Rust"
    case "go": "Go"
    case "python": "Python"
    case "clangd": "C/C++"
    default: displayName
    }
  }
}

/// Active language servers running for the current workspace: a quick live status check and one-click stop.
struct LspPanel: View {
  let servers: [LspServerStatus]
  let manage: () -> Void
  @Environment(Session.self) private var session

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      PanelLabel(text: "已激活的语言服务")
      VStack(alignment: .leading, spacing: 8) {
        ForEach(Array(servers.enumerated()), id: \.element.id) { index, server in
          if index > 0 { Hairline() }
          VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 7) {
              Circle().fill(Palette.moss).frame(width: 6, height: 6)
              Text(server.displayName)
                .font(.system(size: Metrics.ui, weight: .medium))
                .foregroundStyle(Palette.ink)
              Spacer(minLength: 8)
              Tag(text: "已激活", tone: Palette.moss)
            }
            ForEach(server.instances, id: \.root) { inst in
              HStack(spacing: 8) {
                Text(URL(filePath: inst.root).lastPathComponent)
                  .font(.system(size: Metrics.meta, design: .monospaced))
                  .foregroundStyle(Palette.ink2)
                  .lineLimit(1)
                  .truncationMode(.middle)
                Text("· \(inst.openedDocs) 个文件")
                  .font(.system(size: Metrics.meta).monospacedDigit())
                  .foregroundStyle(Palette.ink4)
                Spacer(minLength: 6)
                Button("停止") { session.stopLsp(server.id, root: inst.root) }
                  .buttonStyle(QuietButton())
              }
              .padding(.leading, 13)
            }
          }
        }
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 6)

      Hairline().padding(.vertical, 4)
      PanelRow(action: manage) {
        Image(systemName: "curlybraces").font(Typeface.ui(11)).foregroundStyle(Palette.ink3).frame(width: 14)
        Text("管理 LSP…").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2)
        Spacer(minLength: 0)
      }
    }
    .padding(6)
    .frame(width: 300)
  }
}
