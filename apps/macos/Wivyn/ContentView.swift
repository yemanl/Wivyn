import SwiftUI
import WivynKit

/// The shell, after Linear: one canvas holds the title strip and the sidebar, and the page is a paper card inset in it.
/// The sidebar is drawn here rather than by NavigationSplitView, whose glass column breaks the canvas into panes.
/// Hidden, it leaves no rail; hovering the toggle or the left edge brings it out floating, and clicking docks it.
struct ContentView: View {
  @Environment(Session.self) private var session
  @State private var docked = true
  @State private var peeking = false

  private let strip: CGFloat = 40
  private let sidebarWidth: CGFloat = 248
  /// Clear of the traffic lights, so the toggle never moves.
  private let toggleX: CGFloat = 86

  var body: some View {
    ZStack(alignment: .topLeading) {
      VStack(spacing: 0) {
        titleStrip
        HStack(spacing: 0) {
          if docked { sidebar.frame(width: sidebarWidth).transition(.move(edge: .leading)) }
          page
        }
      }

      if !docked {
        // A thin edge strip that brings the sidebar out, as Linear does.
        Color.clear.frame(width: 8).frame(maxHeight: .infinity).padding(.top, strip)
          .contentShape(.rect).onHover { if $0 { peeking = true } }
        if peeking { peek }
      }
    }
    .background(Palette.canvas)
    .ignoresSafeArea()
    // An empty, invisible compact toolbar sets the title bar's height, so the traffic lights sit centred in the strip;
    // the strip itself is drawn above.
    .toolbar { ToolbarItem(placement: .principal) { Color.clear.frame(width: 1, height: 1) }.sharedBackgroundVisibility(.hidden) }
    .toolbar(removing: .title)
    .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
    .tint(Palette.wisteria)
    .animation(.smooth(duration: 0.22), value: docked)
    .animation(.smooth(duration: 0.18), value: peeking)
    .animation(.smooth(duration: 0.2), value: session.place)
  }

  private var titleStrip: some View {
    HStack(spacing: 0) {
      Button {
        docked.toggle()
        peeking = false
      } label: {
        Image(systemName: "sidebar.left")
          .font(.system(size: 13))
          .foregroundStyle(Palette.ink3)
          .frame(width: 28, height: 28)
          .contentShape(.rect)
      }
      .buttonStyle(StripButtonStyle())
      .keyboardShortcut("s", modifiers: [.command, .control])
      .help(docked ? "收起侧栏" : "停靠侧栏")
      .onHover { if $0 && !docked { peeking = true } }
      .padding(.leading, toggleX)

      // The title lines up with the page below it.
      Text(title)
        .font(.system(size: Metrics.ui, weight: .medium))
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
        .padding(.leading, docked ? sidebarWidth - toggleX - 28 + 14 : 12)
      Spacer(minLength: 0)
    }
    .frame(height: strip)
    .background(Palette.canvas)
    .gesture(WindowDragGesture())
    .allowsWindowActivationEvents(true)
  }

  private var page: some View {
    detail
      .background { Palette.paper }
      // A scroll view on macOS draws its content into the toolbar's area for the scroll edge effect; the page clips it
      // so the transcript ends at the card's edge.
      .clipShape(.rect(cornerRadius: Metrics.radius))
      .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line, lineWidth: 0.5))
      .padding([.trailing, .bottom], Metrics.gutter)
      .padding(.leading, docked ? 0 : Metrics.gutter)
  }

  private var peek: some View {
    ZStack(alignment: .topLeading) {
      Palette.shadow.opacity(0.06)
        .onHover { if $0 { peeking = false } }
        .onTapGesture { peeking = false }
      sidebar
        .frame(width: sidebarWidth)
        .frame(maxHeight: .infinity)
        .background(Palette.canvas, in: .rect(cornerRadius: Metrics.radius))
        .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line2, lineWidth: 0.5))
        .shadow(color: Palette.shadow.opacity(0.12), radius: 24, x: 4, y: 8)
        .padding(.leading, Metrics.gutter)
        .padding(.bottom, Metrics.gutter)
        .onHover { if $0 { peeking = true } }
        .transition(.move(edge: .leading).combined(with: .opacity))
    }
    .padding(.top, strip)
  }

  /// Settings take the sidebar for their sections, as Linear's do; everywhere else it lists the conversations.
  @ViewBuilder private var sidebar: some View {
    if session.place == .settings { SettingsNav().transition(.opacity) } else { Sidebar().transition(.opacity) }
  }

  private var title: String {
    switch session.place {
    case .conversation: session.selected?.title ?? ""
    case .memory: "记忆"
    case .settings: "设置 · " + session.section.title
    }
  }

  private var detail: some View {
    WisteriaPage(mood: mood) {
      switch (session.phase, session.place) {
      // 外观 needs no core, so settings stay open whatever the core is doing; their other sections say so themselves.
      case (_, .settings): SettingsPages()
      case (.starting, _): StartingPage()
      case (.failed(let failure), _): FailedPage(failure: failure)
      case (.running, .memory): MemoryPage()
      case (.running, .conversation):
        // A conversation gets its own view, so one never opens at another's scroll position.
        ConversationView(conversation: session.conversation).id(session.selection)
      }
    }
  }

  /// The wisteria hangs over a page with nothing to read on it, and its state is the core's.
  private var mood: WisteriaMood? {
    switch (session.phase, session.place) {
    case (_, .settings), (.running, .memory): nil
    case (.starting, _): .growing
    case (.failed, _): .withered
    case (.running, .conversation): session.conversation.items.isEmpty ? .alive : nil
    }
  }
}

private struct StripButtonStyle: ButtonStyle {
  @State private var hovered = false
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(configuration.isPressed ? Palette.select : hovered ? Palette.hover : .clear, in: .rect(cornerRadius: 7))
      .onHover { hovered = $0 }
  }
}
