import AppKit
import SwiftUI
import WivynKit

extension EnvironmentValues {
  /// Where the selection's fill lives, so it slides from row to row instead of jumping.
  @Entry var selectionSpace: Namespace.ID?
}

/// One row per conversation. From the top: search and a new conversation, what Wivyn is working on or has ready,
/// then each project's conversations and the loose ones under 最近, pinned ones first within their group. Search also finds archived history.
struct Sidebar: View {
  @Environment(Session.self) private var session
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Namespace private var selectionSpace

  private var hasNow: Bool { !session.workingConversations.isEmpty || !session.finishedConversations.isEmpty }
  private func motion(_ animation: Animation) -> Animation? { reduceMotion ? nil : animation }

  var body: some View {
    VStack(spacing: 0) {
      VStack(spacing: 6) {
        HStack(spacing: 4) {
          if session.searching { SearchField() } else { SearchRest() }
          IconButton(symbol: "square.and.pencil", help: "新对话（⌘N）") { session.newConversation() }
        }
        if hasNow { NowLine().transition(.opacity.combined(with: .offset(y: -6))) }
      }
      .padding(.horizontal, Metrics.sidebarInset)
      .padding(.top, 6)

      ScrollView {
        LazyVStack(spacing: 1, pinnedViews: []) {
          if session.searching && !session.query.isEmpty { results } else { groups }
        }
        .padding(.horizontal, Metrics.sidebarInset)
        .padding(.bottom, 8)
        .animation(motion(.spring(duration: 0.32, bounce: 0.15)), value: session.conversations.map(\.conversationId))
        .animation(motion(.spring(duration: 0.32, bounce: 0.15)), value: session.pins)
        .animation(motion(.snappy(duration: 0.22)), value: session.selection)
        .animation(motion(.snappy(duration: 0.22)), value: session.place)
      }
      .scrollIndicators(.never)

      VStack(spacing: 1) {
        SidebarAction(title: "记忆", symbol: "books.vertical", shortcut: nil, selected: session.place == .memory) { session.openMemory() }
        SidebarAction(title: "设置", symbol: "gearshape", shortcut: "⌘,") { session.openSettings() }
      }
      .padding(.horizontal, Metrics.sidebarInset)
      .padding(.bottom, 10)
    }
    // 藤雾: the mist gathers at the foot of the sidebar.
    .background(alignment: .bottom) {
      LinearGradient(colors: [Palette.petal.opacity(0), Palette.petal.opacity(0.16)], startPoint: .top, endPoint: .bottom)
        .frame(height: 260)
        .clipShape(.rect(bottomLeadingRadius: Metrics.radius, bottomTrailingRadius: Metrics.radius))
        .allowsHitTesting(false)
    }
    .environment(\.selectionSpace, selectionSpace)
    .animation(motion(.spring(duration: 0.34, bounce: 0.2)), value: hasNow)
    .alert("项目操作未完成", isPresented: Binding(get: { session.sidebarError != nil }, set: { if !$0 { session.sidebarError = nil } })) {
      Button("好", role: .cancel) { session.sidebarError = nil }
    } message: { Text(session.sidebarError ?? "") }
  }

  private var groups: some View {
    Group {
      ForEach(session.projects, id: \.cwd) { project in ProjectSection(project: project) }
      if session.projects.isEmpty {
        GroupLabel(title: "项目")
        Button("添加文件夹，把相关对话放在一起") { pickProject(session) }
          .buttonStyle(.plain)
          .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, Metrics.sidebarInset)
          .frame(height: Metrics.sidebarRow)
      }
      GroupLabel(title: "最近")
      ForEach(session.looseConversations, id: \.conversationId) { ConversationRow(conversation: $0) }
      if session.looseConversations.isEmpty {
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

@MainActor private func pickProject(_ session: Session) {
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
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var hovered = false

  var body: some View {
    let working = session.workingConversations
    let pool = working.isEmpty ? session.finishedConversations : working
    if let shown = pool.first(where: { $0.conversationId != session.selection }) ?? pool.first {
      let note = working.isEmpty ? (pool.count > 1 ? "\(pool.count) 件等你看" : "等你看") : pool.count > 1 ? "共 \(pool.count) 件" : nil
      Button {
        session.selection = shown.conversationId
      } label: {
        HStack(spacing: 8) {
          Bud(open: working.isEmpty)
          Text(shown.title).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink2).lineLimit(1)
            .id(shown.conversationId)
            .transition(.push(from: .bottom))
          Spacer(minLength: 4)
          if let note { Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).fixedSize() }
        }
        .padding(.horizontal, Metrics.sidebarInset)
        .frame(height: Metrics.sidebarRow)
        .background(hovered ? Palette.hover : Palette.well)
        .clipShape(.rect(cornerRadius: 7))
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .onHover { hovered = $0 }
      .animation(reduceMotion ? nil : .spring(duration: 0.3, bounce: 0.15), value: shown.conversationId)
      .help(working.isEmpty ? "已经停下，等你看" : "正在进行")
      .accessibilityLabel((working.isEmpty ? "等你看：" : "正在进行：") + shown.title + (pool.count > 1 ? "，共 \(pool.count) 件" : ""))
    }
  }
}

/// A run in a row. Working, a bud that opens and closes, `· o O o` (docs/BRAND.md); every bud counts from the same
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
    } animation: { _ in .spring(duration: 0.3, bounce: 0.45) }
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

/// A project is a heading, not a folder: its name, then its conversations at the same inset as every other row.
private struct ProjectSection: View {
  let project: SidebarProject
  @Environment(Session.self) private var session
  @State private var hovered = false
  @State private var showAll = false
  private enum Control { case disclosure, menu, create }
  @FocusState private var focus: Control?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var expanded: Bool { session.expandedProjects.contains(project.cwd) }
  private var name: String { URL(filePath: project.cwd).lastPathComponent }

  var body: some View {
    let conversations = session.conversations(in: project)
    VStack(spacing: 1) {
      HStack(spacing: Metrics.gutter) {
        Button {
          if expanded { session.expandedProjects.remove(project.cwd); showAll = false }
          else { session.expandedProjects.insert(project.cwd) }
        } label: {
          HStack(spacing: 7) {
            Seal(name: name)
            Text(name).font(Typeface.name(Metrics.body)).foregroundStyle(Palette.ink)
              .lineLimit(1)
            // A closed project always says so; an open one only offers to close when pointed at.
            Image(systemName: "chevron.right")
              .font(.system(size: Metrics.sidebarChevron, weight: .semibold))
              .foregroundStyle(Palette.ink4)
              .rotationEffect(.degrees(expanded ? 90 : 0))
              .opacity(!expanded || hovered || focus != nil ? 1 : 0)
            if !expanded, !conversations.isEmpty {
              Text("\(conversations.count)").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
            }
            Spacer(minLength: 0)
          }
          .frame(maxHeight: .infinity)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .focused($focus, equals: .disclosure)
        .accessibilityLabel(name)
        .accessibilityValue(expanded ? "已展开" : "已收起")
        .help(project.cwd)

        HStack(spacing: 2) {
          Menu { menu } label: {
            Image(systemName: "ellipsis").frame(width: Metrics.sidebarAccessory, height: Metrics.sidebarAccessory)
          }
          .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
          .focused($focus, equals: .menu)
          .accessibilityLabel("\(name) 的更多操作")
          Button {
            session.expandedProjects.insert(project.cwd)
            session.newConversation(cwd: project.cwd)
          } label: {
            Image(systemName: "plus").frame(width: Metrics.sidebarAccessory, height: Metrics.sidebarAccessory)
          }
          .buttonStyle(.plain)
          .focused($focus, equals: .create)
          .help("在 \(name) 中新建对话")
          .accessibilityLabel("在 \(name) 中新建对话")
        }
        .font(.system(size: Metrics.meta, weight: .medium)).foregroundStyle(Palette.ink3)
        .opacity(hovered || focus != nil ? 1 : 0)
      }
      .padding(.leading, Metrics.sidebarInset)
      .padding(.trailing, 6)
      .frame(height: Metrics.sidebarRow)
      .padding(.top, Metrics.sidebarSectionGap - 8)
      .contentShape(.rect)
      .onHover { hovered = $0 }
      .contextMenu { menu }

      if expanded {
        ForEach(showAll ? conversations : Array(conversations.prefix(5)), id: \.conversationId) { conversation in
          ConversationRow(conversation: conversation)
        }
        if conversations.isEmpty {
          Text("还没有对话")
            .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, Metrics.sidebarInset)
            .frame(height: Metrics.sidebarRow)
        }
        if conversations.count > 5 {
          Button(showAll ? "收起" : "还有 \(conversations.count - 5) 段") { showAll.toggle() }
            .buttonStyle(.plain)
            .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, Metrics.sidebarInset)
            .frame(height: Metrics.sidebarRow)
        }
      }
    }
    .animation(reduceMotion ? nil : .spring(duration: 0.3, bounce: 0.2), value: expanded)
    .animation(reduceMotion ? nil : .spring(duration: 0.3, bounce: 0.2), value: showAll)
  }

  private var menu: some View {
    Group {
      Button(project.pinned ? "取消置顶" : "置顶", systemImage: project.pinned ? "pin.slash" : "pin") {
        session.updateProject(.pin(.init(cwd: project.cwd, pinned: !project.pinned)))
      }
      Button("在访达中显示", systemImage: "folder") {
        NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: project.cwd)])
      }
      Button("项目记忆", systemImage: "books.vertical") { session.openMemory(project: project.cwd) }
      Divider()
      Button("添加项目…", systemImage: "plus") { pickProject(session) }
      Button("移除项目", systemImage: "xmark") { session.updateProject(.remove(.init(cwd: project.cwd))) }
        .help("只移除侧边栏入口，保留文件夹和对话")
    }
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
        Image(systemName: "xmark.circle.fill").font(.system(size: 11)).foregroundStyle(Palette.ink4)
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
  @State private var hovered = false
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
      .background(hovered ? Palette.hover : Palette.well, in: .rect(cornerRadius: 7))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0; if $0 { nudges += 1 } }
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
        .background(hovered ? Palette.hover : .clear, in: .rect(cornerRadius: 7))
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0; if $0 { nudges += 1 } }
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
  let action: () -> Void
  @Environment(\.selectionSpace) private var selectionSpace
  @State private var hovered = false
  @State private var nudges = 0

  var body: some View {
    Button(action: action) {
      HStack(spacing: 9) {
        Image(systemName: symbol)
          .font(.system(size: Metrics.ui, weight: .medium))
          .symbolRenderingMode(.hierarchical)
          .foregroundStyle(Palette.wisteria)
          .symbolEffect(.bounce.up.byLayer, value: nudges)
          .frame(width: 18)
        Text(title).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
        Spacer(minLength: 0)
        if let shortcut, hovered { Keycap(text: shortcut) }
      }
      .padding(.horizontal, Metrics.sidebarInset)
      .frame(height: Metrics.sidebarRow)
      .background {
        if selected, let selectionSpace { SelectionSlip().matchedGeometryEffect(id: "selection", in: selectionSpace) }
        else if hovered { RoundedRectangle(cornerRadius: 7).fill(Palette.hover) }
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0; if $0 { nudges += 1 } }
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

/// What is open is a slip of paper lifted off the mist, not a tinted bar.
struct SelectionSlip: View {
  var body: some View {
    RoundedRectangle(cornerRadius: 7).fill(Palette.surface)
      .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.line2, lineWidth: 0.5))
      .shadow(color: Palette.shadow.opacity(0.10), radius: 3, y: 1)
  }
}

/// A shortcut drawn as the key it is.
struct Keycap: View {
  let text: String
  var body: some View {
    Text(text)
      .font(.system(size: 10, weight: .medium, design: .rounded))
      .foregroundStyle(Palette.ink3)
      .padding(.horizontal, 5)
      .frame(height: 16)
      .background(Palette.surface, in: .rect(cornerRadius: 4))
      .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Palette.line2, lineWidth: 0.5))
      .shadow(color: Palette.shadow.opacity(0.06), radius: 0, y: 1)
  }
}

/// A project's mark: its initial in the serif, on a tile of the project's own colour.
private struct Seal: View {
  let name: String
  var body: some View {
    Text(name.prefix(1).uppercased())
      .font(Typeface.name(10.5, weight: .bold))
      .foregroundStyle(Palette.paper)
      .frame(width: 17, height: 17)
      .background(Palette.seal(name), in: .rect(cornerRadius: 5))
      .accessibilityHidden(true)
  }
}

/// A conversation title, its bud while Wivyn works on it, and a menu on hover or keyboard focus.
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
  private var working: Bool { session.working.contains(id) }
  private var finished: Bool { session.finished.contains(id) }
  @Environment(\.selectionSpace) private var selectionSpace

  var body: some View {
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
        trailing
      }
    }
    .padding(.leading, Metrics.sidebarInset)
    .padding(.trailing, 6)
    .frame(height: Metrics.sidebarRow)
    .background {
      if selected, let selectionSpace {
        SelectionSlip().matchedGeometryEffect(id: "selection", in: selectionSpace)
      } else if hovered {
        RoundedRectangle(cornerRadius: 7).fill(Palette.hover)
      }
    }
    .contentShape(.rect)
    .onHover { hovered = $0 }
    .onTapGesture { session.selection = id }
    .focusable(session.renaming != id)
    .focused($rowFocused)
    .onKeyPress(.return) { session.selection = id; return .handled }
    .onKeyPress(.space) { session.selection = id; return .handled }
    .accessibilityAction { session.selection = id }
    .help(conversation.title + " · " + RelativeTime.short(conversation.updatedAt) + (conversation.archived ? " · 已归档" : ""))
    .contextMenu { ConversationMenu(conversation: conversation) }
    .accessibilityElement(children: .combine)
    .accessibilityValue(working ? "进行中" : finished ? "等你看" : "")
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  @ViewBuilder private var trailing: some View {
    HStack(spacing: 6) {
      if working || finished { Bud(open: !working).help(working ? "正在进行" : "已经停下，等你看") }
      if hovered || rowFocused || menuFocused {
        Menu { ConversationMenu(conversation: conversation) } label: {
          Image(systemName: "ellipsis")
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(Palette.ink3)
            .frame(width: 20, height: 20)
            .contentShape(.rect)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .focused($menuFocused)
        .help("更多")
      } else if let note {
        Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).lineLimit(1)
      } else if session.pins.contains(id) {
        Image(systemName: "pin.fill")
          .font(.system(size: 9.5))
          .foregroundStyle(Palette.petal)
          .rotationEffect(.degrees(35))
          .accessibilityLabel("已置顶")
      } else if !working && !finished {
        Text(RelativeTime.short(conversation.updatedAt))
          .font(.system(size: 10.5, design: .rounded))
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

enum RelativeTime {
  static func short(_ iso: String) -> String {
    guard let date = try? Date(iso, strategy: .iso8601) else { return "" }
    let calendar = Calendar.current
    if calendar.isDateInToday(date) { return date.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute()) }
    if calendar.isDateInYesterday(date) { return "昨天" }
    return date.formatted(.dateTime.month(.defaultDigits).day())
  }
}
