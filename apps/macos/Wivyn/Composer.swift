import AppKit
import SwiftUI
import UniformTypeIdentifiers
import WivynKit

/// Where the owner writes, built like an instrument: a tray holds a raised writing sheet, and the tray's lip under
/// the sheet is the rail of settings. The sheet has only what belongs to this message: what goes with it, the words,
/// and the key that sends. The rail has what the message is said into: the project, how full the context is, the model
/// and how long it thinks.
struct Composer: View {
  let conversation: Conversation
  /// Wivyn's task list rides on the tray's upper lip, so the two read as one object.
  var todos: [Todo] = []
  var placeholder = "和 Wivyn 说点什么…"
  /// A new conversation opens on a taller sheet: there is nothing above it to read.
  var roomy = false

  /// The tray runs this far past the reading column on each side.
  static let bleed: CGFloat = 14

  private enum Panel { case project, context, model, thinking }

  @Environment(Session.self) private var session
  @AppStorage(Thinking.key) private var thinking = Thinking.medium
  @State private var text = ""
  @State private var attachments: [Attachment] = []
  @State private var notice: String?
  @State private var focused = false
  @State private var dropping = false
  @State private var panel: Panel?
  /// The press that closed a panel, which then reaches the panel's own button and must not open it again.
  @State private var dismissed: (panel: Panel?, press: Int)?
  @State private var trigger: Trigger?
  @State private var suggestions: [Suggestion] = []
  @State private var picked = 0
  /// Escape puts the suggestions away until the word that raised them is left.
  @State private var hushed = false
  @State private var proxy = ComposerProxy()

  private var running: Bool { conversation.turns.last?.status == .pending }
  private var ready: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty }
  private var project: ConversationProject? { session.selected?.project }
  private var model: ComposerModel? {
    guard let composer = conversation.composer else { return nil }
    return composer.models.first { $0.id == composer.current && (composer.currentProvider == nil || $0.provider == composer.currentProvider) }
  }

  var body: some View {
    VStack(spacing: 0) {
      if !todos.isEmpty { TodoStrip(todos: todos).padding(.horizontal, -2) }
      sheet
      rail
    }
    .padding(4)
    .background {
      RoundedRectangle(cornerRadius: 18).fill(Palette.well)
      RoundedRectangle(cornerRadius: 18).strokeBorder(Palette.line, lineWidth: 0.5)
    }
    .overlay { if dropping { landing } }
    .floating(!suggestions.isEmpty, fill: true, close: { _ in hush() }) {
      SuggestionPanel(title: trigger?.kind == .command ? "Skill" : "文件 · \(project.map { URL(filePath: $0.cwd).lastPathComponent } ?? "")",
        suggestions: suggestions, picked: picked, hover: { picked = $0 }, accept: accept)
    }
    .onDrop(of: [.fileURL], isTargeted: $dropping) { providers in
      for provider in providers {
        _ = provider.loadObject(ofClass: URL.self) { url, _ in
          if let url { Task { @MainActor in add([url]) } }
        }
      }
      return true
    }
    .task(id: trigger) { await suggest() }
    .animation(.easeOut(duration: 0.15), value: focused)
    .animation(.easeOut(duration: 0.15), value: dropping)
    .animation(.easeOut(duration: 0.18), value: attachments.map(\.id))
    .onAppear(perform: preset)
  }

  // MARK: The sheet

  private var sheet: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !attachments.isEmpty { tray }
      SheetLayout {
        SheetKey(symbol: "plus", help: "添加文件或图片", action: attach)
        ComposerInput(text: $text, minLines: roomy ? 3 : 1, proxy: proxy, onTrigger: { trigger = $0 }, onKey: key, onPaste: take, onFocus: { focused = $0 })
          .overlay(alignment: .topLeading) {
            if text.isEmpty {
              Text(placeholder).font(.system(size: Metrics.body)).tracking(Metrics.bodyTracking).foregroundStyle(Palette.ink4)
                .frame(height: Prose.lineHeight).allowsHitTesting(false)
            }
          }
        Seal(running: running, ready: ready, action: running ? session.stop : send)
      }
    }
    // The edge is drawn under the sheet's content, so nothing that floats from it is crossed by it.
    .background {
      RoundedRectangle(cornerRadius: 14).fill(Palette.surface).shadow(color: Palette.shadow.opacity(0.07), radius: 3, y: 1)
      RoundedRectangle(cornerRadius: 14).strokeBorder(focused ? Palette.petal : Palette.line2, lineWidth: focused ? 1 : 0.5)
    }
  }

  private var tray: some View {
    VStack(alignment: .leading, spacing: 6) {
      ScrollView(.horizontal) {
        HStack(spacing: 8) {
          ForEach(attachments) { attachment in
            AttachmentTile(attachment: attachment) { attachments.removeAll { $0.id == attachment.id } }
              .transition(.scale(scale: 0.9).combined(with: .opacity))
          }
        }
        // Room for the remove marks, which sit on the tiles' corners.
        .padding(.top, 6).padding(.trailing, 6)
      }
      .scrollIndicators(.never)
      if let caution {
        Text(caution).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk)
      }
    }
    .padding(.horizontal, 10)
    .padding(.top, 4)
  }

  /// What the owner should know about what lies on the sheet.
  private var caution: String? {
    if let notice { return notice }
    if let model, conversation.composer?.images == false, attachments.contains(where: { $0.image != nil }) { return "\(model.label) 看不了图片" }
    return nil
  }

  private var landing: some View {
    RoundedRectangle(cornerRadius: 18).fill(Palette.wisteriaSoft.opacity(0.94))
      .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Palette.petal, style: StrokeStyle(lineWidth: 1, dash: [5, 4])))
      .overlay {
        Label("松手添加", systemImage: "arrow.down.to.line")
          .font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.wisteriaInk)
      }
      .transition(.opacity)
  }

  // MARK: The rail

  private var rail: some View {
    HStack(spacing: 0) {
      RailButton(active: panel == .project, help: project?.cwd ?? "选一个项目文件夹，Wivyn 就在里面干活", action: { toggle(.project) }) {
        Image(systemName: "folder").font(.system(size: 11.5))
        if let project {
          Text(URL(filePath: project.cwd).lastPathComponent)
          if let branch = project.branch { Text(branch).foregroundStyle(Palette.ink4) }
        } else {
          Text("项目").foregroundStyle(Palette.ink4)
        }
      }
      .disabled(session.working.contains(session.selection ?? ""))
      .accessibilityLabel(project.map { "项目 \(URL(filePath: $0.cwd).lastPathComponent)" } ?? "选择项目")
      .floating(panel == .project, close: close) {
        ProjectPanel(current: project, recent: recent) { session.setProject($0); panel = nil }
      }

      if let context = conversation.composer?.context, context.tokens > 0 {
        RailRule()
        RailButton(active: panel == .context, help: "上下文用了 \(compact(context.tokens))，共 \(compact(context.limit))", action: { toggle(.context) }) {
          ContextGauge(context: context)
          Text(context.fraction.formatted(.percent.precision(.fractionLength(0)))).monospacedDigit()
        }
        .accessibilityLabel("上下文")
        .floating(panel == .context, close: close) { ContextPanel(context: context) }
      }

      Spacer(minLength: 8)

      if let composer = conversation.composer {
        RailButton(active: panel == .model, help: "换一个模型", action: { toggle(.model) }) {
          if let model {
            ModelMark(model: model, size: 13)
            Text(model.label).foregroundStyle(Palette.ink2)
            Image(systemName: "chevron.down").font(.system(size: 7.5, weight: .semibold)).foregroundStyle(Palette.ink4)
          } else {
            Text("还没有模型").foregroundStyle(Palette.roseInk)
          }
        }
        .accessibilityLabel(model.map { "模型 \($0.label)" } ?? "还没有模型")
        .floating(panel == .model, edge: .trailing, close: close) {
          ModelPanel(models: composer.models, current: model, manage: { panel = nil; session.openSettings(.models) }) { session.choose($0); panel = nil }
        }
        if model != nil {
          RailRule()
          RailButton(active: panel == .thinking, help: "回答前想多久", action: { toggle(.thinking) }) {
            ThinkingMeter(level: thinking)
            Text(thinking.title).foregroundStyle(Palette.ink2)
          }
          .accessibilityLabel("Thinking \(thinking.title)")
          .floating(panel == .thinking, edge: .trailing, close: close) { ThinkingPanel(level: $thinking) }
        }
      }
    }
    .padding(.horizontal, 4)
    .frame(height: 32)
  }

  /// Projects of other conversations, the nearest first.
  private var recent: [ConversationProject] {
    session.projects.map { ConversationProject(cwd: $0.cwd, branch: nil) }
  }

  private func toggle(_ which: Panel) {
    if let dismissed, dismissed.panel == which, dismissed.press == NSApp.currentEvent?.eventNumber { return }
    panel = panel == which ? nil : which
  }

  private func close(_ press: NSEvent) {
    dismissed = (panel, press.eventNumber)
    panel = nil
  }

  // MARK: Keys and suggestions

  private func key(_ key: ComposerKey) -> Bool {
    if !suggestions.isEmpty {
      switch key {
      case .up: picked = (picked + suggestions.count - 1) % suggestions.count
      case .down: picked = (picked + 1) % suggestions.count
      case .enter, .tab: accept(suggestions[picked])
      case .escape: hush()
      }
      return true
    }
    switch key {
    case .enter:
      if !running { send() }
      return true
    case .escape where panel != nil:
      panel = nil
      return true
    default: return false
    }
  }

  private func hush() {
    hushed = true
    suggestions = []
  }

  private func suggest() async {
    guard let trigger else {
      suggestions = []
      hushed = false
      return
    }
    guard !hushed else { return }
    let found: [Suggestion]
    switch trigger.kind {
    case .mention:
      found = await session.files(trigger.query).prefix(7).map { path in
        let url = URL(filePath: path, relativeTo: nil)
        return Suggestion(symbol: symbol(for: path), title: url.lastPathComponent, detail: (path as NSString).deletingLastPathComponent, insert: "@\(path)")
      }
    case .command:
      found = conversation.skills.filter { trigger.query.isEmpty || $0.name.localizedCaseInsensitiveContains(trigger.query) }.prefix(7).map {
        Suggestion(symbol: "sparkle", title: "/\($0.name)", detail: $0.description, insert: "/\($0.name)")
      }
    }
    guard !Task.isCancelled else { return }
    suggestions = found
    picked = 0
  }

  private func accept(_ suggestion: Suggestion) {
    guard let trigger else { return }
    proxy.replace(trigger.range, with: suggestion.insert + " ")
    proxy.focus()
  }

  // MARK: Sending and attachments

  private func send() {
    let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard ready, session.send(message) else { return }
    text = ""
    attachments = []
  }

  private func attach() {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = true
    panel.prompt = "添加"
    if panel.runModal() == .OK { add(panel.urls) }
    proxy.focus()
  }

  /// A paste that is a file or an image lands in the tray; anything else is text for the text view.
  private func take(_ pasteboard: NSPasteboard) -> Bool {
    if let urls = pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
      add(urls)
      return true
    }
    if pasteboard.string(forType: .string) == nil, let image = NSImage(pasteboard: pasteboard) {
      add(Attachment(name: "粘贴的图片", detail: "", image: image, symbol: "photo"))
      return true
    }
    return false
  }

  private func add(_ urls: [URL]) {
    for url in urls {
      let values = try? url.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey, .isDirectoryKey])
      let image = values?.contentType?.conforms(to: .image) == true ? NSImage(contentsOf: url) : nil
      let size = values?.fileSize.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) }
      add(Attachment(name: url.lastPathComponent, detail: values?.isDirectory == true ? "文件夹" : size ?? "", image: image,
        symbol: values?.isDirectory == true ? "folder" : symbol(for: url.lastPathComponent)))
    }
  }

  private func add(_ attachment: Attachment) {
    // The protocol's IMAGE_LIMITS.count.
    if attachment.image != nil, attachments.count(where: { $0.image != nil }) >= 4 {
      notice = "一条消息最多带 4 张图片"
      Task {
        try? await Task.sleep(for: .seconds(3))
        notice = nil
      }
      return
    }
    attachments.append(attachment)
  }

  /// `-composer <state>` opens the sample on one of the composer's states, for looking at it directly.
  private func preset() {
    // A page that sent the owner here to ask for something left the first words.
    if let draft = session.draft {
      text = draft
      session.draft = nil
    }
    guard session.design, let state = UserDefaults.standard.string(forKey: "composer") else { return }
    switch state {
    case "long": text = "把 CoreCommand 里找 node 的那段拆出来，顺序是：\n1. 先看 WIVYN_NODE\n2. 再看 fnm 固定的那个版本\n3. 都没有就直接报错，别悄悄退回系统的 node\n\n改完跑一遍 WivynKit 的测试，结果贴给我。"
    case "files": attachments = DesignFixtures.attachments
    case "mention": text = "这两处重复的逻辑能不能合并：@Comp"
    case "command": text = "/"
    case "project": panel = .project
    case "context": panel = .context
    case "model": panel = .model
    case "thinking": panel = .thinking
    default: break
    }
  }
}

/// A file or an image that goes with the message.
struct Attachment: Identifiable {
  let id = UUID()
  let name: String
  let detail: String
  let image: NSImage?
  let symbol: String
}

/// The icon a file goes by, from its name.
func symbol(for name: String) -> String {
  switch (name as NSString).pathExtension.lowercased() {
  case "swift", "ts", "tsx", "js", "mjs", "py", "rs", "go", "c", "h", "cpp", "sh", "json", "yaml", "yml", "toml", "html", "css", "sql": "chevron.left.forwardslash.chevron.right"
  case "md", "txt", "rtf": "text.alignleft"
  case "pdf": "doc.richtext"
  case "csv", "tsv", "xlsx", "numbers": "tablecells"
  case "png", "jpg", "jpeg", "gif", "webp", "heic": "photo"
  case "zip", "gz", "tar": "archivebox"
  default: "doc"
  }
}

/// One thing on the tray: an image as itself, a file as its icon, name and size. Both are the same height.
private struct AttachmentTile: View {
  let attachment: Attachment
  let remove: () -> Void
  @State private var hovered = false
  private let side: CGFloat = 48

  var body: some View {
    Group {
      if let image = attachment.image {
        Image(nsImage: image).resizable().aspectRatio(contentMode: .fill).frame(width: side, height: side).clipShape(.rect(cornerRadius: 9))
      } else {
        HStack(spacing: 9) {
          Image(systemName: attachment.symbol).font(.system(size: 12)).foregroundStyle(Palette.wisteriaInk)
            .frame(width: 30, height: 30).background(Palette.wisteriaSoft, in: .rect(cornerRadius: 7))
          VStack(alignment: .leading, spacing: 2) {
            Text(attachment.name).font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.ink).lineLimit(1).truncationMode(.middle)
            if !attachment.detail.isEmpty {
              Text(attachment.detail).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
            }
          }
        }
        .padding(.leading, 9).padding(.trailing, 12)
        .frame(height: side)
        .frame(maxWidth: 190)
        .background(Palette.well, in: .rect(cornerRadius: 9))
      }
    }
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.line, lineWidth: 0.5))
    .overlay(alignment: .topTrailing) {
      if hovered {
        Button(action: remove) {
          Image(systemName: "xmark").font(.system(size: 7.5, weight: .bold)).foregroundStyle(Palette.surface)
            .frame(width: 16, height: 16).background(Palette.ink2, in: .circle)
            .overlay(Circle().strokeBorder(Palette.surface, lineWidth: 1.5))
        }
        .buttonStyle(.plain)
        .offset(x: 6, y: -6)
        .transition(.opacity)
        .accessibilityLabel("移除 \(attachment.name)")
      }
    }
    .onHover { hovered = $0 }
    .animation(.easeOut(duration: 0.12), value: hovered)
    .help(attachment.name)
  }
}

/// Lays out the sheet's three parts: the attach key, the text, the seal. One line of text sits between the keys. Text
/// that needs more takes the sheet's full width, and the keys move to a row of their own under it, so nothing is left
/// empty beside a long draft. Which of the two it is follows from the text and the width alone.
private struct SheetLayout: Layout {
  private let key: CGFloat = 28, pad: CGFloat = 8, gap: CGFloat = 6, margin: CGFloat = 10

  /// The text's height when the text has the full width, or nil while one line fits between the keys.
  private func stacked(_ text: LayoutSubview, width: CGFloat) -> CGFloat? {
    let between = text.sizeThatFits(ProposedViewSize(width: width - (pad + key + gap) * 2, height: nil)).height
    if between <= Prose.lineHeight + 0.5 { return nil }
    return text.sizeThatFits(ProposedViewSize(width: width - margin * 2, height: nil)).height
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? 480
    guard subviews.count == 3 else { return CGSize(width: width, height: key + pad * 2) }
    if let height = stacked(subviews[1], width: width) { return CGSize(width: width, height: margin + height + gap + key + pad) }
    return CGSize(width: width, height: key + pad * 2)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    guard subviews.count == 3 else { return }
    let square = ProposedViewSize(width: key, height: key)
    let keys = bounds.maxY - pad - key
    subviews[0].place(at: CGPoint(x: bounds.minX + pad, y: keys), proposal: square)
    subviews[2].place(at: CGPoint(x: bounds.maxX - pad - key, y: keys), proposal: square)
    if let height = stacked(subviews[1], width: bounds.width) {
      subviews[1].place(at: CGPoint(x: bounds.minX + margin, y: bounds.minY + margin), proposal: ProposedViewSize(width: bounds.width - margin * 2, height: height))
    } else {
      subviews[1].place(at: CGPoint(x: bounds.minX + pad + key + gap, y: bounds.midY - Prose.lineHeight / 2),
        proposal: ProposedViewSize(width: bounds.width - (pad + key + gap) * 2, height: Prose.lineHeight))
    }
  }
}

/// A quiet control on the rail: its ground only shows under the pointer, or while its panel is open.
private struct RailButton<Label: View>: View {
  var active = false
  let help: String
  let action: () -> Void
  @ViewBuilder let label: Label
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 5) { label }
        .font(.system(size: Metrics.label))
        .foregroundStyle(active || hovered ? Palette.ink2 : Palette.ink3)
        .padding(.horizontal, 7)
        .frame(height: 24)
        // The rail lies on `well`, where the plain hover fill would not show.
        .background(active || hovered ? Palette.select : .clear, in: .rect(cornerRadius: 7))
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
    .help(help)
  }
}

/// A hairline between two groups on the rail.
private struct RailRule: View {
  var body: some View { Rectangle().fill(Palette.line2).frame(width: 0.5, height: 12).padding(.horizontal, 3) }
}

/// A square key on the sheet, the seal's quiet twin.
private struct SheetKey: View {
  let symbol: String
  let help: String
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      Image(systemName: symbol).font(.system(size: 13, weight: .medium))
        .foregroundStyle(hovered ? Palette.ink2 : Palette.ink3)
        .frame(width: 28, height: 28)
        .background(hovered ? Palette.hover : .clear, in: .rect(cornerRadius: 8))
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
    .help(help)
    .accessibilityLabel(help)
  }
}

/// The seal: a rounded square, not a circle. It sends; while Wivyn works it is what stops it.
private struct Seal: View {
  let running: Bool
  let ready: Bool
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      Image(systemName: running ? "stop.fill" : "arrow.up")
        .font(.system(size: running ? 9.5 : 12, weight: .semibold))
        .contentTransition(.symbolEffect(.replace))
        .foregroundStyle(running ? Palette.wisteriaInk : ready ? Palette.paper : Palette.ink4)
        .frame(width: 28, height: 28)
        .background(ground, in: .rect(cornerRadius: 8))
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .disabled(!running && !ready)
    .onHover { hovered = $0 }
    .animation(.easeOut(duration: 0.15), value: running)
    .animation(.easeOut(duration: 0.15), value: ready)
    .help(running ? "停下这一轮" : "发送（↩）")
    .accessibilityLabel(running ? "停止" : "发送")
  }

  private var ground: Color {
    if running { return hovered ? Palette.wisteriaSoftHover : Palette.wisteriaSoft }
    if ready { return hovered ? Palette.wisteriaHover : Palette.wisteria }
    return Palette.well
  }
}
