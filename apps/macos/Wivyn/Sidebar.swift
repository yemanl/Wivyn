import AppKit
import SwiftUI
import WivynKit

/// One row per conversation. From the top: search and a new conversation, what Wivyn is working on or has ready,
/// then each project's conversations and the loose ones under 最近, pinned ones first within their group. Search also finds archived history.
struct Sidebar: View {
  @Environment(Session.self) private var session
  @State private var expandedShowAllProjects: Set<String> = []

  private var hasNow: Bool { !session.workingConversations.isEmpty || !session.finishedConversations.isEmpty }

  private enum ListEntry: Identifiable {
    case projectHeader(project: SidebarProject, count: Int, expanded: Bool)
    case projectConversation(ConversationMetadata)
    case projectEmpty(cwd: String)
    case projectToggleMore(cwd: String, hiddenCount: Int, showAll: Bool)
    case emptyProjectsPrompt
    case groupLabel(id: String, title: String)
    case looseConversation(ConversationMetadata)
    case emptyLoosePrompt

    var id: String {
      switch self {
      case .projectHeader(let project, _, _): "project.header.\(project.cwd)"
      case .projectConversation(let c): "conv.\(c.conversationId)"
      case .projectEmpty(let cwd): "project.empty.\(cwd)"
      case .projectToggleMore(let cwd, _, _): "project.more.\(cwd)"
      case .emptyProjectsPrompt: "project.empty.prompt"
      case .groupLabel(let id, _): "label.\(id)"
      case .looseConversation(let c): "conv.\(c.conversationId)"
      case .emptyLoosePrompt: "loose.empty.prompt"
      }
    }
  }

  private var groupEntries: [ListEntry] {
    var out: [ListEntry] = []
    if session.projects.isEmpty {
      out.append(.groupLabel(id: "projects", title: "项目"))
      out.append(.emptyProjectsPrompt)
    } else {
      for project in session.projects {
        let convs = session.conversations(in: project)
        let expanded = session.expandedProjects.contains(project.cwd)
        out.append(.projectHeader(project: project, count: convs.count, expanded: expanded))
        if expanded {
          if convs.isEmpty {
            out.append(.projectEmpty(cwd: project.cwd))
          } else {
            let showAll = expandedShowAllProjects.contains(project.cwd)
            let visible = showAll ? convs : Array(convs.prefix(5))
            for conv in visible {
              out.append(.projectConversation(conv))
            }
            if convs.count > 5 {
              out.append(.projectToggleMore(cwd: project.cwd, hiddenCount: convs.count - 5, showAll: showAll))
            }
          }
        }
      }
    }
    out.append(.groupLabel(id: "recent", title: "最近"))
    let loose = session.looseConversations
    if loose.isEmpty {
      out.append(.emptyLoosePrompt)
    } else {
      for conv in loose {
        out.append(.looseConversation(conv))
      }
    }
    return out
  }

  var body: some View {
    VStack(spacing: 0) {
      VStack(spacing: 6) {
        HStack(spacing: 4) {
          if session.searching { SearchField() } else { SearchRest() }
          IconButton(symbol: "square.and.pencil", help: "新对话（⌘N）") { session.newConversation() }
            .accessibilityIdentifier("sidebar.newConversation")
        }
        if hasNow { NowLine().transition(.mist(blur: 5, y: -6)) }
      }
      .padding(.horizontal, Metrics.sidebarInset)
      .padding(.top, 6)

      NativeScrollView(showsIndicators: false, tag: "sidebar") {
        VStack(spacing: 1) {
          if session.searching && !session.query.isEmpty { results } else { groups }
        }
        // The slip is drawn once, behind the rows, and stretches from one to the next.
        .modifier(SlipTrack())
        .padding(.horizontal, Metrics.sidebarInset)
        .padding(.bottom, 8)
        .animation(Motion.reveal, value: session.conversations.map(\.conversationId))
        .animation(Motion.reveal, value: session.pins)
        .animation(Motion.reveal, value: session.expandedProjects)
        .animation(Motion.reveal, value: expandedShowAllProjects)
      }

      VStack(spacing: 1) {
        SidebarAction(title: "日程", symbol: "calendar", shortcut: "⇧⌘T", selected: session.place == .schedule) { session.openSchedule() }
          .accessibilityIdentifier("sidebar.schedule")
        SidebarAction(title: "心智", symbol: "camera.macro", shortcut: "⇧⌘M", selected: session.place == .mind, note: mindNote, wakeBeacon: session.hasUnseenWakeBeacon && mindNote == nil) { session.openMind() }
          .help(session.hasUnseenWakeBeacon ? "刚睡醒，留了句话给你" : "")
          .accessibilityIdentifier("sidebar.mind")
        SidebarAction(title: "设置", symbol: "gearshape", shortcut: "⌘,") { session.openSettings() }
          .accessibilityIdentifier("sidebar.settings")
      }
      .modifier(SlipTrack())
      .padding(.horizontal, Metrics.sidebarInset)
      .padding(.bottom, 10)
    }
    .focusEffectDisabled()
    .animation(Motion.reveal, value: hasNow)
    .alert("项目操作未完成", isPresented: Binding(get: { session.sidebarError != nil }, set: { if !$0 { session.sidebarError = nil } })) {
      Button("好", role: .cancel) { session.sidebarError = nil }
    } message: { Text(session.sidebarError ?? "") }
  }

  /// Asleep or out exploring, she says so beside her mind's row.
  private var mindNote: String? {
    guard session.mind.loaded else { return nil }
    return switch session.mind.state {
    case .awake: nil
    case .sleeping: "睡着了"
    case .exploring: "探索中"
    }
  }

  private var groups: some View {
    ForEach(groupEntries) { entry in
      switch entry {
      case .projectHeader(let project, let count, let expanded):
        ProjectHeaderRow(
          project: project,
          count: count,
          expanded: expanded,
          onToggle: {
            if expanded {
              session.expandedProjects.remove(project.cwd)
              expandedShowAllProjects.remove(project.cwd)
            } else {
              session.expandedProjects.insert(project.cwd)
            }
          }
        )
      case .projectConversation(let conv), .looseConversation(let conv):
        ConversationRow(conversation: conv)
      case .projectEmpty:
        Text("还没有对话")
          .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.leading, Metrics.sidebarInset)
          .frame(height: Metrics.sidebarRow)
      case .projectToggleMore(let cwd, let hiddenCount, let showAll):
        Button(showAll ? "收起" : "还有 \(hiddenCount) 段") {
          if showAll { expandedShowAllProjects.remove(cwd) }
          else { expandedShowAllProjects.insert(cwd) }
        }
        .buttonStyle(.plain)
        .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, Metrics.sidebarInset)
        .frame(height: Metrics.sidebarRow)
      case .emptyProjectsPrompt:
        Button("添加文件夹，把相关对话放在一起") { pickProject(session) }
          .buttonStyle(.plain)
          .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, Metrics.sidebarInset)
          .frame(height: Metrics.sidebarRow)
      case .groupLabel(_, let title):
        GroupLabel(title: title)
      case .emptyLoosePrompt:
        Text("从一段新对话开始")
          .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, Metrics.sidebarInset)
          .frame(height: Metrics.sidebarRow)
      }
    }
  }

  @ViewBuilder private var results: some View {
    let found = session.conversations.filter { $0.matches(session.query) }.sorted { $0.updatedAt > $1.updatedAt }
    GroupLabel(title: found.isEmpty ? "没有找到对话" : "\(found.count) 个结果")
    rows(found)
  }

  /// Search results are away from their projects, so each says which one it belongs to.
  private func rows(_ conversations: [ConversationMetadata]) -> some View {
    ForEach(conversations, id: \.conversationId) { conversation in
      ConversationRow(conversation: conversation, note: conversation.project.map { URL(filePath: $0.cwd).lastPathComponent })
    }
  }
}

@MainActor func pickProject(_ session: Session) {
  let panel = NSOpenPanel()
  panel.canChooseDirectories = true
  panel.canChooseFiles = false
  panel.prompt = "添加项目"
  if panel.runModal() == .OK, let url = panel.url { session.updateProject(.add(.init(cwd: url.path))) }
}

/// What Wivyn is working on, or what ended while the owner was elsewhere and waits to be looked at. A click goes
/// there; with several, each click goes to the next.
private struct NowLine: View {
  @Environment(Session.self) private var session

  var body: some View {
    let working = session.workingConversations
    let pool = working.isEmpty ? session.finishedConversations : working
    if let shown = pool.first(where: { $0.conversationId != session.selection }) ?? pool.first {
      let note = working.isEmpty ? (pool.count > 1 ? "\(pool.count) 件等你看" : "等你看") : pool.count > 1 ? "共 \(pool.count) 件" : nil
      Button {
        session.selection = shown.conversationId
      } label: {
        HStack(spacing: 8) {
          SidebarWorkIndicator(open: working.isEmpty)
          Text(shown.title).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink2).lineLimit(1)
            .id(shown.conversationId)
            .transition(.asymmetric(insertion: .mist(blur: 4, y: 6), removal: .mist(blur: 4, y: -6)))
          Spacer(minLength: 4)
          if let note { Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).fixedSize() }
        }
        .padding(.horizontal, Metrics.sidebarInset)
        .frame(height: Metrics.sidebarRow)
        .modifier(Haze())
        .background(Palette.well)
        .clipShape(.rect(cornerRadius: 7))
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .animation(Motion.spring(0.3) ?? Motion.leave, value: shown.conversationId)
      .help(working.isEmpty ? "已经停下，等你看" : "正在进行")
      .accessibilityLabel((working.isEmpty ? "等你看：" : "正在进行：") + shown.title + (pool.count > 1 ? "，共 \(pool.count) 件" : ""))
    }
  }
}

/// A run in a row. Working, a bud that opens and closes, `· o O o` (docs/design/README.md#motion); every bud counts from the same
/// moment, so they move together. Ended and not yet looked at, it stays open and still. Under reduced motion it never moves.
struct Bud: View {
  var open = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private static let frames = ["·", "o", "O", "o"]

  var body: some View {
    TimelineView(.periodic(from: Date(timeIntervalSinceReferenceDate: 0), by: 0.45)) { context in
      Text(open ? "O" : reduceMotion ? "o" : Self.frames[Int((context.date.timeIntervalSinceReferenceDate / 0.45).rounded()) % 4])
        .font(.system(size: Metrics.ui, weight: .semibold))
        .foregroundStyle(open ? Palette.petal : Palette.wisteria)
    }
    .frame(width: 12)
    // Opening is felt once, as the run ends.
    .phaseAnimator(reduceMotion ? [1.0] : [1.0, 1.5, 1.0], trigger: open) { view, scale in
      view.scaleEffect(scale)
    } animation: { _ in (Motion.spring(0.3, bounce: 0.45) ?? Motion.leave) }
    .accessibilityLabel(open ? "等你看" : "进行中")
  }
}

extension ConversationMetadata {
  /// A search hit: the title, or the folder of its project.
  func matches(_ query: String) -> Bool {
    let query = query.trimmingCharacters(in: .whitespaces)
    guard !query.isEmpty else { return true }
    return title.localizedCaseInsensitiveContains(query) || (project?.cwd.split(separator: "/").last.map { $0.localizedCaseInsensitiveContains(query) } ?? false)
  }
}

struct GroupLabel: View {
  let title: String
  var body: some View {
    Text(title)
      .font(Typeface.label(Metrics.label))
      .tracking(1)
      .foregroundStyle(Palette.ink3)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Metrics.sidebarInset)
      .padding(.top, Metrics.sidebarSectionGap)
      .padding(.bottom, 4)
  }
}

private struct SearchField: View {
  @Environment(Session.self) private var session
  @FocusState private var focused: Bool

  var body: some View {
    @Bindable var session = session
    HStack(spacing: 9) {
      Image(systemName: "magnifyingglass")
        .font(.system(size: Metrics.ui))
        .foregroundStyle(Palette.wisteria)
        .frame(width: 18)
      TextField("搜索对话", text: $session.query)
        .textFieldStyle(.plain)
        .font(.system(size: Metrics.ui))
        .foregroundStyle(Palette.ink)
        .focused($focused)
        .onExitCommand(perform: close)
        .onSubmit {
          // Return opens the best match, as a launcher does.
          if let first = session.conversations.filter({ $0.matches(session.query) }).max(by: { $0.updatedAt < $1.updatedAt }) {
            session.selection = first.conversationId
            close()
          }
        }
      Button(action: close) {
        Image(systemName: "xmark.circle.fill").font(Typeface.ui(11)).foregroundStyle(Palette.ink4)
      }
      .buttonStyle(.plain)
      .help("结束搜索（Esc）")
    }
    .padding(.horizontal, Metrics.sidebarInset)
    .frame(height: Metrics.sidebarRow)
    .background(Palette.select, in: .rect(cornerRadius: 7))
    .onAppear { focused = true }
  }

  private func close() {
    session.query = ""
    session.searching = false
  }
}

/// Search at rest: it looks like the field it becomes.
private struct SearchRest: View {
  @Environment(Session.self) private var session
  @State private var nudges = 0

  var body: some View {
    Button { session.searching = true } label: {
      HStack(spacing: 9) {
        Image(systemName: "magnifyingglass").font(.system(size: Metrics.ui, weight: .medium)).foregroundStyle(Palette.wisteria)
          .symbolEffect(.bounce.up.byLayer, value: nudges)
          .frame(width: 18)
        Text("搜索").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3)
        Spacer(minLength: 0)
        Keycap(text: "⌘K")
      }
      .padding(.horizontal, Metrics.sidebarInset)
      .frame(height: Metrics.sidebarRow)
      .modifier(Haze(onHoverChange: { if $0 { nudges += 1 } }))
      .background(Palette.well, in: .rect(cornerRadius: 7))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }
}

private struct IconButton: View {
  let symbol: String
  let help: String
  let action: () -> Void
  @State private var hovered = false
  @State private var nudges = 0

  var body: some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: Metrics.ui, weight: .medium))
        .symbolRenderingMode(.hierarchical)
        .foregroundStyle(hovered ? Palette.wisteriaHover : Palette.wisteria)
        .symbolEffect(.bounce.up.byLayer, value: nudges)
        .frame(width: Metrics.sidebarRow, height: Metrics.sidebarRow)
        .modifier(Haze(onHoverChange: { hovered = $0; if $0 { nudges += 1 } }))
        .contentShape(.rect)
    }
    .buttonStyle(Squish(small: true))
    .help(help)
    .accessibilityLabel(help)
  }
}

struct SidebarAction: View {
  let title: String
  let symbol: String
  let shortcut: String?
  /// The page this row opens is the one showing: it carries the slip a selected conversation does.
  var selected = false
  /// A word at the end of the row; the shortcut takes its place under the pointer.
  var note: String?
  var wakeBeacon = false
  let action: () -> Void
  @State private var hovered = false
  @State private var nudges = 0

  var body: some View {
    Button(action: action) {
      HStack(spacing: 9) {
        Image(systemName: symbol)
          .font(.system(size: Metrics.ui, weight: .medium)).symbolRenderingMode(.hierarchical)
          .foregroundStyle(wakeBeacon ? Color(light: (0.66, 0.11, 74), dark: (0.90, 0.09, 78)) : Palette.wisteria)
          .symbolEffect(.bounce.up.byLayer, value: nudges).frame(width: 18)
        Text(title).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
        Spacer(minLength: 0)
        if let shortcut, hovered {
          Keycap(text: shortcut)
        } else if wakeBeacon {
          SidebarWakeBeacon().transition(.mist(blur: 4, scale: 0.6))
        } else if let note {
          Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).transition(.mist(blur: 3))
        }
      }
      .padding(.horizontal, Metrics.sidebarInset).frame(height: Metrics.sidebarRow)
      .modifier(Haze(active: !selected, instant: true, onHoverChange: { hovered = $0; if $0 { nudges += 1 } })).slipMark(selected ? title : nil).contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
    .animation(Motion.spring(0.32) ?? Motion.leave, value: wakeBeacon)
  }
}

/// A shortcut drawn as the key it is.
struct Keycap: View {
  let text: String
  var body: some View {
    Text(text)
      .font(Typeface.ui(10, weight: .medium, design: .rounded))
      .foregroundStyle(Palette.ink3)
      .padding(.horizontal, 5)
      .frame(height: 16)
      .background(Palette.surface, in: .rect(cornerRadius: 4))
      .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Palette.line2, lineWidth: 0.5))
      .shadow(color: Palette.shadow.opacity(0.06), radius: 0, y: 1)
  }
}

/// A project's mark: its initial in the serif, on a tile of the project's own colour.
private struct ConversationRow: View {
  let conversation: ConversationMetadata
  /// The project it belongs to, where the row is shown away from it.
  var note: String?
  @Environment(Session.self) private var session
  @FocusState private var rowFocused: Bool
  @FocusState private var menuFocused: Bool
  @State private var hovered = false
  @State private var draft = ""
  @FocusState private var editing: Bool

  private var id: ConversationId { conversation.conversationId }
  private var selected: Bool { session.selection == id && session.place == .conversation }
  private var working: Bool { session.isConversationWorking(id) }
  private var finished: Bool { session.finished.contains(id) }

  var body: some View {
    let timeText = RelativeTime.short(conversation.updatedAt)
    HStack(spacing: 8) {
      if session.renaming == id {
        TextField("", text: $draft)
          .textFieldStyle(.plain)
          .font(.system(size: Metrics.ui))
          .foregroundStyle(Palette.ink)
          .focused($editing)
          .onSubmit { session.rename(id, draft) }
          .onExitCommand { session.renaming = nil }
          .onChange(of: editing) { if !editing && session.renaming == id { session.rename(id, draft) } }
          .onAppear { draft = conversation.title; editing = true }
      } else {
        Text(conversation.title)
          .font(.system(size: Metrics.ui, weight: selected ? .medium : .regular))
          .foregroundStyle(selected ? Palette.ink : conversation.archived ? Palette.ink3 : Palette.ink2)
          .lineLimit(1)
        Spacer(minLength: 4)
        trailing(timeText: timeText)
      }
    }
    .padding(.leading, Metrics.sidebarInset)
    .padding(.trailing, 6)
    .frame(height: Metrics.sidebarRow)
    .modifier(Haze(active: !selected, instant: true, onHoverChange: { hovered = $0 }))
    .slipMark(selected ? id : nil)
    .contentShape(.rect)
    .onTapGesture { session.selection = id }
    .focusable(session.renaming != id)
    .focused($rowFocused)
    .onKeyPress(.return) { session.selection = id; return .handled }
    .onKeyPress(.space) { session.selection = id; return .handled }
    .accessibilityAction { session.selection = id }
    .scrollSafeHelp(conversation.title + " · " + timeText + (conversation.archived ? " · 已归档" : ""))
    .contextMenu { ConversationMenu(conversation: conversation) }
    .accessibilityElement(children: .combine)
    .accessibilityLabel(conversation.title)
    .accessibilityValue(working ? "进行中" : finished ? "等你看" : "")
    .accessibilityAddTraits((session.renaming == id ? AccessibilityTraits() : .isButton).union(selected ? .isSelected : []))
    .accessibilityIdentifier("sidebar.conversation.\(id)")
  }

  @ViewBuilder private func trailing(timeText: String) -> some View {
    HStack(spacing: 6) {
      if working || finished { SidebarWorkIndicator(open: !working).scrollSafeHelp(working ? "正在进行" : "已经停下，等你看") }
      if hovered || rowFocused || menuFocused {
        Menu { ConversationMenu(conversation: conversation) } label: {
          Image(systemName: "ellipsis")
            .font(Typeface.ui(11, weight: .medium))
            .foregroundStyle(Palette.ink3)
            .frame(width: 20, height: 20)
            .contentShape(.rect)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .focused($menuFocused)
        .scrollSafeHelp("更多")
      } else if let note {
        Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).lineLimit(1)
      } else if session.pins.contains(id) {
        Image(systemName: "pin.fill")
          .font(Typeface.ui(9.5))
          .foregroundStyle(Palette.petal)
          .rotationEffect(.degrees(35))
          .accessibilityLabel("已置顶")
      } else if !working && !finished {
        Text(timeText)
          .font(Typeface.ui(10.5, design: .rounded))
          .foregroundStyle(Palette.ink4)
      }
    }
    // Reserve the same trailing space so hovering never shifts the title.
    .padding(.trailing, hovered ? 0 : 4)
    .frame(minWidth: 20, alignment: .trailing)
  }
}

/// What can be done to a conversation, the same from its right-click menu and its hover button.
private struct ConversationMenu: View {
  let conversation: ConversationMetadata
  @Environment(Session.self) private var session

  var body: some View {
    let id = conversation.conversationId
    let pinned = session.pins.contains(id)
    if !conversation.archived {
      Button(pinned ? "取消置顶" : "置顶", systemImage: pinned ? "pin.slash" : "pin") { session.setPinned(id, !pinned) }
    }
    Button("重命名", systemImage: "pencil") { session.renaming = id }
    if let cwd = conversation.project?.cwd {
      Button("在访达中显示项目", systemImage: "folder") { NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: cwd)]) }
    }
    Divider()
    Button(conversation.archived ? "取消归档" : "归档", systemImage: conversation.archived ? "tray.and.arrow.up" : "archivebox") {
      session.archive(id, !conversation.archived)
    }
  }
}

