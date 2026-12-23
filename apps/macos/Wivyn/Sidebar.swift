import AppKit
import KubaiIcons
import SwiftUI
import WivynKit

/// Production sidebar: a singular, continuous Wivyn personal agent crown at the top (aggregating non-project
/// conversations), concurrent Project workspace threads + collapsible detached-project "其他对话" beneath it,
/// inline ⌘K search on demand, and the quiet bottom-anchored Owner Dock with overlay menu.
struct Sidebar: View {
  @Environment(Session.self) private var session

  var body: some View {
    ZStack(alignment: .bottom) {
      VStack(spacing: 0) {
        WivynHeroEntry()

        if session.searching {
          SearchField()
            .padding(.horizontal, Metrics.sidebarInset)
            .padding(.bottom, 8)
            .transition(.mist(blur: 4, y: -4))
        }

        NativeScrollView(showsIndicators: false, edgeFadeColor: Palette.canvas, tag: "sidebar") {
          SidebarScrollContent()
        }

        // Reserve constant height for the collapsed Owner Dock pill so expanding the unified dock card
        // grows smoothly upward over the list bottom without ever compressing the project list (SB-05).
        Color.clear
          .frame(height: 58)
          .allowsHitTesting(false)
      }

      ZStack(alignment: .bottom) {
        if session.ownerDockExpanded {
          Color.clear
            .contentShape(.rect)
            .onTapGesture {
              withAnimation(Motion.disclosure ?? Motion.leave) {
                session.ownerDockExpanded = false
              }
            }
            .background {
              if !session.windowSheet.isPresented {
                Button("") {
                  withAnimation(Motion.disclosure ?? Motion.leave) {
                    session.ownerDockExpanded = false
                  }
                }
                .keyboardShortcut(.cancelAction)
                .opacity(0)
                .frame(width: 0, height: 0)
                .accessibilityHidden(true)
              }
            }
        }

        SidebarOwnerDock()
          .padding(.horizontal, Metrics.sidebarInset)
          .padding(.bottom, 10)
      }
      .hoverModalScope(session.ownerDockExpanded)
      .zIndex(2)
    }
    .animation(Motion.reveal ?? Motion.leave, value: session.searching)
    .alert(
      "项目操作未完成",
      isPresented: Binding(get: { session.sidebarError != nil }, set: { if !$0 { session.sidebarError = nil } })
    ) {
      Button("好", role: .cancel) { session.sidebarError = nil }
    } message: { Text(session.sidebarError ?? "") }
  }
}

/// Isolated scroll content hosted inside `NativeScrollView` so project expand/collapse, "还有 N 段",
/// selection, and pin updates happen natively inside the hosting controller without recreating `AnyView`.
private struct SidebarScrollContent: View {
  @Environment(Session.self) private var session

  private var trimmedQuery: String {
    session.query.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var displayNames: [String: String] {
    session.projectDisplayNames
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if session.searching && !trimmedQuery.isEmpty {
        results
      } else {
        projectsList
      }
    }
    // The slip is drawn once, behind the rows, and stretches from one to the next.
    .modifier(SlipTrack())
    .padding(.horizontal, Metrics.sidebarInset)
    .padding(.bottom, 18)
  }

  private var projectsList: some View {
    let names = displayNames
    let detached = session.detachedProjectConversations
    let folderCounts = Dictionary(grouping: session.projects) { URL(filePath: $0.cwd).lastPathComponent }
      .mapValues(\.count)

    return VStack(alignment: .leading, spacing: 0) {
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
            let folder = URL(filePath: project.cwd).lastPathComponent
            let display = names[project.cwd] ?? folder
            let axKey = (folderCounts[folder] ?? 1) > 1 ? display : folder
            SidebarProjectSection(
              project: project,
              displayName: display,
              accessibilityKey: axKey,
              showAll: session.expandedShowAllProjects.contains(project.cwd),
              onToggleExpand: {
                if session.expandedProjects.contains(project.cwd) {
                  session.expandedProjects.remove(project.cwd)
                } else {
                  session.expandedProjects.insert(project.cwd)
                }
              },
              onCollapseComplete: {
                session.expandedShowAllProjects.remove(project.cwd)
              },
              onToggleShowAll: {
                if session.expandedShowAllProjects.contains(project.cwd) {
                  session.expandedShowAllProjects.remove(project.cwd)
                } else {
                  session.expandedShowAllProjects.insert(project.cwd)
                }
              }
            )
          }
        }
      }

      if !detached.isEmpty {
        OtherConversationsSection(conversations: detached)
          .padding(.top, 14)
      }
    }
  }

  @ViewBuilder private var results: some View {
    let found = SidebarGrouping.searchResults(from: session.conversations, query: trimmedQuery)
    let names = displayNames
    let clampedHighlight = found.isEmpty ? -1 : min(max(0, session.searchHighlightIndex), found.count - 1)
    GroupLabel(title: found.isEmpty ? "没有找到对话" : "\(found.count) 个结果", topPadding: 6)
    VStack(alignment: .leading, spacing: 1) {
      ForEach(Array(found.enumerated()), id: \.element.conversationId) { index, conversation in
        let note = conversation.project.map { names[$0.cwd] ?? URL(filePath: $0.cwd).lastPathComponent } ?? "个人"
        ConversationRow(
          conversation: conversation,
          note: note,
          keyboardHighlighted: index == clampedHighlight
        )
      }
    }
  }
}

// MARK: - Projects Section

private struct ProjectsHeading: View {
  @Environment(Session.self) private var session
  @Environment(\.sidebarInteractive) private var sidebarInteractive
  @State private var hovered = false
  private enum Control { case search, add }
  @FocusState private var focus: Control?

  private var actionsVisible: Bool { hovered || focus != nil }

  var body: some View {
    HStack(spacing: 6) {
      Text("项目")
        .font(Typeface.label(Metrics.label))
        .tracking(1.2)
        .foregroundStyle(Palette.ink3)

      Spacer(minLength: 0)

      HStack(spacing: 2) {
        Button { session.openSearch() } label: {
          WivynIcon(.search, size: 12.5, color: Palette.ink3, background: Palette.canvas)
            .frame(width: Metrics.sidebarAccessory, height: Metrics.sidebarAccessory)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .focusable(sidebarInteractive)
        .focused($focus, equals: .search)
        .focusEffectDisabled()
        .sidebarFocusRing(focus == .search, radius: 5)
        .scrollSafeHelp("搜索对话（⌘K）")
        .accessibilityLabel("搜索对话")
        .accessibilityIdentifier("sidebar.searchButton")

        Button { pickProject(session) } label: {
          WivynIcon(.folderPlus, size: 13, color: Palette.ink3, background: Palette.canvas)
            .frame(width: Metrics.sidebarAccessory, height: Metrics.sidebarAccessory)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .focusable(sidebarInteractive)
        .focused($focus, equals: .add)
        .focusEffectDisabled()
        .sidebarFocusRing(focus == .add, radius: 5)
        .scrollSafeHelp("添加项目文件夹")
        .accessibilityLabel("添加项目文件夹")
        .accessibilityIdentifier("sidebar.addProject")
      }
      .opacity(actionsVisible ? 1 : 0.01)
    }
    .frame(height: Metrics.sidebarAccessory)
    .padding(.horizontal, 6)
    .padding(.top, 2)
    .padding(.bottom, 6)
    .contentShape(.rect)
    .scrollSafeHover(active: sidebarInteractive) { hovered = $0 }
    .animation(Motion.hoverIn, value: actionsVisible)
  }
}

private struct SidebarProjectSection: View {
  let project: SidebarProject
  let displayName: String
  let accessibilityKey: String
  let showAll: Bool
  let onToggleExpand: () -> Void
  let onCollapseComplete: () -> Void
  let onToggleShowAll: () -> Void
  @Environment(Session.self) private var session
  @Environment(\.sidebarInteractive) private var sidebarInteractive
  @FocusState private var toggleMoreFocused: Bool

  private var conversations: [ConversationMetadata] { session.conversations(in: project) }
  private var expanded: Bool { session.expandedProjects.contains(project.cwd) }
  private var hasSelected: Bool {
    session.place == .conversation && conversations.contains { $0.conversationId == session.selection }
  }
  private var hasHiddenSelected: Bool {
    expanded && !showAll && conversations.dropFirst(5).contains { $0.conversationId == session.selection }
  }
  private var hasWorking: Bool { conversations.contains { session.isConversationWorking($0.conversationId) } }
  private var hasFinished: Bool { conversations.contains { session.finished.contains($0.conversationId) } }

  private var estimatedBodyHeight: CGFloat {
    if conversations.isEmpty { return Metrics.sidebarRow }
    let shownCount = showAll ? conversations.count : min(5, conversations.count)
    let hasMoreRow = conversations.count > 5 ? 1 : 0
    return CGFloat(shownCount + hasMoreRow) * (Metrics.sidebarRow + 1)
  }

  var body: some View {
    let leadingRows = Array(conversations.prefix(5))
    let extraRows = conversations.count > 5 ? Array(conversations.dropFirst(5)) : []

    VStack(alignment: .leading, spacing: 2) {
      ProjectHeaderRow(
        project: project,
        displayName: displayName,
        accessibilityKey: accessibilityKey,
        count: conversations.count,
        expanded: expanded,
        hasSelected: hasSelected,
        hasWorking: hasWorking,
        hasFinished: hasFinished,
        onToggle: onToggleExpand
      )

      SidebarDisclosure(
        isExpanded: expanded,
        estimatedHeight: estimatedBodyHeight,
        onCollapseComplete: onCollapseComplete
      ) {
        VStack(alignment: .leading, spacing: 1) {
          if conversations.isEmpty {
            Text("还没有对话")
              .font(Typeface.ui(Metrics.meta))
              .foregroundStyle(Palette.ink4)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.leading, 8)
              .frame(height: Metrics.sidebarRow)
          } else {
            ForEach(leadingRows, id: \.conversationId) { conversation in
              ConversationRow(conversation: conversation, allowSlip: expanded)
            }
            if !extraRows.isEmpty {
              SidebarDisclosure(
                isExpanded: showAll,
                estimatedHeight: CGFloat(extraRows.count) * (Metrics.sidebarRow + 1)
              ) {
                VStack(alignment: .leading, spacing: 1) {
                  ForEach(extraRows, id: \.conversationId) { conversation in
                    ConversationRow(conversation: conversation, allowSlip: expanded && showAll)
                  }
                }
              }

              Button(action: onToggleShowAll) {
                Text(showAll ? "收起" : "还有 \(extraRows.count) 段")
                  .font(Typeface.ui(Metrics.meta, weight: hasHiddenSelected ? .medium : .regular))
                  .foregroundStyle(hasHiddenSelected ? Palette.wisteriaInk : Palette.ink4)
                  .contentTransition(.identity)
                  .frame(maxWidth: .infinity, alignment: .leading)
                  .padding(.leading, 8)
                  .frame(height: Metrics.sidebarRow)
                  .contentShape(.rect)
              }
              .buttonStyle(.plain)
              .focusable(sidebarInteractive && expanded)
              .focused($toggleMoreFocused)
              .focusEffectDisabled()
              .sidebarFocusRing(toggleMoreFocused, radius: 6)
              .animation(nil, value: showAll)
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
      }
    }
  }
}

/// Collapsible section holding unarchived conversations whose project folder was removed from the sidebar,
/// preserving the "保留文件夹和对话" guarantee without mixing them into Wivyn's personal crown.
private struct OtherConversationsSection: View {
  let conversations: [ConversationMetadata]
  @Environment(Session.self) private var session
  @Environment(\.sidebarInteractive) private var sidebarInteractive
  @State private var hovered = false
  @FocusState private var headerFocused: Bool
  @FocusState private var toggleMoreFocused: Bool

  private var expanded: Bool { session.expandedOtherConversations }
  private var showAll: Bool { session.expandedShowAllOther }
  private var hasSelected: Bool {
    session.place == .conversation && conversations.contains { $0.conversationId == session.selection }
  }
  private var collapsedSelected: Bool { !expanded && hasSelected }
  private var hasHiddenSelected: Bool {
    expanded && !showAll && conversations.dropFirst(5).contains { $0.conversationId == session.selection }
  }
  private var hasWorking: Bool { conversations.contains { session.isConversationWorking($0.conversationId) } }
  private var hasFinished: Bool { conversations.contains { session.finished.contains($0.conversationId) } }

  private var estimatedBodyHeight: CGFloat {
    let shownCount = showAll ? conversations.count : min(5, conversations.count)
    let hasMoreRow = conversations.count > 5 ? 1 : 0
    return CGFloat(shownCount + hasMoreRow) * (Metrics.sidebarRow + 1)
  }

  var body: some View {
    let leadingRows = Array(conversations.prefix(5))
    let extraRows = conversations.count > 5 ? Array(conversations.dropFirst(5)) : []

    VStack(alignment: .leading, spacing: 2) {
      Button {
        session.expandedOtherConversations.toggle()
      } label: {
        HStack(spacing: 6) {
          WivynIcon(
            .folder,
            size: 13,
            color: collapsedSelected ? Palette.wisteriaInk : Palette.ink3,
            background: Palette.canvas,
            active: hovered
          )
          .frame(width: 18, height: 18)

          Text("其他对话")
            .font(Typeface.ui(Metrics.ui, weight: collapsedSelected ? .medium : .regular))
            .foregroundStyle(collapsedSelected ? Palette.wisteriaInk : Palette.ink2)
            .lineLimit(1)

          WivynIcon(
            .chevronRight,
            size: 11,
            color: (hovered || headerFocused) ? Palette.ink2 : Palette.ink4.opacity(expanded ? 0.62 : 0.9),
            background: Palette.canvas,
            active: hovered
          )
          .rotationEffect(.degrees(expanded ? 90 : 0))
          .animation(Motion.disclosure ?? Motion.leave, value: expanded)

          Spacer(minLength: 0)

          if !expanded && (hasWorking || hasFinished) {
            SidebarWorkIndicator(open: !hasWorking, baselineOffset: 0)
              .padding(.trailing, 4)
          }

          if !expanded {
            Text("\(conversations.count)")
              .font(Typeface.italic(Metrics.ui))
              .foregroundStyle(collapsedSelected ? Palette.wisteriaInk : Palette.ink4)
              .baselineOffset(0.5)
              .padding(.trailing, 4)
          }
        }
        .padding(.leading, 6)
        .padding(.trailing, 4)
        .frame(height: Metrics.sidebarRow)
        .modifier(Haze(radius: 7, active: !collapsedSelected && sidebarInteractive, instant: true, onHoverChange: { hovered = $0 }))
        .slipMark(collapsedSelected ? "otherConversations" : nil)
        .sidebarFocusRing(headerFocused, radius: 7)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .focusable(sidebarInteractive)
      .focused($headerFocused)
      .focusEffectDisabled()
      .accessibilityIdentifier("sidebar.otherConversations")
      .accessibilityLabel("其他对话")
      .accessibilityValue((expanded ? "已展开" : "已收起") + "，共 \(conversations.count) 段")

      SidebarDisclosure(
        isExpanded: expanded,
        estimatedHeight: estimatedBodyHeight,
        onCollapseComplete: { session.expandedShowAllOther = false }
      ) {
        VStack(alignment: .leading, spacing: 1) {
          ForEach(leadingRows, id: \.conversationId) { conversation in
            let folder = conversation.project.map { URL(filePath: $0.cwd).lastPathComponent }
            ConversationRow(conversation: conversation, note: folder, allowSlip: expanded)
          }
          if !extraRows.isEmpty {
            SidebarDisclosure(
              isExpanded: showAll,
              estimatedHeight: CGFloat(extraRows.count) * (Metrics.sidebarRow + 1)
            ) {
              VStack(alignment: .leading, spacing: 1) {
                ForEach(extraRows, id: \.conversationId) { conversation in
                  let folder = conversation.project.map { URL(filePath: $0.cwd).lastPathComponent }
                  ConversationRow(conversation: conversation, note: folder, allowSlip: expanded && showAll)
                }
              }
            }

            Button {
              session.expandedShowAllOther.toggle()
            } label: {
              Text(showAll ? "收起" : "还有 \(extraRows.count) 段")
                .font(Typeface.ui(Metrics.meta, weight: hasHiddenSelected ? .medium : .regular))
                .foregroundStyle(hasHiddenSelected ? Palette.wisteriaInk : Palette.ink4)
                .contentTransition(.identity)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.leading, 8)
                .frame(height: Metrics.sidebarRow)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .focusable(sidebarInteractive && expanded)
            .focused($toggleMoreFocused)
            .focusEffectDisabled()
            .sidebarFocusRing(toggleMoreFocused, radius: 6)
            .animation(nil, value: showAll)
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
    let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !query.isEmpty else { return true }
    return title.localizedCaseInsensitiveContains(query)
      || (project?.cwd.split(separator: "/").last.map { $0.localizedCaseInsensitiveContains(query) } ?? false)
  }
}

struct GroupLabel: View {
  let title: String
  var topPadding: CGFloat = Metrics.sidebarSectionGap
  var body: some View {
    Text(title)
      .font(Typeface.label(Metrics.label))
      .tracking(1)
      .foregroundStyle(Palette.ink3)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Metrics.sidebarInset)
      .padding(.top, topPadding)
      .padding(.bottom, 4)
  }
}

private struct SearchField: View {
  @Environment(Session.self) private var session
  @FocusState private var focused: Bool

  private var trimmedQuery: String {
    session.query.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var matches: [ConversationMetadata] {
    SidebarGrouping.searchResults(from: session.conversations, query: trimmedQuery)
  }

  var body: some View {
    @Bindable var session = session
    HStack(spacing: 9) {
      WivynIcon(.search, size: 13.5, color: Palette.wisteria, emphasized: true, background: Palette.select)
        .frame(width: 18)
      TextField("搜索对话", text: $session.query)
        .textFieldStyle(.plain)
        .font(Typeface.ui(Metrics.ui))
        .foregroundStyle(Palette.ink)
        .focused($focused)
        .focusEffectDisabled()
        .onExitCommand(perform: close)
        .onKeyPress(.downArrow) {
          moveHighlight(by: 1)
          return .handled
        }
        .onKeyPress(.upArrow) {
          moveHighlight(by: -1)
          return .handled
        }
        .onSubmit {
          // Ignore AppKit `textDidEndEditing` submit events fired when focus leaves SearchField
          // because the user navigated to Settings / Mind / Schedule or closed search.
          guard session.searching, session.place == .conversation, focused else { return }
          let found = matches
          guard !found.isEmpty else { return }
          let index = min(max(0, session.searchHighlightIndex), found.count - 1)
          session.place = .conversation
          session.selection = found[index].conversationId
          close()
        }
      Button(action: clearOrClose) {
        WivynIcon(.circleX, size: 12.5, color: Palette.ink4, background: Palette.select)
      }
      .buttonStyle(.plain)
      .help(session.query.isEmpty ? "结束搜索（Esc）" : "清空搜索文字")
      .accessibilityLabel(session.query.isEmpty ? "结束搜索" : "清空搜索文字")
      .accessibilityIdentifier("sidebar.searchClear")
    }
    .padding(.horizontal, Metrics.sidebarInset)
    .frame(height: Metrics.sidebarRow)
    .background(Palette.select, in: .rect(cornerRadius: 7))
    .sidebarFocusRing(focused, radius: 7)
    .onAppear { focused = true }
    .onChange(of: session.searchFocusNonce) { _, _ in focused = true }
    .onChange(of: session.query) { _, _ in session.searchHighlightIndex = 0 }
  }

  private func moveHighlight(by delta: Int) {
    let count = matches.count
    guard count > 0 else { return }
    let next = (session.searchHighlightIndex + delta + count) % count
    session.searchHighlightIndex = next
  }

  private func clearOrClose() {
    if !session.query.isEmpty {
      session.query = ""
      session.searchHighlightIndex = 0
      focused = true
    } else {
      close()
    }
  }

  private func close() {
    session.query = ""
    session.searchHighlightIndex = 0
    session.searching = false
  }
}

struct SidebarAction: View {
  let title: String
  let icon: KubaiLineName
  let shortcut: String?
  var selected = false
  var note: String?
  var wakeBeacon = false
  let action: () -> Void
  @State private var hovered = false
  @FocusState private var focused: Bool

  var body: some View {
    Button(action: action) {
      HStack(spacing: 9) {
        WivynIcon(
          icon,
          size: 14,
          color: wakeBeacon
            ? CircadianOptics.pearlBeacon
            : (selected ? Palette.wisteriaInk : (hovered ? Palette.wisteria : Palette.ink2)),
          emphasized: selected || hovered,
          background: selected ? Palette.surface : Palette.canvas,
          active: hovered
        )
        .frame(width: 18)
        Text(title)
          .font(Typeface.ui(Metrics.ui, weight: selected ? .medium : .regular))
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
      .modifier(Haze(active: !selected, instant: true, onHoverChange: { hovered = $0 }))
      .slipMark(selected ? title : nil)
      .sidebarFocusRing(focused, radius: 7)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .focused($focused)
    .focusEffectDisabled()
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
  var allowSlip: Bool = true
  var keyboardHighlighted: Bool = false
  @Environment(Session.self) private var session
  @Environment(\.sidebarInteractive) private var sidebarInteractive
  @FocusState private var rowFocused: Bool
  @FocusState private var menuFocused: Bool
  @State private var hovered = false
  @State private var draft = ""
  @FocusState private var editing: Bool

  private var id: ConversationId { conversation.conversationId }
  private var selected: Bool { session.selection == id && session.place == .conversation }
  private var working: Bool { session.isConversationWorking(id) }
  private var finished: Bool { session.finished.contains(id) }
  private var showMenu: Bool { hovered || rowFocused || menuFocused }

  var body: some View {
    let timeText = RelativeTime.short(conversation.updatedAt)
    HStack(spacing: 4) {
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
        // Keep the primary row button isolated from the trailing Menu so focusing the row preserves
        // its AXButton role instead of mutating into AXMenuButton.
        Button {
          session.place = .conversation
          session.selection = id
        } label: {
          HStack(spacing: 6) {
            Text(conversation.title)
              .font(Typeface.ui(Metrics.ui, weight: selected ? .medium : .regular))
              .foregroundStyle(selected ? Palette.ink : conversation.archived ? Palette.ink3 : Palette.ink2)
              .lineLimit(1)
              .truncationMode(.tail)

            Spacer(minLength: 4)

            trailingInfo(timeText: timeText)
              .layoutPriority(1)
          }
          .frame(maxHeight: .infinity)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .focusable(sidebarInteractive)
        .focused($rowFocused)
        .focusEffectDisabled()
        .accessibilityElement(children: .combine)
        .accessibilityLabel(conversation.title)
        .accessibilityValue(
          [
            working ? "进行中" : finished ? "等你看" : nil,
            conversation.archived ? "已归档" : nil,
            note,
          ]
          .compactMap { $0 }
          .joined(separator: "，")
        )
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("sidebar.conversation.\(id)")

        if showMenu {
          Menu { ConversationMenu(conversation: conversation) } label: {
            Color.clear
              .frame(width: 20, height: 20)
              .contentShape(.rect)
          }
          .menuStyle(.button)
          .buttonStyle(.plain)
          .menuIndicator(.hidden)
          .fixedSize()
          .overlay {
            WivynIcon(.moreHorizontal, size: 13, color: Palette.ink3, background: Palette.canvas, active: hovered)
              .allowsHitTesting(false)
          }
          .sidebarFocusRing(menuFocused, radius: 5)
          .focused($menuFocused)
          .focusEffectDisabled()
          .accessibilityLabel("\(conversation.title) 的更多操作")
          .scrollSafeHelp("更多")
        }
      }
    }
    .padding(.leading, 8)
    .padding(.trailing, showMenu ? 4 : 6)
    .frame(height: Metrics.sidebarRow)
    .background {
      if keyboardHighlighted && !selected {
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .fill(Palette.select.opacity(0.65))
      }
    }
    .modifier(Haze(active: allowSlip && !selected && sidebarInteractive, instant: true, onHoverChange: { hovered = $0 }))
    .slipMark(allowSlip && selected ? id : nil)
    .sidebarFocusRing(rowFocused || keyboardHighlighted, radius: 7)
    .contentShape(.rect)
    .scrollSafeHelp(conversation.title + " · " + timeText + (conversation.archived ? " · 已归档" : ""))
    .contextMenu { ConversationMenu(conversation: conversation) }
  }

  @ViewBuilder private func trailingInfo(timeText: String) -> some View {
    HStack(spacing: 5) {
      if working || finished {
        SidebarWorkIndicator(open: !working)
          .scrollSafeHelp(working ? "正在进行" : "已经停下，等你看")
      }
      if conversation.archived {
        Text("已归档")
          .font(Typeface.ui(9.5, weight: .medium))
          .foregroundStyle(Palette.ink3)
          .padding(.horizontal, 4.5)
          .frame(height: 15)
          .background(Palette.well, in: .rect(cornerRadius: 4))
          .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Palette.line, lineWidth: 0.5))
          .fixedSize()
      }
      if !showMenu {
        if let note {
          Text(note)
            .font(Typeface.ui(Metrics.meta))
            .foregroundStyle(Palette.ink4)
            .lineLimit(1)
            .truncationMode(.tail)
            .layoutPriority(1)
            .frame(maxWidth: 72, alignment: .trailing)
        } else if session.pins.contains(id) {
          WivynIcon(.pin, size: 11, color: Palette.petal, emphasized: true, background: Palette.canvas)
            .accessibilityLabel("已置顶")
        } else if !working && !finished && !conversation.archived {
          Text(timeText)
            .font(Typeface.ui(10.5, design: .rounded))
            .foregroundStyle(Palette.ink4)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
        }
      }
    }
    .frame(minWidth: showMenu ? 0 : 18, alignment: .trailing)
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
