import SwiftUI
import WivynKit

private struct SidebarInteractiveKey: EnvironmentKey {
  static let defaultValue: Bool = true
}

extension EnvironmentValues {
  /// False while the docked sidebar is collapsed to zero width so mounted controls pause idle animations and skip focus.
  var sidebarInteractive: Bool {
    get { self[SidebarInteractiveKey.self] }
    set { self[SidebarInteractiveKey.self] = newValue }
  }
}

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
  @State private var circadianStart = Date()
  @State private var atmosphere = AtmospherePreferences.shared
  @State private var titleEditing = false
  @State private var titleDraft = ""
  @FocusState private var titleFieldFocused: Bool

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
    FixedWindowBoundsLayout(minSize: WindowFrameKeeper.minimum, idealSize: CGSize(width: 1180, height: 780)) {
      ZStack(alignment: .topLeading) {
        VStack(spacing: 0) {
          titleStrip
          HStack(spacing: 0) {
            // Keep the docked sidebar mounted inside a clipping width container so collapse/expand glides
            // smoothly without tearing down WivynPetCanvas / NativeScrollView or losing scroll position.
            sidebar
              .environment(\.sidebarInteractive, docked)
              .frame(width: sidebarWidth)
              .frame(width: docked ? sidebarWidth : 0, alignment: .trailing)
              .clipped()
              .allowsHitTesting(docked)
              .accessibilityHidden(!docked)
            page
          }
        }

        if !docked {
          // A thin edge strip that brings the sidebar out, as Linear does.
          Color.clear.frame(width: 8).frame(maxHeight: .infinity).padding(.top, strip)
            .contentShape(.rect).onHover { if $0 { peeking = true } }
          if peeking { peek }
        }

        // Window-wide modal sheet scrim covers both sidebar and detail panes so open forms
        // never allow sidebar click-through or competing Escape shortcuts.
        Sheet(isPresented: session.windowSheet.isPresented, close: { session.windowSheet.closeCurrent() }) {
          if let builder = session.windowSheet.contentBuilder {
            builder().id(session.windowSheet.activeId)
          }
        }

        QuickSwitcherOverlay(controller: quickSwitcher)
      }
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
    .onChange(of: session.selection) { titleEditing = false }
    .onDisappear {
      workClock.setRunning(false)
      quickSwitcher.detach()
    }
    .animation(Motion.reveal, value: docked)
    .animation(Motion.reveal ?? Motion.leave, value: peeking)
    .animation(Motion.leave, value: session.place)
    .animation(Motion.leave, value: session.wivynMindDrillIn)
  }

  /// The mist belongs to the canvas, so it continues under the page's inset and rounded corners.
  private var canvas: some View {
    Palette.canvas.overlay(alignment: .bottom) {
      LinearGradient(colors: [Palette.petal.opacity(0), Palette.petal.opacity(0.16)], startPoint: .top, endPoint: .bottom)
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
        WivynIcon(
          docked ? .panelLeftClose : .panelLeftOpen,
          size: 15,
          background: Palette.canvas,
          trigger: docked
        )
      }
      .buttonStyle(KeyButton())
      .help(docked ? "收起侧栏（⌘B）" : "停靠侧栏（⌘B）")
      .accessibilityLabel(docked ? "收起侧栏" : "展开侧栏")
      .accessibilityIdentifier("titleStrip.sidebarToggle")
      .onHover { if $0 && !docked { peeking = true } }
      .padding(.leading, toggleInset)
      .opacity(windowControlsEnd == nil ? 0 : 1)

      if !docked && session.place == .settings {
        let canCancelSettings = !session.windowSheet.isPresented
          && !quickSwitcher.isPresented
          && !(session.section == .skills && session.settings.skill != nil)
        Button {
          session.back()
        } label: {
          HStack(spacing: 4) {
            WivynIcon(.chevronLeft, size: 12, color: Palette.wisteria, background: Palette.canvas)
            Text("返回对话")
          }
        }
        .buttonStyle(QuietButton())
        .keyboardShortcut(canCancelSettings ? .cancelAction : nil)
        .help("返回对话（Esc）")
        .accessibilityIdentifier("settings.collapsedBack")
        .padding(.leading, 6)
        .transition(.opacity)
      }

      Spacer(minLength: 0)

      if case .running = session.phase, session.isViewingPersonalConversation {
        if !session.wivynMindDrillIn {
          Button {
            withAnimation(Motion.reveal ?? Motion.leave) {
              session.wivynRightSidebarOpen.toggle()
            }
          } label: {
            WivynIcon(
              session.wivynRightSidebarOpen ? .panelRightClose : .panelRightOpen,
              size: 15,
              color: session.wivynRightSidebarOpen ? Palette.wisteriaInk : nil,
              emphasized: session.wivynRightSidebarOpen,
              background: Palette.canvas,
              trigger: session.wivynRightSidebarOpen
            )
          }
          .buttonStyle(KeyButton())
          .help(session.wivynRightSidebarOpen ? "收起右侧心智与日程栏" : "展开右侧心智与日程栏")
          .accessibilityLabel(session.wivynRightSidebarOpen ? "收起右侧栏" : "展开右侧栏")
          .accessibilityIdentifier("titleStrip.rightSidebar")
          .padding(.trailing, Metrics.gutter)
          .transition(.opacity)
        }
      } else if case .running = session.phase, session.place != .settings, let cwd = session.activeProjectCwd {
        let isOpen = session.place == .featureMap
        let hasMap = session.featureMap.hasMap(for: cwd)
        Button {
          session.toggleFeatureMap()
        } label: {
          ZStack(alignment: .topTrailing) {
            WivynIcon(
              .map,
              size: 14.5,
              color: isOpen ? Palette.wisteriaInk : nil,
              emphasized: isOpen,
              background: Palette.canvas,
              trigger: isOpen
            )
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
      // Centred on the whole strip, keeping clear of the toggle (and collapsed settings back button) on both sides.
      let extraLeft: CGFloat = (!docked && session.place == .settings) ? 84 : 0
      let clearance = toggleInset + Metrics.key + Metrics.gutter + extraLeft
      titleLabel.padding(.horizontal, clearance)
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

  private var renameableTitleId: ConversationId? {
    guard session.place == .conversation, !session.wivynMindDrillIn, !session.isViewingPersonalConversation else { return nil }
    guard let id = session.selection, session.selected != nil else { return nil }
    return id
  }

  /// A conversation's title carries what it is doing; settings and mind drill-in have plain titles. A project
  /// conversation's lacquer title is a quiet rename control: click or double-click to edit it in place.
  @ViewBuilder private var titleLabel: some View {
    if session.place == .conversation && !session.wivynMindDrillIn {
      if !title.isEmpty {
        if renameableTitleId != nil {
          if titleEditing {
            titleEditor
          } else {
            Button(action: beginTitleRename) {
              ConversationTitle(title: title, activity: session.titleActivity)
            }
            .buttonStyle(.plain)
            .help("点击重命名")
            .accessibilityLabel(title)
            .accessibilityIdentifier("titleStrip.title")
            .transition(.opacity)
          }
        } else {
          ConversationTitle(title: title, activity: session.titleActivity)
            .transition(.opacity)
            .allowsHitTesting(false)
        }
      }
    } else {
      Text(title)
        .font(Typeface.ui(Metrics.ui, weight: .medium))
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
        .transition(.opacity)
        .allowsHitTesting(false)
    }
  }

  private var titleEditor: some View {
    TextField("", text: $titleDraft)
      .textFieldStyle(.plain)
      .font(Typeface.title)
      .tracking(0.5)
      .foregroundStyle(Palette.ink)
      .multilineTextAlignment(.center)
      .lineLimit(1)
      .frame(width: 280, height: 24)
      .background(Palette.surface, in: .rect(cornerRadius: 8))
      .focused($titleFieldFocused)
      .focusEffectDisabled()
      .onSubmit { commitTitleRename() }
      .onExitCommand { cancelTitleRename() }
      .onChange(of: titleFieldFocused) { _, focused in
        if !focused && titleEditing { commitTitleRename() }
      }
      .onAppear { titleFieldFocused = true }
      .accessibilityLabel("重命名对话")
      .accessibilityIdentifier("titleStrip.titleField")
  }

  private func beginTitleRename() {
    guard renameableTitleId != nil else { return }
    titleDraft = title
    titleEditing = true
  }

  private func commitTitleRename() {
    guard titleEditing else { return }
    titleEditing = false
    titleFieldFocused = false
    if let id = renameableTitleId { session.rename(id, titleDraft) }
  }

  private func cancelTitleRename() {
    titleEditing = false
    titleFieldFocused = false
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
            Rectangle()
              .fill(Palette.paper)
              .visualEffect { content, proxy in
                content.colorEffect(
                  ShaderLibrary.circadianPaper(
                    .float2(proxy.size),
                    .float(Float(hour)),
                    .float(Float(elapsed)),
                    .float(dark ? 1 : 0),
                    .float(1.0)
                  )
                )
              }
          }
        } else if showCircadian {
          Palette.paper.overlay(alignment: .top) {
            TimelineView(.periodic(from: circadianStart, by: 300)) { timeline in
              let hour = CircadianOptics.currentHour(from: timeline.date)
              Rectangle()
                .fill(Palette.paper)
                .frame(height: 96)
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
      .clipShape(.rect(cornerRadius: Metrics.radius))
      .overlay {
        RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line, lineWidth: 0.5)
      }
      .overlay(alignment: .top) {
        if showCircadian {
          // Razor-fine top-center specular bevel: light grazing the upper crest of fine paper or obsidian lacquer.
          let rim = CircadianOptics.rimTint(for: currentHour, dark: dark)
          LinearGradient(
            stops: [
              .init(color: .clear, location: 0.08),
              .init(color: rim.opacity(liveStartPage ? (dark ? 0.34 : 0.45) : (dark ? 0.22 : 0.32)), location: 0.36),
              .init(color: Palette.pureWhite.opacity(dark ? 0.20 : 0.72), location: 0.50),
              .init(color: rim.opacity(liveStartPage ? (dark ? 0.34 : 0.45) : (dark ? 0.22 : 0.32)), location: 0.64),
              .init(color: .clear, location: 0.92),
            ],
            startPoint: .leading,
            endPoint: .trailing
          )
          .frame(height: 0.75)
          .clipShape(.rect(cornerRadius: Metrics.radius))
          .allowsHitTesting(false)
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
    .hoverModalScope(peeking)
  }

  /// Settings take the sidebar for their sections, as Linear's do; everywhere else it lists the conversations.
  @ViewBuilder private var sidebar: some View {
    if session.place == .settings { SettingsNav().transition(.opacity) } else { Sidebar().transition(.opacity) }
  }

  private var title: String {
    switch session.place {
    // Her explorations are not in the owner's list; their names come from the mind page.
    case .conversation:
      if session.isViewingPersonalConversation {
        if session.wivynMindDrillIn {
          return "心智 · " + session.mind.facet.title
        }
        return session.conversationIsEmpty ? "" : "Wivyn"
      }
      return session.selected?.title ?? session.mind.explorations.first { $0.conversationId == session.selection }?.title ?? ""
    case .settings: return "设置 · " + session.section.title
    case .mind: return "心智 · " + session.mind.facet.title
    case .schedule: return "日程 · " + session.schedule.selectedDate
    case .featureMap: return "Feature Map · " + session.featureMap.projectDisplayName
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
        if session.isViewingPersonalConversation && session.wivynMindDrillIn {
          WivynMindDrillInView {
            session.exitMindDrillIn()
          }
          .transition(.opacity)
        } else {
          GeometryReader { geometry in
            let showRightSidebar = session.isViewingPersonalConversation && session.wivynRightSidebarOpen
            let inlineRightSidebar = geometry.size.width >= WivynRightSidebar.inlineThreshold
            ZStack(alignment: .trailing) {
              // ScrollViewReader / NativeTableScrollView inside ConversationView keeps scroll positions isolated
              // per conversation and track while allowing the composer to glide smoothly from StartPage on first send.
              HStack(spacing: 0) {
                ConversationView(personalTrack: session.isViewingPersonalConversation)
                  .frame(maxWidth: .infinity, maxHeight: .infinity)

                if showRightSidebar && inlineRightSidebar {
                  WivynRightSidebar(
                    onDrillIntoMind: { facet, nodeId in
                      session.drillIntoMind(facet, nodeId: nodeId)
                    },
                    onOpenSchedulePage: {
                      session.openSchedule()
                    }
                  )
                  .transition(.move(edge: .trailing).combined(with: .opacity))
                }
              }

              // Too narrow to dock: the rail floats over the page's trailing edge rather than squeezing the
              // conversation, and the title-strip toggle stays reachable to collapse it again.
              if showRightSidebar && !inlineRightSidebar {
                WivynRightSidebar(
                  onDrillIntoMind: { facet, nodeId in
                    session.drillIntoMind(facet, nodeId: nodeId)
                  },
                  onOpenSchedulePage: {
                    session.openSchedule()
                  }
                )
                .background(Palette.paper)
                .frame(maxHeight: .infinity)
                .shadow(color: Palette.shadow.opacity(0.10), radius: 18, x: -4, y: 6)
                .transition(.move(edge: .trailing).combined(with: .opacity))
                .zIndex(2)
              }
            }
            .animation(Motion.reveal ?? Motion.leave, value: session.wivynRightSidebarOpen)
            .animation(Motion.reveal ?? Motion.leave, value: inlineRightSidebar)
            .animation(Motion.reveal ?? Motion.leave, value: session.isViewingPersonalConversation)
            .frame(width: geometry.size.width, height: geometry.size.height, alignment: .leading)
          }
          .transition(.opacity)
        }
      case (.running, .mind): MindPage()
      case (.running, .schedule): SchedulePage(store: session.schedule)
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
    case (.running, .conversation):
      (session.isViewingPersonalConversation && session.wivynMindDrillIn)
        ? nil
        : (session.conversationIsEmpty ? .alive : nil)
    case (.running, .mind): nil
    case (.running, .schedule): nil
    case (.running, .featureMap): nil
    }
  }
}

/// Pins the root window's min/ideal/max layout bounds in O(1) so `NSHostingView.minSize()` / `maxSize()`
/// never recursively walks the entire SwiftUI view tree (including ScrollViews and TextKit 2 replies) on
/// every animation tick or state update.
private struct FixedWindowBoundsLayout: Layout {
  let minSize: CGSize
  let idealSize: CGSize

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let w = proposal.width.map { max(minSize.width, $0) } ?? idealSize.width
    let h = proposal.height.map { max(minSize.height, $0) } ?? idealSize.height
    return CGSize(
      width: w.isFinite ? w : 10_000,
      height: h.isFinite ? h : 10_000
    )
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let childProposal = ProposedViewSize(width: bounds.width, height: bounds.height)
    for subview in subviews {
      subview.place(at: bounds.origin, anchor: .topLeading, proposal: childProposal)
    }
  }
}
