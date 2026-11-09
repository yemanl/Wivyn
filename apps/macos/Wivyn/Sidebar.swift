import AppKit
import SwiftUI
import WivynKit

/// Three blocks: what you can start, the conversations, and settings at the foot. The conversations come pinned first,
/// then by when they last moved; archived ones wait folded at the end. Searching swaps the groups for one flat list.
struct Sidebar: View {
  @Environment(Session.self) private var session
  @Environment(\.openSettings) private var openSettings
  @State private var showArchived = false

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
      .padding(.horizontal, 10)
      .padding(.top, 6)

      ScrollView {
        LazyVStack(spacing: 1, pinnedViews: []) {
          if session.searching && !session.query.isEmpty { results } else { groups }
        }
        .padding(.horizontal, 10)
        .padding(.bottom, 8)
      }
      .scrollIndicators(.never)

      SidebarAction(title: "设置", symbol: "gearshape", shortcut: "⌘,") { openSettings() }
        .padding(.horizontal, 10)
        .padding(.bottom, 10)
    }
  }

  @ViewBuilder private var groups: some View {
    let grouped = ConversationGroups(session.conversations, pins: session.pins)
    ForEach(grouped.sections, id: \.title) { section in
      GroupLabel(title: section.title)
      rows(section.conversations)
    }
    if !grouped.archived.isEmpty {
      Button { showArchived.toggle() } label: {
        HStack(spacing: 4) {
          Text("已归档")
          Image(systemName: "chevron.right")
            .font(.system(size: 8, weight: .semibold))
            .rotationEffect(.degrees(showArchived ? 90 : 0))
          Spacer(minLength: 0)
          Text("\(grouped.archived.count)").monospacedDigit()
        }
        .font(.system(size: Metrics.meta, weight: .medium))
        .foregroundStyle(Palette.ink4)
        .padding(.horizontal, 10)
        .padding(.top, 18)
        .padding(.bottom, 4)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .animation(.smooth(duration: 0.18), value: showArchived)
      if showArchived { rows(grouped.archived) }
    }
  }

  @ViewBuilder private var results: some View {
    let found = session.conversations.filter { $0.matches(session.query) }.sorted { $0.updatedAt > $1.updatedAt }
    GroupLabel(title: found.isEmpty ? "没有找到对话" : "\(found.count) 个结果")
    rows(found)
  }

  private func rows(_ conversations: [ConversationMetadata]) -> some View {
    ForEach(conversations, id: \.conversationId) { conversation in
      ConversationRow(conversation: conversation)
    }
  }
}

/// The owner's conversations as the sidebar lists them: the pinned in their order, the rest by the day they last moved.
struct ConversationGroups {
  struct Section { let title: String; let conversations: [ConversationMetadata] }
  private(set) var sections: [Section] = []
  private(set) var archived: [ConversationMetadata] = []

  init(_ all: [ConversationMetadata], pins: [ConversationId], now: Date = .now, calendar: Calendar = .current) {
    let live = all.filter { !$0.archived }
    let pinned = pins.compactMap { id in live.first { $0.conversationId == id } }
    archived = all.filter(\.archived).sorted { $0.updatedAt > $1.updatedAt }
    let rest = live.filter { !pins.contains($0.conversationId) }.sorted { $0.updatedAt > $1.updatedAt }
    let today = calendar.startOfDay(for: now)
    let week = calendar.date(byAdding: .day, value: -7, to: today) ?? today
    let buckets: [(String, (Date) -> Bool)] = [
      ("今天", { $0 >= today }),
      ("昨天", { calendar.isDateInYesterday($0) }),
      ("过去 7 天", { $0 >= week }),
      ("更早", { _ in true }),
    ]
    var left = rest
    if !pinned.isEmpty { sections.append(Section(title: "置顶", conversations: pinned)) }
    for (title, holds) in buckets {
      let taken = left.filter { holds((try? Date($0.updatedAt, strategy: .iso8601)) ?? .distantPast) }
      left.removeAll { item in taken.contains { $0.conversationId == item.conversationId } }
      if !taken.isEmpty { sections.append(Section(title: title, conversations: taken)) }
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

private struct GroupLabel: View {
  let title: String
  var body: some View {
    Text(title)
      .font(.system(size: Metrics.meta, weight: .medium))
      .foregroundStyle(Palette.ink4)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 10)
      .padding(.top, 18)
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
    .padding(.horizontal, 10)
    .frame(height: 28)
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
      .padding(.horizontal, 10)
      .frame(height: 28)
      .background(hovered ? Palette.hover : .clear, in: .rect(cornerRadius: 7))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
  }
}

/// One conversation: its title, and at the end its time, a turning mark while it works, or on hover its menu.
private struct ConversationRow: View {
  let conversation: ConversationMetadata
  @Environment(Session.self) private var session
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
    .padding(.leading, 10)
    .padding(.trailing, 6)
    .frame(height: 28)
    .background(selected ? Palette.select : hovered ? Palette.hover : .clear, in: .rect(cornerRadius: 7))
    .contentShape(.rect)
    .onHover { hovered = $0 }
    .onTapGesture { session.selection = id }
    .contextMenu { ConversationMenu(conversation: conversation) }
    .accessibilityElement(children: .combine)
    .accessibilityValue(working ? "进行中" : "")
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  @ViewBuilder private var trailing: some View {
    HStack(spacing: 6) {
      if working { Spinner(size: 10).help("正在进行") }
      if hovered {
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
        .help("更多")
      } else if !working {
        Text(RelativeTime.short(conversation.updatedAt))
          .font(.system(size: Metrics.meta).monospacedDigit())
          .foregroundStyle(Palette.ink4)
      }
    }
    // The menu button carries its own inset; the time and the mark line up with it.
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
