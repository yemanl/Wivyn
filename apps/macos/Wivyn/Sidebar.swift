import SwiftUI
import WivynKit

/// Three blocks: what you can start, the conversations, and settings at the foot.
struct Sidebar: View {
  @Environment(Session.self) private var session
  @Environment(\.openSettings) private var openSettings

  var body: some View {
    @Bindable var session = session
    VStack(spacing: 0) {
      VStack(spacing: 1) {
        SidebarAction(title: "新对话", symbol: "square.and.pencil", shortcut: "⌘N")
        SidebarAction(title: "收件箱", symbol: "tray", shortcut: nil)
        SidebarAction(title: "记忆", symbol: "books.vertical", shortcut: nil)
      }
      .padding(.horizontal, 10)
      .padding(.top, 6)

      Text("对话")
        .font(.system(size: Metrics.meta, weight: .medium))
        .foregroundStyle(Palette.ink4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.top, 18)
        .padding(.bottom, 4)

      ScrollView {
        LazyVStack(spacing: 1) {
          ForEach(session.conversations, id: \.conversationId) { conversation in
            ConversationRow(conversation: conversation, selected: conversation.conversationId == session.selection)
              .onTapGesture { session.selection = conversation.conversationId }
          }
        }
        .padding(.horizontal, 10)
      }
      .scrollIndicators(.never)

      SidebarAction(title: "设置", symbol: "gearshape", shortcut: "⌘,")
        .onTapGesture { openSettings() }
        .padding(.horizontal, 10)
        .padding(.bottom, 10)
    }
  }
}

private struct SidebarAction: View {
  let title: String
  let symbol: String
  let shortcut: String?
  @State private var hovered = false

  var body: some View {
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
    .onHover { hovered = $0 }
  }
}

private struct ConversationRow: View {
  let conversation: ConversationMetadata
  let selected: Bool
  @State private var hovered = false

  var body: some View {
    HStack(spacing: 8) {
      Text(conversation.title)
        .font(.system(size: Metrics.ui, weight: selected ? .medium : .regular))
        .foregroundStyle(selected ? Palette.ink : Palette.ink2)
        .lineLimit(1)
      Spacer(minLength: 4)
      Text(RelativeTime.short(conversation.updatedAt))
        .font(.system(size: Metrics.meta).monospacedDigit())
        .foregroundStyle(Palette.ink4)
    }
    .padding(.horizontal, 10)
    .frame(height: 28)
    .background(selected ? Palette.select : hovered ? Palette.hover : .clear, in: .rect(cornerRadius: 7))
    .contentShape(.rect)
    .onHover { hovered = $0 }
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
