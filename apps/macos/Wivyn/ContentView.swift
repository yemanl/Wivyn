import SwiftUI
import WivynKit

/// The shell, after Linear: one canvas holds the title strip and the sidebar, and the page is a paper card inset in it.
/// The sidebar is drawn here rather than by NavigationSplitView, whose glass column breaks the canvas into panes.
/// Hidden, it leaves no rail; hovering the toggle or the left edge brings it out floating, and clicking docks it.
struct ContentView: View {
  @Environment(Session.self) private var session
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.appearsActive) private var appearsActive
  private var docked: Bool { session.sidebarDocked }
  @Environment(\.openWindow) private var openWindow
  @Environment(\.colorScheme) private var colorScheme
  @State private var peeking = false
  @State private var workClock = SidebarWorkClock()
  @State private var quickSwitcher = QuickSwitcherController()
  @State private var paperPointer = CircadianPointerAnchor()
  @State private var circadianStart = Date()
  @State private var atmosphere = AtmospherePreferences.shared

  private var animateWork: Bool {
    (docked || peeking || quickSwitcher.isPresented) && session.place != .settings && !session.workingConversations.isEmpty && appearsActive && !reduceMotion
  }

  /// As tall as twice the line through the window buttons, so they, the toggle and the title share one middle line.
  /// Before the first measurement, and in full screen where the buttons leave, it keeps the height it had.
  private var strip: CGFloat { windowControlsMiddle.map { $0 * 2 } ?? 28 }
  @State private var windowControlsMiddle: CGFloat?
  private let sidebarWidth: CGFloat = 248
  @State private var windowControlsEnd: CGFloat?

  private var toggleInset: CGFloat { (windowControlsEnd ?? 0) + Metrics.gutter }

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

      QuickSwitcherOverlay(controller: quickSwitcher)
    }
    .background { canvas }
    .ignoresSafeArea()
    .tint(Palette.wisteria)
    .environment(workClock)
    .background { MainWindow.Tracker() }
    .background { if !session.design && !Session.isolatedTest { WindowFrameKeeper() } }
    .onAppear {
      workClock.setRunning(animateWork)
      quickSwitcher.attach(to: session)
      session.openMainWindow = { [openWindow] in openWindow(id: "main") }
    }
    .onChange(of: animateWork, initial: true) { _, running in workClock.setRunning(running) }
    .onChange(of: docked) { _, _ in peeking = false }
    .onDisappear {
      workClock.setRunning(false)
      quickSwitcher.detach()
    }
    .animation(Motion.reveal, value: docked)
    .animation(Motion.reveal ?? Motion.leave, value: peeking)
    .animation(Motion.leave, value: session.place)
  }

  /// The mist belongs to the canvas, so it continues under the page's inset and rounded corners.
  private var canvas: some View {
    let dark = colorScheme == .dark
    let hour = CircadianOptics.currentHour()
    let warmGlow = CircadianOptics.rimTint(for: hour, dark: dark)
    return Palette.canvas
      .overlay(alignment: .topLeading) {
        if atmosphere.circadianLightEnabled {
          RadialGradient(
            colors: [warmGlow.opacity(dark ? 0.11 : 0.16), .clear],
            center: .topLeading,
            startRadius: 10,
            endRadius: 340
          )
          .allowsHitTesting(false)
        }
      }
      .overlay(alignment: .bottom) {
        LinearGradient(
          colors: [
            Palette.petal.opacity(0),
            (atmosphere.circadianLightEnabled ? warmGlow : Palette.petal).opacity(dark ? 0.12 : 0.16),
          ],
          startPoint: .top,
          endPoint: .bottom
        )
        .frame(height: 260)
        .allowsHitTesting(false)
      }
  }

  private var titleStrip: some View {
    HStack(spacing: 0) {
      Button {
        session.sidebarDocked.toggle()
        peeking = false
      } label: {
        Image(systemName: "sidebar.left").font(Typeface.ui(13))
      }
      .buttonStyle(KeyButton())
      .keyboardShortcut("s", modifiers: [.command, .control])
      .help(docked ? "收起侧栏（⌘B）" : "停靠侧栏（⌘B）")
      .onHover { if $0 && !docked { peeking = true } }
      .padding(.leading, toggleInset)
      .opacity(windowControlsEnd == nil ? 0 : 1)

      Spacer(minLength: 0)

      if case .running = session.phase, session.place != .settings, let cwd = session.activeProjectCwd {
        let isOpen = session.place == .featureMap
        let hasMap = session.featureMap.hasMap(for: cwd)
        Button {
          session.toggleFeatureMap()
        } label: {
          ZStack(alignment: .topTrailing) {
            Image(systemName: isOpen ? "map.fill" : "map")
              .font(Typeface.ui(12.5))
              .foregroundStyle(isOpen ? Palette.wisteriaInk : Palette.ink2)
            if hasMap && !isOpen {
              Circle()
                .fill(Palette.wisteria)
                .frame(width: 4.5, height: 4.5)
                .offset(x: 2.5, y: -1.5)
            }
          }
        }
        .buttonStyle(KeyButton())
        .keyboardShortcut("f", modifiers: [.command, .shift])
        .help(isOpen ? "返回对话（⇧⌘F）" : (hasMap ? "打开项目 Feature Map（⇧⌘F）" : "为当前项目查看或生成 Feature Map（⇧⌘F）"))
        .accessibilityIdentifier("titleStrip.featureMap")
        .padding(.trailing, Metrics.gutter)
      }
    }
    .overlay {
      // Centred on the whole strip, keeping clear of the toggle by the same amount on both sides.
      let clearance = toggleInset + Metrics.key + Metrics.gutter
      titleLabel.frame(maxWidth: .infinity).padding(.horizontal, clearance).allowsHitTesting(false)
    }
    .frame(height: strip)
    .background(Palette.canvas)
    .background {
      WindowControlsOccupancy { occupancy in
        let initial = windowControlsEnd == nil
        if let middle = occupancy.middle { windowControlsMiddle = middle }
        withAnimation(initial ? nil : Motion.windowControl) { windowControlsEnd = occupancy.end }
      }
    }
    .gesture(WindowDragGesture())
    .allowsWindowActivationEvents(true)
  }

  /// A conversation's title carries what it is doing; settings have only their name.
  @ViewBuilder private var titleLabel: some View {
    if session.place == .conversation {
      if !title.isEmpty { ConversationTitle(title: title, activity: session.titleActivity).transition(.opacity) }
    } else {
      Text(title)
        .font(.system(size: Metrics.ui, weight: .medium))
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
        .transition(.opacity)
    }
  }

  private var page: some View {
    let showCircadian = atmosphere.circadianLightEnabled && session.place != .settings
    let liveStartPage = showCircadian && mood == .alive
    let dark = colorScheme == .dark
    let currentHour = CircadianOptics.currentHour()

    return detail
      .background {
        if liveStartPage {
          TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: reduceMotion || !appearsActive)) { timeline in
            let elapsed = timeline.date.timeIntervalSince(circadianStart)
            let hour = CircadianOptics.currentHour(from: timeline.date)
            let ptrX = Float(paperPointer.point.x)
            let ptrY = Float(paperPointer.point.y)
            Rectangle()
              .fill(Palette.paper)
              .visualEffect { content, proxy in
                content.colorEffect(
                  ShaderLibrary.circadianPaper(
                    .float2(proxy.size),
                    .float(Float(hour)),
                    .float(Float(elapsed)),
                    .float2(ptrX, ptrY),
                    .float(dark ? 1 : 0),
                    .float(1.0)
                  )
                )
              }
          }
        } else if showCircadian {
          Palette.paper.overlay(alignment: .top) {
            TimelineView(.periodic(from: .now, by: 300)) { timeline in
              let hour = CircadianOptics.currentHour(from: timeline.date)
              Rectangle()
                .fill(Palette.paper)
                .frame(height: 320)
                .visualEffect { content, proxy in
                  content.colorEffect(
                    ShaderLibrary.circadianReadingGlaze(
                      .float2(proxy.size),
                      .float(Float(hour)),
                      .float(dark ? 1 : 0),
                      .float(1.0)
                    )
                  )
                }
            }
            .allowsHitTesting(false)
          }
        } else {
          Palette.paper
        }
      }
      .onContinuousHover { phase in
        guard liveStartPage else {
          if paperPointer.point.x >= 0 { paperPointer.point = CGPoint(x: -1, y: -1) }
          return
        }
        switch phase {
        case .active(let pt):
          let w = max(600, MainWindow.current?.frame.width ?? 1180)
          let h = max(480, MainWindow.current?.frame.height ?? 780)
          paperPointer.point = CGPoint(x: max(0, min(1, pt.x / w)), y: max(0, min(1, pt.y / h)))
        case .ended:
          paperPointer.point = CGPoint(x: -1, y: -1)
        }
      }
      .clipShape(.rect(cornerRadius: Metrics.radius))
      .overlay {
        if showCircadian {
          RoundedRectangle(cornerRadius: Metrics.radius)
            .strokeBorder(
              LinearGradient(
                stops: [
                  .init(color: CircadianOptics.rimTint(for: currentHour, dark: dark).opacity(liveStartPage ? (dark ? 0.36 : 0.30) : (dark ? 0.24 : 0.18)), location: 0),
                  .init(color: Palette.line, location: 0.28),
                  .init(color: Palette.line, location: 1.0),
                ],
                startPoint: .top,
                endPoint: .bottom
              ),
              lineWidth: liveStartPage ? 0.75 : 0.55
            )
        } else {
          RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line, lineWidth: 0.5)
        }
      }
      // Keep the page card 1pt below the window's top safe-area boundary so macOS ScrollViews inside `detail`
      // never expand upward into `titleStrip` (NSScrollPocket / HostingScrollView) and steal clicks from its buttons.
      .padding(.top, 1)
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
        .background { canvas.clipShape(.rect(cornerRadius: Metrics.radius)) }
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
    // Her explorations are not in the owner's list; their names come from the mind page.
    case .conversation: session.selected?.title ?? session.mind.explorations.first { $0.conversationId == session.selection }?.title ?? ""
    case .settings: "设置 · " + session.section.title
    case .mind: "心智 · " + session.mind.facet.title
    case .featureMap: "Feature Map · " + session.featureMap.projectDisplayName
    }
  }

  private var detail: some View {
    WisteriaPage(mood: mood) {
      switch (session.phase, session.place) {
      // 外观 needs no core, so settings stay open whatever the core is doing; their other sections say so themselves.
      case (_, .settings): SettingsPages()
      case (.starting, _): StartingPage()
      case (.failed(let failure), _): FailedPage(failure: failure)
      case (.running, .conversation):
        // ScrollViewReader inside ConversationView carries `.id(session.selection)` so scroll positions stay isolated
        // while allowing the composer to glide smoothly from StartPage into the conversation on first send.
        ConversationView(conversation: session.conversation)
      case (.running, .mind): MindPage()
      case (.running, .featureMap): FeatureMapPage()
      }
    }
  }

  /// The wisteria hangs over a page with nothing to read on it, and its state is the core's.
  private var mood: WisteriaMood? {
    switch (session.phase, session.place) {
    case (_, .settings): nil
    case (.starting, _): .growing
    case (.failed, _): .withered
    case (.running, .conversation): session.conversation.items.isEmpty ? .alive : nil
    case (.running, .mind): nil
    case (.running, .featureMap): nil
    }
  }
}
