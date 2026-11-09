import AppKit
import SwiftUI
import WivynKit

/// How long Wivyn thinks before it answers. Kept by the app for now: the core has no setting for it yet.
enum Thinking: Int, CaseIterable, Identifiable {
  case off, light, medium, deep, utmost
  static let key = "thinking"
  var id: Self { self }

  var title: String {
    switch self {
    case .off: "关"
    case .light: "浅"
    case .medium: "中"
    case .deep: "深"
    case .utmost: "极"
    }
  }

  var note: String {
    switch self {
    case .off: "不思考，直接回答，最快"
    case .light: "略想一下，日常的问题够用"
    case .medium: "想清楚再回答"
    case .deep: "反复推敲，适合难题和大的改动"
    case .utmost: "不计时间，想到底"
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
            .transition(.opacity.combined(with: .offset(y: 4)))
        }
      }
    }
    .animation(.easeOut(duration: 0.14), value: open)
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
      monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
        if let self, event.window === window, !bounds.contains(convert(event.locationInWindow, from: nil)) { action?(event) }
        return event
      }
    }

    func stop() {
      if let monitor { NSEvent.removeMonitor(monitor) }
      monitor = nil
    }
  }
}

/// One row of a panel's list.
private struct PanelRow<Content: View>: View {
  var selected = false
  let action: () -> Void
  @ViewBuilder let content: Content
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8) { content }
        .padding(.horizontal, 8)
        .frame(height: 30)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(selected ? Palette.select : hovered ? Palette.hover : .clear, in: .rect(cornerRadius: 7))
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
  }
}

private struct PanelLabel: View {
  let text: String
  var body: some View {
    Text(text).font(.system(size: Metrics.meta, weight: .medium)).foregroundStyle(Palette.ink4)
      .padding(.horizontal, 8).padding(.top, 6).padding(.bottom, 3)
  }
}

private struct Hairline: View {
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
            PanelRow(selected: model == current, action: { choose(model) }) {
              ModelMark(model: model, size: 15)
              Text(model.label).font(.system(size: Metrics.ui, weight: model == current ? .medium : .regular)).foregroundStyle(Palette.ink).lineLimit(1)
              Spacer(minLength: 16)
              if let window = model.contextWindow {
                Text(compact(window)).font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(Palette.ink4)
              }
            }
            .accessibilityAddTraits(model == current ? .isSelected : [])
          }
        }
      }
      .padding(6)
    }
    .scrollIndicators(.never)
    .frame(maxHeight: 420)
    .fixedSize(horizontal: false, vertical: true)
    .frame(width: 264)
  }
}

/// How long the model thinks, set where it is read: a five-stop scale on the rail, dragged or clicked, with the level
/// in a word beside it.
struct ThinkingDial: View {
  @Binding var level: Thinking
  @State private var hovered = false
  private let width: CGFloat = 62
  private let inset: CGFloat = 6

  var body: some View {
    HStack(spacing: 7) {
      Text("思考").foregroundStyle(Palette.ink4)
      scale
      Text(level.title).fontWeight(.medium).foregroundStyle(level == .off ? Palette.ink4 : Palette.wisteriaInk).frame(width: 13)
    }
    .font(.system(size: Metrics.label))
    .onHover { hovered = $0 }
    .help(level.note)
    .accessibilityElement()
    .accessibilityLabel("思考")
    .accessibilityValue(level.title)
    .accessibilityAdjustableAction { direction in
      level = Thinking(rawValue: level.rawValue + (direction == .increment ? 1 : -1)) ?? level
    }
  }

  private var scale: some View {
    let step = (width - inset * 2) / CGFloat(Thinking.allCases.count - 1)
    let x = { (stop: Thinking) in inset + step * CGFloat(stop.rawValue) }
    return ZStack(alignment: .topLeading) {
      Capsule().fill(Palette.line2).frame(width: step * 4, height: 1.5).offset(x: inset, y: 11.25)
      Capsule().fill(Palette.wisteria).frame(width: step * CGFloat(level.rawValue), height: 1.5).offset(x: inset, y: 11.25)
      ForEach(Thinking.allCases) { stop in
        Circle().fill(stop.rawValue <= level.rawValue ? Palette.wisteria : Palette.ink4.opacity(0.55))
          .frame(width: 3, height: 3).position(x: x(stop), y: 12)
      }
      Circle().fill(Palette.surface)
        .overlay(Circle().strokeBorder(Palette.wisteria, lineWidth: 1.5))
        .frame(width: hovered ? 11 : 9, height: hovered ? 11 : 9)
        .position(x: x(level), y: 12)
    }
    .frame(width: width, height: 24)
    .contentShape(.rect)
    .gesture(DragGesture(minimumDistance: 0).onChanged { value in
      let stop = Int(((value.location.x - inset) / step).rounded())
      level = Thinking(rawValue: min(max(stop, 0), Thinking.allCases.count - 1)) ?? level
    })
    .animation(.snappy(duration: 0.16), value: level)
    .animation(.easeOut(duration: 0.12), value: hovered)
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
    .animation(.easeOut(duration: 0.3), value: context.tokens)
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
          PanelRow(action: { choose(project.cwd) }) {
            Image(systemName: "folder").font(.system(size: 12)).foregroundStyle(Palette.ink3).frame(width: 16)
            Text(URL(filePath: project.cwd).lastPathComponent).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink).lineLimit(1)
            Text(abbreviated(project.cwd)).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).lineLimit(1).truncationMode(.head)
            Spacer(minLength: 8)
            Image(systemName: "checkmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(Palette.wisteria)
              .opacity(project.cwd == current?.cwd ? 1 : 0)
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
        .background(index == picked ? Palette.select : .clear, in: .rect(cornerRadius: 7))
        .contentShape(.rect)
        .onHover { if $0 { hover(index) } }
        .onTapGesture { accept(suggestion) }
        .accessibilityAddTraits(index == picked ? [.isButton, .isSelected] : .isButton)
      }
    }
    .padding(6)
  }
}
