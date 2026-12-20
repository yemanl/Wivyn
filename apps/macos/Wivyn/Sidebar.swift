import AppKit
import SwiftUI
import WivynKit

/// Production sidebar: a singular, continuous Wivyn personal agent crown at the top (aggregating non-project
/// conversations), concurrent Project workspace threads beneath it, inline ⌘K search on demand, and the quiet
/// Owner Dock at the bottom.
struct Sidebar: View {
  @Environment(Session.self) private var session
  @State private var expandedShowAllProjects: Set<String> = []

  var body: some View {
    VStack(spacing: 0) {
      WivynHeroEntry()

      if session.searching {
        SearchField()
          .padding(.horizontal, Metrics.sidebarInset)
          .padding(.bottom, 8)
          .transition(.mist(blur: 4, y: -4))
      }

      NativeScrollView(showsIndicators: false, tag: "sidebar") {
        VStack(alignment: .leading, spacing: 0) {
          if session.searching && !session.query.isEmpty {
            results
          } else {
            projectsList
          }
        }
        // The slip is drawn once, behind the rows, and stretches from one to the next.
        .modifier(SlipTrack())
        .padding(.horizontal, Metrics.sidebarInset)
        .padding(.bottom, 18)
        .animation(Motion.reveal, value: session.conversations.map(\.conversationId))
        .animation(Motion.reveal, value: session.pins)
        .animation(Motion.reveal, value: session.expandedProjects)
        .animation(Motion.reveal, value: expandedShowAllProjects)
      }

      SidebarOwnerDock()
        .padding(.horizontal, Metrics.sidebarInset)
        .padding(.top, 6)
        .padding(.bottom, 10)
    }
    .focusEffectDisabled()
    .animation(Motion.reveal ?? Motion.leave, value: session.searching)
    .alert(
      "项目操作未完成",
      isPresented: Binding(get: { session.sidebarError != nil }, set: { if !$0 { session.sidebarError = nil } })
    ) {
      Button("好", role: .cancel) { session.sidebarError = nil }
    } message: { Text(session.sidebarError ?? "") }
  }

  private var projectsList: some View {
    VStack(alignment: .leading, spacing: 0) {
      ProjectsHeading()

      if session.projects.isEmpty {
        Button("添加文件夹，把相关对话放在一起") { pickProject(session) }
          .buttonStyle(.plain)
          .font(Typeface.ui(Metrics.meta))
          .foregroundStyle(Palette.ink3)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 6)
          .frame(height: Metrics.sidebarRow)
      } else {
        VStack(alignment: .leading, spacing: 10) {
          ForEach(session.projects, id: \.cwd) { project in
            SidebarProjectSection(
              project: project,
              showAll: expandedShowAllProjects.contains(project.cwd),
              onToggleExpand: {
                if session.expandedProjects.contains(project.cwd) {
                  session.expandedProjects.remove(project.cwd)
                  expandedShowAllProjects.remove(project.cwd)
                } else {
                  session.expandedProjects.insert(project.cwd)
                }
              },
              onToggleShowAll: {
                if expandedShowAllProjects.contains(project.cwd) {
                  expandedShowAllProjects.remove(project.cwd)
                } else {
                  expandedShowAllProjects.insert(project.cwd)
                }
              }
            )
          }
        }
      }
    }
  }

  @ViewBuilder private var results: some View {
    let found = session.conversations.filter { $0.matches(session.query) }.sorted { $0.updatedAt > $1.updatedAt }
    GroupLabel(title: found.isEmpty ? "没有找到对话" : "\(found.count) 个结果")
    VStack(alignment: .leading, spacing: 1) {
      ForEach(found, id: \.conversationId) { conversation in
        let note = conversation.project.map { URL(filePath: $0.cwd).lastPathComponent } ?? "Wivyn"
        ConversationRow(conversation: conversation, note: note)
      }
    }
  }
}

// MARK: - Projects Section

private struct ProjectsHeading: View {
  @Environment(Session.self) private var session
  @State private var hovered = false

  var body: some View {
    HStack(spacing: 6) {
      Text("项目")
        .font(Typeface.label(Metrics.label))
        .tracking(1.2)
        .foregroundStyle(Palette.ink3)

      Spacer(minLength: 0)

      if hovered {
        HStack(spacing: 2) {
          Button { session.searching = true } label: {
            Image(systemName: "magnifyingglass")
              .font(Typeface.icon(Metrics.meta, weight: .medium))
              .foregroundStyle(Palette.ink3)
              .frame(width: Metrics.sidebarAccessory, height: Metrics.sidebarAccessory)
              .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .help("搜索对话（⌘K）")
          .accessibilityLabel("搜索对话")

          Button { pickProject(session) } label: {
            Image(systemName: "folder.badge.plus")
              .font(Typeface.icon(Metrics.meta, weight: .medium))
              .foregroundStyle(Palette.ink3)
              .frame(width: Metrics.sidebarAccessory, height: Metrics.sidebarAccessory)
              .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .help("添加项目文件夹")
          .accessibilityLabel("添加项目文件夹")
        }
        .transition(.opacity)
      }
    }
    .padding(.horizontal, 6)
    .padding(.top, 2)
    .padding(.bottom, 8)
    .contentShape(.rect)
    .onHover { hovered = $0 }
    .animation(Motion.hoverIn, value: hovered)
  }
}

private struct SidebarProjectSection: View {
  let project: SidebarProject
  let showAll: Bool
  let onToggleExpand: () -> Void
  let onToggleShowAll: () -> Void
  @Environment(Session.self) private var session

  private var conversations: [ConversationMetadata] { session.conversations(in: project) }
  private var expanded: Bool { session.expandedProjects.contains(project.cwd) }
  private var hasWorking: Bool { conversations.contains { session.isConversationWorking($0.conversationId) } }
  private var hasFinished: Bool { conversations.contains { session.finished.contains($0.conversationId) } }

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      ProjectHeaderRow(
        project: project,
        count: conversations.count,
        expanded: expanded,
        hasWorking: hasWorking,
        hasFinished: hasFinished,
        onToggle: onToggleExpand
      )

      if expanded {
        VStack(alignment: .leading, spacing: 1) {
          if conversations.isEmpty {
            Text("还没有对话")
              .font(Typeface.ui(Metrics.meta))
              .foregroundStyle(Palette.ink4)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.leading, 8)
              .frame(height: Metrics.sidebarRow)
          } else {
            let visible = showAll ? conversations : Array(conversations.prefix(5))
            ForEach(visible, id: \.conversationId) { conversation in
              ConversationRow(conversation: conversation)
            }
            if conversations.count > 5 {
              Button(showAll ? "收起" : "还有 \(conversations.count - 5) 段", action: onToggleShowAll)
                .buttonStyle(.plain)
                .font(Typeface.ui(Metrics.meta))
                .foregroundStyle(Palette.ink4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.leading, 8)
                .frame(height: Metrics.sidebarRow)
            }
          }
        }
        .padding(.leading, 18)
        .overlay(alignment: .leading) {
          Rectangle()
            .fill(Palette.line)
            .frame(width: 0.5)
            .padding(.leading, 14.5)
            .padding(.vertical, 5)
            .allowsHitTesting(false)
        }
        .transition(.mist(blur: 4, y: -3))
      }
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

/// A run in a row. Working, a bud that opens and closes, `· o O o` (docs/design/README.md#motion); every bud counts
/// from the same moment, so they move together. Ended and not yet looked at, it stays open and still.
struct Bud: View {
  var open = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private static let frames = ["·", "o", "O", "o"]

  var body: some View {
    TimelineView(.periodic(from: Date(timeIntervalSinceReferenceDate: 0), by: 0.45)) { context in
      Text(open ? "O" : reduceMotion ? "o" : Self.frames[Int((context.date.timeIntervalSinceReferenceDate / 0.45).rounded()) % 4])
        .font(Typeface.ui(Metrics.ui, weight: .semibold))
        .foregroundStyle(open ? Palette.petal : Palette.wisteria)
    }
    .frame(width: 12)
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
    return title.localizedCaseInsensitiveContains(query)
      || (project?.cwd.split(separator: "/").last.map { $0.localizedCaseInsensitiveContains(query) } ?? false)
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
        .font(Typeface.icon(Metrics.ui))
        .foregroundStyle(Palette.wisteria)
        .frame(width: 18)
      TextField("搜索对话", text: $session.query)
        .textFieldStyle(.plain)
        .font(Typeface.ui(Metrics.ui))
        .foregroundStyle(Palette.ink)
        .focused($focused)
        .onExitCommand(perform: close)
        .onSubmit {
          if let first = session.conversations.filter({ $0.matches(session.query) }).max(by: { $0.updatedAt < $1.updatedAt }) {
            session.selection = first.conversationId
            close()
          }
        }
      Button(action: close) {
        Image(systemName: "xmark.circle.fill")
          .font(Typeface.ui(11))
          .foregroundStyle(Palette.ink4)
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

struct SidebarAction: View {
  let title: String
  let symbol: String
  let shortcut: String?
  var selected = false
  var note: String?
  var wakeBeacon = false
  let action: () -> Void
  @State private var hovered = false
  @State private var nudges = 0

  var body: some View {
    Button(action: action) {
      HStack(spacing: 9) {
        Image(systemName: symbol)
          .font(Typeface.icon(Metrics.ui, weight: .medium))
          .symbolRenderingMode(.hierarchical)
          .foregroundStyle(wakeBeacon ? CircadianOptics.pearlBeacon : Palette.wisteria)
          .symbolEffect(.bounce.up.byLayer, value: nudges)
          .frame(width: 18)
        Text(title)
          .font(Typeface.ui(Metrics.ui))
          .foregroundStyle(Palette.ink)
        Spacer(minLength: 0)
        if let shortcut, hovered {
          Keycap(text: shortcut)
        } else if wakeBeacon {
          SidebarWakeBeacon().transition(.mist(blur: 4, scale: 0.6))
        } else if let note {
          Text(note)
            .font(Typeface.ui(Metrics.meta))
            .foregroundStyle(Palette.ink4)
            .transition(.mist(blur: 3))
        }
      }
      .padding(.horizontal, Metrics.sidebarInset)
      .frame(height: Metrics.sidebarRow)
      .modifier(Haze(active: !selected, instant: true, onHoverChange: { hovered = $0; if $0 { nudges += 1 } }))
      .slipMark(selected ? title : nil)
      .contentShape(.rect)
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

private struct ConversationRow: View {
  let conversation: ConversationMetadata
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
    HStack(spacing: 6) {
      if session.renaming == id {
        TextField("", text: $draft)
          .textFieldStyle(.plain)
          .font(Typeface.ui(Metrics.ui))
          .foregroundStyle(Palette.ink)
          .focused($editing)
          .onSubmit { session.rename(id, draft) }
          .onExitCommand { session.renaming = nil }
          .onChange(of: editing) { if !editing && session.renaming == id { session.rename(id, draft) } }
          .onAppear { draft = conversation.title; editing = true }
      } else {
        Text(conversation.title)
          .font(Typeface.ui(Metrics.ui, weight: selected ? .medium : .regular))
          .foregroundStyle(selected ? Palette.ink : conversation.archived ? Palette.ink3 : Palette.ink2)
          .lineLimit(1)
        Spacer(minLength: 4)
        trailing(timeText: timeText)
      }
    }
    .padding(.leading, 8)
    .padding(.trailing, 4)
    .frame(height: Metrics.sidebarRow)
    .modifier(Haze(active: !selected, instant: true, onHoverChange: { hovered = $0 }))
    .slipMark(selected ? id : nil)
    .contentShape(.rect)
    .onTapGesture {
      session.place = .conversation
      session.selection = id
    }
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
    HStack(spacing: 5) {
      if working || finished {
        SidebarWorkIndicator(open: !working)
          .scrollSafeHelp(working ? "正在进行" : "已经停下，等你看")
      }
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
        Text(note)
          .font(Typeface.ui(Metrics.meta))
          .foregroundStyle(Palette.ink4)
          .lineLimit(1)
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
    .padding(.trailing, hovered ? 0 : 2)
    .frame(minWidth: 18, alignment: .trailing)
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
      Button(pinned ? "取消置顶" : "置顶", systemImage: pinned ? "pin.slash" : "pin") {
        session.setPinned(id, !pinned)
      }
    }
    Button("重命名", systemImage: "pencil") { session.renaming = id }
    if let cwd = conversation.project?.cwd {
      Button("在访达中显示项目", systemImage: "folder") {
        NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: cwd)])
      }
    }
    Divider()
    Button(conversation.archived ? "取消归档" : "归档", systemImage: conversation.archived ? "tray.and.arrow.up" : "archivebox") {
      session.archive(id, !conversation.archived)
    }
  }
}
