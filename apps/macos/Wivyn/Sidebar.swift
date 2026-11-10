import AppKit
import SwiftUI
import WivynKit

/// Projects are durable entrances; Recents includes every live conversation. Search also finds archived history.
struct Sidebar: View {
  @Environment(Session.self) private var session
  @Environment(\.openSettings) private var openSettings

  var body: some View {
    VStack(spacing: 0) {
      VStack(spacing: 1) {
        SidebarAction(title: "新对话", symbol: "square.and.pencil", shortcut: "⌘N") { session.newConversation() }
        if session.searching { SearchField() } else {
          SidebarAction(title: "搜索", symbol: "magnifyingglass", shortcut: "⌘K") { session.searching = true }
        }
        SidebarAction(title: "收件箱", symbol: "tray", shortcut: nil) {}
        SidebarAction(title: "记忆", symbol: "books.vertical", shortcut: nil) {}
      }
      .padding(.horizontal, Metrics.sidebarInset)
      .padding(.top, 6)

      ScrollView {
        LazyVStack(spacing: 1, pinnedViews: []) {
          if session.searching && !session.query.isEmpty { results } else { groups }
        }
        .padding(.horizontal, Metrics.sidebarInset)
        .padding(.bottom, 8)
      }
      .scrollIndicators(.never)

      SidebarAction(title: "设置", symbol: "gearshape", shortcut: "⌘,") { openSettings() }
        .padding(.horizontal, Metrics.sidebarInset)
        .padding(.bottom, 10)
    }
    .alert("项目操作未完成", isPresented: Binding(get: { session.sidebarError != nil }, set: { if !$0 { session.sidebarError = nil } })) {
      Button("好", role: .cancel) { session.sidebarError = nil }
    } message: { Text(session.sidebarError ?? "") }
  }

  private var groups: some View {
    Group {
      HStack {
        GroupLabel(title: "项目")
        Button("添加项目", systemImage: "plus", action: pickProject)
          .labelStyle(.iconOnly)
          .buttonStyle(.plain)
          .font(.system(size: Metrics.ui))
          .foregroundStyle(Palette.ink3)
          .frame(width: Metrics.sidebarRow, height: Metrics.sidebarRow)
          .help("添加项目文件夹")
          .padding(.top, Metrics.sidebarSectionGap)
      }
      ForEach(session.projects, id: \.cwd) { project in ProjectRow(project: project) }
      if session.projects.isEmpty {
        Text("添加文件夹，把相关对话放在一起")
          .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, Metrics.sidebarInset).padding(.vertical, Metrics.gutter)
      }
      GroupLabel(title: "最近")
      rows(session.recentConversations)
      if session.recentConversations.isEmpty {
        Text("从一段新对话开始")
          .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, Metrics.sidebarInset).padding(.vertical, Metrics.gutter)
      }
    }
  }

  private func pickProject() {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.prompt = "添加项目"
    if panel.runModal() == .OK, let url = panel.url { session.updateProject(.add(.init(cwd: url.path))) }
  }

  @ViewBuilder private var results: some View {
    let found = session.conversations.filter { $0.matches(session.query) }.sorted { $0.updatedAt > $1.updatedAt }
    GroupLabel(title: found.isEmpty ? "没有找到对话" : "\(found.count) 个结果")
    rows(found)
  }

  private func rows(_ conversations: [ConversationMetadata]) -> some View {
    ForEach(conversations, id: \.conversationId) { conversation in
      ConversationRow(conversation: conversation, showsPin: true)
    }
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

private struct ProjectRow: View {
  let project: SidebarProject
  @Environment(Session.self) private var session
  @State private var hovered = false
  @State private var showAll = false
  private enum Control { case disclosure, menu, create }
  @FocusState private var focus: Control?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var expanded: Bool { session.expandedProjects.contains(project.cwd) }
  private var name: String { URL(filePath: project.cwd).lastPathComponent }
  private var conversations: [ConversationMetadata] {
    session.conversations.filter { !$0.archived && $0.project?.cwd == project.cwd }.sorted { $0.updatedAt > $1.updatedAt }
  }

  var body: some View {
    VStack(spacing: 1) {
      HStack(spacing: Metrics.gutter) {
        Button {
          if expanded { session.expandedProjects.remove(project.cwd); showAll = false }
          else { session.expandedProjects.insert(project.cwd) }
        } label: {
          HStack(spacing: Metrics.gutter) {
            Image(systemName: expanded ? "chevron.down" : "chevron.right")
              .font(.system(size: Metrics.sidebarChevron, weight: .semibold))
              .foregroundStyle(Palette.ink3)
              .frame(width: Metrics.gutter)
            Image(systemName: expanded ? "folder.fill" : "folder")
              .font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3)
            Text(name).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
              .lineLimit(1)
            Spacer(minLength: 0)
          }
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .focused($focus, equals: .disclosure)
        .accessibilityLabel(name)
        .accessibilityValue(expanded ? "已展开" : "已收起")
        .help(project.cwd)

        HStack(spacing: Metrics.gutter) {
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
            Image(systemName: "square.and.pencil").frame(width: Metrics.sidebarAccessory, height: Metrics.sidebarAccessory)
          }
          .buttonStyle(.plain)
          .focused($focus, equals: .create)
          .help("在 \(name) 中新建对话")
          .accessibilityLabel("在 \(name) 中新建对话")
        }
        .font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3)
        .opacity(hovered || focus != nil ? 1 : 0)
      }
      .padding(.horizontal, Metrics.sidebarInset)
      .frame(height: Metrics.sidebarRow)
      .background(hovered ? Palette.hover : .clear, in: .rect(cornerRadius: Metrics.smallRadius))
      .onHover { hovered = $0 }
      .contextMenu { menu }

      if expanded {
        ForEach(showAll ? conversations : Array(conversations.prefix(5)), id: \.conversationId) { conversation in
          ConversationRow(conversation: conversation).padding(.leading, Metrics.sidebarIndent)
        }
        if conversations.isEmpty {
          Text("还没有对话")
            .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, Metrics.sidebarIndent + Metrics.sidebarInset)
            .frame(height: Metrics.sidebarRow)
        }
        if conversations.count > 5 {
          Button(showAll ? "收起显示" : "展开显示") { showAll.toggle() }
            .buttonStyle(.plain)
            .font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, Metrics.sidebarIndent + Metrics.sidebarInset)
            .frame(height: Metrics.sidebarRow)
        }
      }
    }
    .animation(reduceMotion ? nil : .smooth(duration: 0.18), value: expanded)
    .animation(reduceMotion ? nil : .smooth(duration: 0.18), value: showAll)
  }

  private var menu: some View {
    Group {
      Button(project.pinned ? "取消置顶" : "置顶", systemImage: project.pinned ? "pin.slash" : "pin") {
        session.updateProject(.pin(.init(cwd: project.cwd, pinned: !project.pinned)))
      }
      Button("在访达中显示", systemImage: "folder") {
        NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: project.cwd)])
      }
      Divider()
      Button("移除项目", systemImage: "xmark") { session.updateProject(.remove(.init(cwd: project.cwd))) }
        .help("只移除侧边栏入口，保留文件夹和对话")
    }
  }
}

private struct GroupLabel: View {
  let title: String
  var body: some View {
    Text(title)
      .font(.system(size: Metrics.meta, weight: .medium))
      .foregroundStyle(Palette.ink4)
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

private struct SidebarAction: View {
  let title: String
  let symbol: String
  let shortcut: String?
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 9) {
        Image(systemName: symbol)
          .font(.system(size: Metrics.ui))
          .foregroundStyle(Palette.ink3)
          .frame(width: 18)
        Text(title).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
        Spacer(minLength: 0)
        if let shortcut, hovered {
          Text(shortcut).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
        }
      }
      .padding(.horizontal, Metrics.sidebarInset)
      .frame(height: Metrics.sidebarRow)
      .background(hovered ? Palette.hover : .clear, in: .rect(cornerRadius: 7))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
  }
}

/// A conversation title, its working or pinned mark, and a menu on hover or keyboard focus.
private struct ConversationRow: View {
  let conversation: ConversationMetadata
  var showsPin = false
  @Environment(Session.self) private var session
  @FocusState private var rowFocused: Bool
  @FocusState private var menuFocused: Bool
  @State private var hovered = false
  @State private var draft = ""
  @FocusState private var editing: Bool

  private var id: ConversationId { conversation.conversationId }
  private var selected: Bool { session.selection == id }
  private var working: Bool { session.working.contains(id) }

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
    .background(selected ? Palette.select : hovered ? Palette.hover : .clear, in: .rect(cornerRadius: 7))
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
    .accessibilityValue(working ? "进行中" : "")
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  @ViewBuilder private var trailing: some View {
    HStack(spacing: 6) {
      if working { Spinner(size: 10).help("正在进行") }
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
      } else if showsPin && session.pins.contains(id) {
        Image(systemName: "pin.fill")
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.ink3)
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
