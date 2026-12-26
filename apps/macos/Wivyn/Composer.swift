import AppKit
import SwiftUI
import UniformTypeIdentifiers
import WivynKit

/// How much of the rail's secondary copy fits in the composer's current width.
private enum RailDensity {
  case full, compact, tight

  init(width: CGFloat) {
    if width >= 560 { self = .full }
    else if width >= 390 { self = .compact }
    else { self = .tight }
  }
}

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

  private enum Panel { case project, git, context, processes, lsp, model, thinking }

  @Environment(Session.self) private var session
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.flightCoordinator) private var flightCoordinator
  @State private var atmosphere = AtmospherePreferences.shared
  @State private var attachmentNotice: String?
  @State private var focused = false
  @State private var composing = false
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
  @State private var impactDepressed = false
  @State private var impactTask: Task<Void, Never>?
  @State private var railWidth: CGFloat = 680

  private var text: String { session.draftText(for: session.selection) }
  private var attachments: [Attachment] { session.attachments(for: session.selection) }
  private var textBinding: Binding<String> {
    let targetId = session.selection
    return Binding(
      get: { session.draftText(for: targetId) },
      set: { session.setDraftText($0, for: targetId) }
    )
  }
  private var running: Bool { conversation.turns.contains { $0.status == .pending } }
  private var submitting: Bool { session.isSubmitting(session.selection) }
  private var cancelling: Bool { session.isCancelling(session.selection) }
  private var waitingAsk: WaitingAsk? { session.waitingAsk }
  private var answeringAsk: Bool { session.isAnsweringAsk(for: session.selection) }
  private var trimmedText: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var quotes: [QuoteDraft] { session.quotes(for: session.selection) }
  private var hasInput: Bool { !trimmedText.isEmpty || !attachments.isEmpty || !quotes.isEmpty }
  private var canAnswerInComposer: Bool {
    guard let waitingAsk else { return false }
    return waitingAsk.question.allowsText && hasInput
  }
  private var ready: Bool {
    if waitingAsk != nil {
      return canAnswerInComposer && !answeringAsk && !submitting
    }
    return !submitting && hasInput
  }
  private var project: ConversationProject? { session.activeProject }
  private var model: ComposerModel? {
    guard let composer = conversation.composer else { return nil }
    return composer.models.first { $0.id == composer.current && (composer.currentProvider == nil || $0.provider == composer.currentProvider) }
  }
  private var thinking: Thinking { Thinking(conversation.composer?.thinking) }
  private var thinkingBinding: Binding<Thinking> {
    Binding(get: { thinking }, set: { session.setThinking($0) })
  }

  var body: some View {
    VStack(spacing: 0) {
      if !todos.isEmpty { TodoStrip(todos: todos).padding(.horizontal, -2) }
      if !conversation.queued.isEmpty {
        ComposerQueueBar(
          items: conversation.queued,
          onEdit: { session.editQueued($0) },
          onPromoteToInterject: { session.promoteQueuedToInterject($0) },
          onRemove: { session.dequeue($0) }
        )
        .padding(.horizontal, -2)
      }
      sheet
      rail
        .zIndex(1)
    }
    .padding(4)
    .background {
      ComposerFrameBackground(
        focused: focused,
        showFocusBeam: focused && (atmosphere.circadianLightEnabled || atmosphere.moodOpticsEnabled)
      )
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
    .onChange(of: session.selection) { composing = false }
    .onChange(of: flightCoordinator?.composerImpactNonce ?? 0) { _, newValue in
      guard newValue > 0, !Motion.reduce else { return }
      triggerComposerRecoil(durationMs: 78)
    }
    .onChange(of: flightCoordinator?.composerLaunchNonce ?? 0) { _, newValue in
      guard newValue > 0, !Motion.reduce else { return }
      triggerComposerRecoil(durationMs: 82)
    }
    .scaleEffect(x: impactDepressed ? 1.007 : 1.0, y: impactDepressed ? 0.990 : 1.0, anchor: .bottom)
    .offset(y: impactDepressed ? 3.5 : 0)
    .animation(Motion.hoverOut, value: focused)
    .animation(Motion.hoverOut, value: dropping)
    .animation(Motion.reveal ?? Motion.leave, value: attachments.map(\.id))
    .animation(Motion.responseSpring(response: 0.26, dampingFraction: 0.86), value: quotes.map(\.id))
    .onAppear(perform: preset)
    .onDisappear {
      impactTask?.cancel()
      impactTask = nil
    }
    .onChange(of: session.composerFocusNonce) { proxy.focus() }
    .onChange(of: session.selection) {
      panel = nil
      suggestions = []
      trigger = nil
      hushed = false
      attachmentNotice = nil
    }
  }

  // MARK: The sheet

  private var sheet: some View {
    let answeringViaSeal = waitingAsk != nil && canAnswerInComposer
    let queueModeWhileRunning = running && !answeringViaSeal && hasInput
    let sealRunning = answeringViaSeal ? (answeringAsk || submitting) : (running && !queueModeWhileRunning || submitting)
    return VStack(alignment: .leading, spacing: 0) {
      if !attachments.isEmpty { tray }
      if !quotes.isEmpty {
        ComposerQuoteBar(quotes: quotes) { quoteId in
          withAnimation(Motion.responseSpring(response: 0.26, dampingFraction: 0.86)) {
            session.removeQuote(quoteId, for: session.selection)
          }
        }
        .transition(.asymmetric(
          insertion: .opacity,
          removal: .opacity.combined(with: .scale(scale: 0.96, anchor: .top))
        ))
      }
      if let waitingAsk { askAssociationRow(waitingAsk) }
      if let activeNotice { noticeRow(activeNotice) }
      SheetLayout {
        SheetKey(symbol: "plus", help: "添加文件或图片", action: attach)
        ComposerInput(
          text: textBinding,
          minLines: roomy ? 3 : 1,
          proxy: proxy,
          onTrigger: { trigger = $0 },
          onCompose: { composing = $0 },
          onKey: key,
          onPaste: take,
          onFocus: { focused = $0 }
        )
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("conversation")) } action: { frame in
          if frame.width > 0, frame.height > 0 {
            flightCoordinator?.inputFrame = frame
          }
        }
        .overlay(alignment: .topLeading) {
          if trimmedText.isEmpty && !composing {
            Text(running && waitingAsk == nil ? "运行中也可继续输入：回车排队，点插话立即纠偏…" : placeholder)
              .font(.system(size: Metrics.body)).tracking(Metrics.bodyTracking).foregroundStyle(Palette.ink4)
              .frame(height: Prose.lineHeight).allowsHitTesting(false)
          }
        }
        HStack(spacing: 4) {
          if queueModeWhileRunning {
            Button {
              _ = session.sendInterject(hasAttachments: !attachments.isEmpty)
            } label: {
              HStack(spacing: 3) {
                WivynIcon(.cornerDownRight, size: 11.5, color: Palette.wisteriaInk, background: Palette.wisteriaSoft)
                Text("插话")
                  .font(.system(size: Metrics.meta, weight: .medium))
              }
              .foregroundStyle(Palette.wisteriaInk)
              .padding(.horizontal, 8)
              .frame(height: 26)
              .background(Palette.wisteriaSoft, in: .capsule)
              .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .help("在下一个工具间隙立即递入当前轮次")
            .accessibilityLabel("中途插话")
            .accessibilityIdentifier("composer.interject")
          }
          SendSeal(
            running: sealRunning,
            ready: ready,
            action: (running && !answeringViaSeal && !queueModeWhileRunning) ? { if !cancelling { session.stop() } } : send
          )
          .disabled(submitting || cancelling || answeringAsk)
        }
      }
    }
    // The edge is drawn under the sheet's content, so nothing that floats from it is crossed by it.
    .background {
      RoundedRectangle(cornerRadius: 14).fill(Palette.surface).shadow(color: Palette.shadow.opacity(0.07), radius: 3, y: 1)
      RoundedRectangle(cornerRadius: 14).strokeBorder(
        impactDepressed ? Palette.wisteria.opacity(0.55) : (focused ? Palette.petal : Palette.line2),
        lineWidth: (focused || impactDepressed) ? 1 : 0.5
      )
    }
  }

  private func triggerComposerRecoil(durationMs: Int) {
    impactTask?.cancel()
    withAnimation(Motion.fade(0.075)) {
      impactDepressed = true
    }
    impactTask = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(durationMs))
      guard !Task.isCancelled else { return }
      withAnimation(Motion.responseSpring(response: 0.30, dampingFraction: 0.52)) {
        impactDepressed = false
      }
    }
  }

  private func askAssociationRow(_ ask: WaitingAsk) -> some View {
    HStack(spacing: 6) {
      WivynIcon(
        .messageCircleQuestion,
        size: 12.5,
        color: ask.question.allowsText ? Palette.wisteriaInk : Palette.ink3,
        background: Palette.surface
      )
      Text(ask.question.allowsText ? "正在回答：\(ask.question.text)" : "请在上方选项中回答：\(ask.question.text)")
        .font(.system(size: Metrics.meta))
        .foregroundStyle(ask.question.allowsText ? Palette.ink2 : Palette.ink3)
        .lineLimit(1)
      Spacer(minLength: 4)
    }
    .padding(.horizontal, 12)
    .padding(.top, attachments.isEmpty ? 8 : 6)
    .padding(.bottom, 2)
    .accessibilityIdentifier("composer.answeringQuestion")
  }

  private var tray: some View {
    NativeScrollView(.horizontal, showsIndicators: false, tag: "composer-tray") {
      HStack(spacing: 8) {
        ForEach(attachments) { attachment in
          AttachmentTile(attachment: attachment) { session.removeAttachment(attachment.id, for: session.selection) }
            .transition(.mist(blur: 4, scale: 0.9))
        }
      }
      // Room for the remove marks, which sit on the tiles' corners.
      .padding(.top, 6).padding(.trailing, 6)
    }
    .padding(.horizontal, 10)
    .padding(.top, 4)
  }

  private func noticeRow(_ notice: ComposerNotice) -> some View {
    HStack(spacing: 8) {
      Text(notice.message)
        .font(.system(size: Metrics.meta))
        .foregroundStyle(Palette.roseInk)
        .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 4)
      if let action = notice.action {
        Button(action.label) { session.performNoticeAction(action) }
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
          .buttonStyle(.plain)
      }
    }
    .padding(.horizontal, 12)
    .padding(.top, (attachments.isEmpty && waitingAsk == nil) ? 8 : 4)
    .padding(.bottom, 2)
  }

  /// What the owner should know about what lies on the sheet.
  private var activeNotice: ComposerNotice? {
    if let sessionNotice = session.composerNotice(for: session.selection) { return sessionNotice }
    if let attachmentNotice { return ComposerNotice(message: attachmentNotice) }
    if let model, conversation.composer?.images == false, attachments.contains(where: \.isImage) {
      return ComposerNotice(message: "\(model.label) 看不了图片", action: .configureModel)
    }
    return nil
  }

  private var landing: some View {
    RoundedRectangle(cornerRadius: 18).fill(Palette.wisteriaSoft.opacity(0.94))
      .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Palette.petal, style: StrokeStyle(lineWidth: 1, dash: [5, 4])))
      .overlay {
        WivynIconLabel(title: "松手添加", icon: .arrowDownToLine, size: 13.5, color: Palette.wisteriaInk)
          .font(.system(size: Metrics.label, weight: .medium))
      }
      .transition(.opacity)
  }

  // MARK: The rail

  private var rail: some View {
    railContent(density: RailDensity(width: railWidth))
      .padding(.top, 6)
      .padding(.bottom, 2)
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
        if width > 0, abs(railWidth - width) > 1 { railWidth = width }
      }
  }

  /// Fits what the message is said into. When the width gets tight, secondary words fold away before anything is
  /// squeezed into a single ellipsised character; widening the window brings them back.
  private func railContent(density: RailDensity) -> some View {
    HStack(spacing: 0) {
      RailButton(active: panel == .project, help: project?.cwd ?? "选一个项目文件夹，Wivyn 就在里面干活", action: { toggle(.project) }) {
        WivynIcon(.folder, size: 13.5, emphasized: panel == .project, background: Palette.paper, trigger: panel == .project)
        if density != .tight {
          if let project {
            let name = URL(filePath: project.cwd).lastPathComponent
            if density == .compact {
              ViewThatFits(in: .horizontal) {
                Text(name).fixedSize()
                Text(name)
                  .lineLimit(1)
                  .truncationMode(.middle)
                  .frame(maxWidth: 110, alignment: .leading)
              }
            } else {
              Text(name).lineLimit(1).truncationMode(.middle)
            }
            if density == .full, session.gitStatus?.isRepo != true, let branch = project.branch {
              Text(branch).foregroundStyle(Palette.ink4).lineLimit(1)
            }
          } else {
            Text("项目").foregroundStyle(Palette.ink4)
          }
        }
      }
      .disabled(session.working.contains(session.selection ?? ""))
      .accessibilityLabel(project.map { "项目 \(URL(filePath: $0.cwd).lastPathComponent)" } ?? "选择项目")
      .floating(panel == .project, close: close) {
        ProjectPanel(current: project, recent: recent) { session.setProject($0); panel = nil }
      }

      if let git = session.gitStatus, git.isRepo {
        RailRule()
        RailButton(
          active: panel == .git,
          help: "Git 状态：查看分支、改动文件或快速 Review / 提交",
          action: {
            toggle(.git)
            if panel == .git { session.refreshGitStatus() }
          }
        ) {
          GitCapsuleButtonLabel(status: git, compact: density != .full)
        }
        .accessibilityLabel("Git 分支 \(git.branch ?? "HEAD")")
        .accessibilityIdentifier("composer.git")
        .floating(panel == .git, close: close) {
          GitStatusPanel(
            status: git,
            refreshing: session.gitRefreshing,
            onRefresh: { session.refreshGitStatus() },
            onQuickPrompt: { prompt in
              panel = nil
              session.setDraftText(prompt, for: session.selection)
              session.requestComposerFocus()
            }
          )
        }
        .transition(.mist(blur: 3, scale: 0.9))
      }

      RailRule()
      let planOn = conversation.plan?.on == true
      RailButton(
        active: planOn,
        help: planOn ? "已开启计划模式：Wivyn 先只读调研并交出计划，点此关闭" : "开启计划模式：先做计划，等你确认再动手",
        action: { session.setPlanMode(!planOn) }
      ) {
        WivynIcon(.listTodo, size: 13.5, emphasized: planOn, background: Palette.paper, trigger: planOn)
        if density != .tight { Text("计划") }
      }
      .disabled(running || submitting || session.isUpdatingPlan(session.selection))
      .accessibilityLabel(planOn ? "计划模式，已开启" : "计划模式，已关闭")
      .accessibilityIdentifier("composer.planMode")

      if let context = conversation.composer?.context, context.tokens > 0 {
        RailRule()
        RailButton(active: panel == .context, help: "上下文用了 \(compact(context.tokens))，共 \(compact(context.limit))", action: { toggle(.context) }) {
          ContextGauge(context: context)
          if density == .full {
            Text(context.fraction.formatted(.percent.precision(.fractionLength(0))))
              .monospacedDigit()
              .contentTransition(.numericText(value: context.fraction))
              .animation(Motion.reveal ?? Motion.leave, value: context.tokens)
          }
        }
        .accessibilityLabel("上下文")
        .floating(panel == .context, close: close) {
          ContextPanelWithObservability(
            context: context,
            conversationId: session.selection,
            core: session.core,
            sampleInspection: session.design ? DesignFixtures.contextInspection(for: session.selection) : nil
          )
        }
      }

      // Only while something runs: no process, no capsule.
      let liveProcesses = conversation.processes.filter { $0.status == .running }.count
      if liveProcesses > 0 {
        RailRule()
        RailButton(active: panel == .processes, help: "后台进程：看输出、终止", action: { toggle(.processes) }) {
          Circle().fill(Palette.moss).frame(width: 5, height: 5)
          if density != .tight {
            Text("\(liveProcesses) 个进程")
              .monospacedDigit()
              .contentTransition(.numericText(value: Double(liveProcesses)))
              .animation(Motion.reveal ?? Motion.leave, value: liveProcesses)
          }
        }
        .accessibilityLabel("\(liveProcesses) 个后台进程")
        .accessibilityIdentifier("composer.processes")
        .floating(panel == .processes, close: close) { ProcessesPanel(processes: conversation.processes) }
        .transition(.mist(blur: 3, scale: 0.9))
      }

      // Only while an LSP server is active for this workspace: instant reassurance without clutter.
      let activeLsp = session.activeLspServers(for: project?.cwd)
      if !activeLsp.isEmpty {
        RailRule()
        let label = activeLsp.count == 1 ? activeLsp[0].shortBadge : "LSP"
        RailButton(active: panel == .lsp, help: "已激活的语言服务：查看工作区或停止", action: { toggle(.lsp) }) {
          Circle().fill(Palette.moss).frame(width: 5, height: 5)
          WivynIcon(.braces, size: 13, emphasized: panel == .lsp, background: Palette.paper)
          if density == .full { Text(label) }
        }
        .accessibilityLabel("已激活的 LSP：\(label)")
        .accessibilityIdentifier("composer.lsp")
        .floating(panel == .lsp, close: close) {
          LspPanel(servers: activeLsp, manage: { panel = nil; session.openSettings(.lsp) })
        }
        .transition(.mist(blur: 3, scale: 0.9))
      }

      Spacer(minLength: 8)

      if let composer = conversation.composer {
        RailButton(active: panel == .model, help: model?.label ?? "换一个模型", action: { toggle(.model) }) {
          if let model {
            let parts = ModelNameParts(model.label)
            let capped = ModelPanel.inlineTextWidth(for: model) > 220
            ModelMark(model: model, size: 13)
            if density != .tight {
              HStack(alignment: .firstTextBaseline, spacing: 1) {
                if let ns = parts.namespace {
                  Text(ns + "/")
                    .foregroundStyle(Palette.ink4)
                    .lineLimit(1)
                    .truncationMode(.middle)
                }
                Text(parts.name)
                  .foregroundStyle(Palette.ink2)
                  .lineLimit(1)
                  .truncationMode(.middle)
                  .layoutPriority(1)
              }
              .frame(width: capped ? 220 : nil, alignment: .leading)
            }
            WivynIcon(.chevronDown, size: 10.5, color: Palette.ink4, background: Palette.paper)
          } else if density != .tight {
            Text("还没有模型").foregroundStyle(Palette.roseInk)
          }
        }
        .accessibilityLabel(model.map { "模型 \($0.label)" } ?? "还没有模型")
        .floating(panel == .model, edge: .trailing, close: close) {
          ModelPanel(models: composer.models, current: model, manage: { panel = nil; session.openSettings(.models) }) { session.choose($0); panel = nil }
        }
        if let model, model.reasoning != false {
          let stops = Thinking.stops(for: model.thinkingLevels)
          let widestLabel = stops.map(\.short).max(by: { $0.count < $1.count }) ?? "High"
          RailRule()
          RailButton(active: panel == .thinking, help: "回答前想多久（\(thinking.title) · \(thinking.note)）", action: { toggle(.thinking) }) {
            ThinkingMeter(level: thinking, stops: stops)
            if density == .full {
              ZStack(alignment: .leading) {
                Text(widestLabel).hidden()
                Text(thinking.short).foregroundStyle(Palette.ink2)
              }
            }
          }
          .accessibilityLabel("Thinking \(thinking.title)")
          .floating(panel == .thinking, edge: .trailing, close: close) { ThinkingPanel(level: thinkingBinding, stops: stops) }
        }
      }
    }
    .padding(.horizontal, 4)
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
      if waitingAsk != nil {
        if !submitting, !answeringAsk, hasInput {
          _ = session.send(hasAttachments: !attachments.isEmpty)
        }
      } else if !submitting, hasInput {
        send()
      }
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
    guard ready else { return }
    flightCoordinator?.captureLaunchOrigin()
    _ = session.send(hasAttachments: !attachments.isEmpty)
  }

  private func attach() {
    let panel = NSOpenPanel()
    panel.canChooseFiles = true
    panel.canChooseDirectories = true
    panel.allowsMultipleSelection = true
    panel.prompt = "添加"
    if panel.runModal() == .OK { add(panel.urls) }
    proxy.focus()
  }

  /// A paste that is a file or an image lands in the tray; anything else is text for the text view.
  private func take(_ pasteboard: NSPasteboard) -> Bool {
    guard let pasted = ComposerAttachment.fromPasteboard(pasteboard), !pasted.isEmpty else {
      return false
    }
    for item in pasted { add(item) }
    return true
  }

  private func add(_ urls: [URL]) {
    for url in urls {
      add(ComposerAttachment.fromURL(url))
    }
  }

  private func add(_ attachment: Attachment) {
    if attachment.isImage, attachments.count(where: \.isImage) >= AttachmentLimits.maxImages {
      showTemporaryNotice("一条消息最多带 \(AttachmentLimits.maxImages) 张图片")
      return
    }
    if !attachment.isImage, attachments.count(where: { !$0.isImage }) >= AttachmentLimits.maxFiles {
      showTemporaryNotice("一条消息最多附带 \(AttachmentLimits.maxFiles) 个文件或文件夹")
      return
    }
    session.appendAttachment(attachment, for: session.selection)
  }

  private func showTemporaryNotice(_ message: String) {
    attachmentNotice = message
    Task {
      try? await Task.sleep(for: .seconds(3))
      if attachmentNotice == message { attachmentNotice = nil }
    }
  }

  /// `-composer <state>` opens the sample on one of the composer's states, for looking at it directly.
  private func preset() {
    // A page that sent the owner here to ask for something left the first words.
    if let draft = session.draft {
      session.setDraftText(draft, for: session.selection)
      session.draft = nil
    }
    guard session.design, let state = UserDefaults.standard.string(forKey: "composer") else { return }
    switch state {
    case "long":
      session.setDraftText("把 CoreCommand 里找 node 的那段拆出来，顺序是：\n1. 先看 WIVYN_NODE\n2. 再看 fnm 固定的那个版本\n3. 都没有就直接报错，别悄悄退回系统的 node\n\n改完跑一遍 WivynKit 的测试，结果贴给我。", for: session.selection)
    case "files": session.setAttachments(DesignFixtures.attachments, for: session.selection)
    case "mention": session.setDraftText("这两处重复的逻辑能不能合并：@Comp", for: session.selection)
    case "command": session.setDraftText("/", for: session.selection)
    case "project": panel = .project
    case "context": panel = .context
    case "model": panel = .model
    case "thinking": panel = .thinking
    default: break
    }
  }
}

/// A file or an image that goes with the message.
typealias Attachment = ComposerAttachment

/// The icon a file goes by, from its name.
func symbol(for name: String) -> String {
  fileSymbol(for: name)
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
          WivynIcon(WivynIconMapper.lineName(for: attachment.symbol), size: 14, color: Palette.wisteriaInk, emphasized: true, background: Palette.wisteriaSoft, active: hovered)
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
          WivynIcon(.x, size: 9.5, color: Palette.surface, strokeWidth: 2.2, background: Palette.ink2)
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
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .help(attachment.name)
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
        .foregroundStyle(active || hovered ? Palette.wisteriaInk : Palette.ink3)
        .wivynIconActive(hovered)
        .wivynIconColor(active || hovered ? Palette.wisteriaInk : Palette.ink3)
        .padding(.horizontal, 7)
        .frame(height: 24)
        .modifier(Haze(forced: active))
        .contentShape(.rect)
    }
    .buttonStyle(Squish())
    .onHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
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

  var body: some View {
    Button(action: action) {
      WivynIcon(WivynIconMapper.lineName(for: symbol), size: 15, background: Palette.surface)
    }
      .buttonStyle(KeyButton())
      .help(help)
      .accessibilityLabel(help)
  }
}
