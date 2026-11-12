import AppKit
import SwiftUI
import WivynKit

/// How long Wivyn thinks before it answers, kept per model in `config.json` and per conversation in the core.
enum Thinking: Int, CaseIterable, Identifiable {
  case off, light, medium, deep, utmost
  var id: Self { self }

  init(_ level: ThinkingLevel?) {
    switch level {
    case .off: self = .off
    case .low: self = .light
    case .medium, nil: self = .medium
    case .high: self = .deep
    case .max: self = .utmost
    }
  }

  var protocolLevel: ThinkingLevel {
    switch self {
    case .off: .off
    case .light: .low
    case .medium: .medium
    case .deep: .high
    case .utmost: .max
    }
  }

  /// In English, as the makers name them.
  var title: String {
    switch self {
    case .off: "Off"
    case .light: "Low"
    case .medium: "Medium"
    case .deep: "High"
    case .utmost: "Max"
    }
  }

  /// On the scale, where five words must fit.
  var short: String { self == .medium ? "Med" : title }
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

  func body(content: Content) -> some View {
    // A line along the top of what opened it; the panel stands on that line.
    content.overlay(alignment: .top) {
      Color.clear.frame(maxWidth: .infinity).frame(height: 0).overlay(alignment: Alignment(horizontal: edge, vertical: .bottom)) {
        if open {
          panel
            .frame(maxWidth: fill ? .infinity : nil, alignment: .leading)
            .fixedSize(horizontal: !fill, vertical: true)
            .background(Palette.surface, in: .rect(cornerRadius: Metrics.radius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line2, lineWidth: 0.5))
            .shadow(color: Palette.shadow.opacity(0.14), radius: 22, y: 10)
            .background(OutsideClick(action: close))
            .padding(.bottom, 8)
            // It grows out of the control that raised it, and only fades when put away.
            .transition(.asymmetric(insertion: .mist(blur: 6, scale: 0.96, y: 5), removal: .opacity))
        }
      }
    }
    .animation(open ? Motion.reveal ?? Motion.leave : Motion.leave, value: open)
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

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      stop()
      guard window != nil else { return }
      PanelCover.panels.append(self)
      monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
        if let self, event.window === window, !bounds.contains(convert(event.locationInWindow, from: nil)) { action?(event) }
        return event
      }
    }

    override func resetCursorRects() { addCursorRect(bounds, cursor: .arrow) }

    func stop() {
      PanelCover.panels.removeAll { $0 === self }
      if let monitor { NSEvent.removeMonitor(monitor) }
      monitor = nil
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
          Image(systemName: "checkmark").font(.system(size: 9.5, weight: .bold)).foregroundStyle(Palette.wisteria)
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

/// The models by provider.
struct ModelPanel: View {
  let models: [ComposerModel]
  let current: ComposerModel?
  let manage: () -> Void
  let choose: (ComposerModel) -> Void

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

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 1) {
        ForEach(providers, id: \.name) { provider in
          PanelLabel(text: provider.name)
          ForEach(provider.models, id: \.self) { model in
            PanelRow(current: model == current, action: { choose(model) }) {
              ModelMark(model: model, size: 15)
              Text(model.label).font(.system(size: Metrics.ui, weight: model == current ? .medium : .regular)).foregroundStyle(Palette.ink).lineLimit(1)
              Spacer(minLength: 16)
              if let window = model.contextWindow {
                Text(compact(window)).font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(Palette.ink4)
              }
            }
          }
        }
        Hairline().padding(.vertical, 5).padding(.horizontal, 8)
        PanelRow(action: manage) {
          Image(systemName: "slider.horizontal.3").font(.system(size: 11.5)).foregroundStyle(Palette.ink3).frame(width: 15)
          Text("管理模型…").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
        }
      }
      .padding(6)
    }
    .scrollIndicators(.never)
    .frame(maxHeight: 420)
    .fixedSize(horizontal: false, vertical: true)
    .frame(width: 276)
  }
}

/// The thinking level at a glance: four bars that rise like the scale they stand for, lit up to the level.
struct ThinkingMeter: View {
  let level: Thinking

  var body: some View {
    HStack(alignment: .bottom, spacing: 2) {
      ForEach(1..<Thinking.allCases.count, id: \.self) { bar in
        RoundedRectangle(cornerRadius: 1)
          .fill(bar <= level.rawValue ? Palette.wisteria : Palette.line2)
          .frame(width: 3, height: 3 + CGFloat(bar) * 2)
      }
    }
    .frame(height: 11, alignment: .bottom)
    .animation(Motion.hoverOut, value: level)
    .accessibilityHidden(true)
  }
}

/// A scale that widens toward Max, so the track itself says more thinking is more: the wedge fills to the knob, the
/// five stops are named under it, and the knob snaps to them.
struct ThinkingPanel: View {
  @Binding var level: Thinking
  private let inset: CGFloat = 12
  private let last = CGFloat(Thinking.allCases.count - 1)

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(alignment: .firstTextBaseline) {
        Text("Thinking").font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.ink2)
        Spacer()
        Text(level.title).font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(level == .off ? Palette.ink3 : Palette.wisteriaInk)
          .contentTransition(.opacity)
      }
      scale
    }
    .padding(.horizontal, 14)
    .padding(.top, 13)
    .padding(.bottom, 11)
    .frame(width: 252)
  }

  private var scale: some View {
    GeometryReader { geometry in
      let step = (geometry.size.width - inset * 2) / last
      let x = { (stop: Thinking) in inset + step * CGFloat(stop.rawValue) }
      ZStack(alignment: .topLeading) {
        Wedge().fill(Palette.line2).frame(width: step * last, height: 12).offset(x: inset, y: 4)
        Wedge().fill(Palette.wisteria).frame(width: step * last, height: 12)
          .mask(alignment: .leading) { Rectangle().frame(width: step * CGFloat(level.rawValue)) }
          .offset(x: inset, y: 4)
        ForEach(Thinking.allCases) { stop in
          // A notch at each stop, cut in the ground's colour so it shows on the lit and the unlit wedge alike.
          Rectangle().fill(Palette.surface).frame(width: 1.5, height: 12).position(x: x(stop), y: 10)
            .opacity(stop == .off || stop == .utmost ? 0 : 1)
          Text(stop.short)
            .font(.system(size: 10.5, weight: stop == level ? .semibold : .regular))
            .foregroundStyle(stop == level ? Palette.ink : Palette.ink4)
            .position(x: x(stop), y: 34)
        }
        Circle().fill(Palette.surface)
          .overlay(Circle().strokeBorder(Palette.line2, lineWidth: 0.5))
          .overlay(Circle().fill(Palette.wisteria).frame(width: 6, height: 6))
          .shadow(color: Palette.shadow.opacity(0.22), radius: 2.5, y: 1)
          .frame(width: 18, height: 18)
          .position(x: x(level), y: 10)
      }
      .contentShape(.rect)
      .gesture(DragGesture(minimumDistance: 0).onChanged { value in
        let stop = Int(((value.location.x - inset) / step).rounded())
        level = Thinking(rawValue: min(max(stop, 0), Int(last))) ?? level
      })
    }
    .frame(height: 42)
    .animation(Motion.spring(0.24) ?? Motion.leave, value: level)
    .accessibilityElement()
    .accessibilityLabel("Thinking")
    .accessibilityValue(level.title)
    .accessibilityAdjustableAction { direction in
      level = Thinking(rawValue: level.rawValue + (direction == .increment ? 1 : -1)) ?? level
    }
  }
}

/// A track that grows from a hairline at its start to its full height at its end, round at both.
private struct Wedge: Shape {
  func path(in rect: CGRect) -> Path {
    let thin: CGFloat = 1.25, thick = rect.height / 2
    var path = Path()
    path.move(to: CGPoint(x: rect.minX + thin, y: rect.midY - thin))
    path.addLine(to: CGPoint(x: rect.maxX - thick, y: rect.minY))
    path.addArc(center: CGPoint(x: rect.maxX - thick, y: rect.midY), radius: thick, startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: false)
    path.addLine(to: CGPoint(x: rect.minX + thin, y: rect.midY + thin))
    path.addArc(center: CGPoint(x: rect.minX + thin, y: rect.midY), radius: thin, startAngle: .degrees(90), endAngle: .degrees(270), clockwise: false)
    return path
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
        Text("\(compact(context.tokens)) / \(compact(context.limit))").font(.system(size: Metrics.label).monospacedDigit()).foregroundStyle(Palette.ink)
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
    .frame(width: 264, alignment: .leading)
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
            Image(systemName: "folder").font(.system(size: 12)).foregroundStyle(Palette.ink3).frame(width: 16)
            Text(URL(filePath: project.cwd).lastPathComponent).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink).lineLimit(1)
            Text(abbreviated(project.cwd)).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).lineLimit(1).truncationMode(.head)
            Spacer(minLength: 8)
          }
        }
        Hairline().padding(.vertical, 5).padding(.horizontal, 8)
      }
      PanelRow(action: pick) {
        Image(systemName: "folder.badge.plus").font(.system(size: 12)).foregroundStyle(Palette.ink3).frame(width: 16)
        Text("选择文件夹…").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
      }
      if current != nil {
        PanelRow(action: { choose(nil) }) {
          Image(systemName: "bubble").font(.system(size: 12)).foregroundStyle(Palette.ink3).frame(width: 16)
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
          Image(systemName: suggestion.symbol).font(.system(size: 11.5)).foregroundStyle(index == picked ? Palette.wisteriaInk : Palette.ink3).frame(width: 16)
          Text(suggestion.title).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink).lineLimit(1).layoutPriority(1)
          Text(suggestion.detail).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink4).lineLimit(1).truncationMode(.head)
          Spacer(minLength: 8)
          if index == picked {
            Image(systemName: "return").font(.system(size: 9.5, weight: .medium)).foregroundStyle(Palette.ink3)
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
