import AppKit
import Observation
import SwiftUI
import WivynKit

/// Arc-inspired `Control + Tab` quick switcher for the 5 most recently used conversations plus Feature Map.
@MainActor @Observable
final class QuickSwitcherController {
  var isPresented = false
  var items: [QuickSwitchTarget] = []
  var selectedIndex = 0

  @ObservationIgnored private weak var session: Session?
  @ObservationIgnored private var eventMonitor: Any?
  @ObservationIgnored private var resignKeyObserver: NSObjectProtocol?
  @ObservationIgnored private var resignAppObserver: NSObjectProtocol?

  func attach(to session: Session) {
    self.session = session
    guard eventMonitor == nil else { return }

    eventMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .flagsChanged]) { [weak self] event in
      guard let self else { return event }
      let eventType = event.type
      let keyCode: UInt16 = eventType == .keyDown ? event.keyCode : 0
      let modifiers = event.modifierFlags
      let consumed = MainActor.assumeIsolated {
        self.handle(type: eventType, keyCode: keyCode, modifiers: modifiers)
      }
      return consumed ? nil : event
    }

    resignKeyObserver = NotificationCenter.default.addObserver(
      forName: NSWindow.didResignKeyNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.cancel() }
    }

    resignAppObserver = NotificationCenter.default.addObserver(
      forName: NSApplication.didResignActiveNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.cancel() }
    }
  }

  func detach() {
    if let eventMonitor {
      NSEvent.removeMonitor(eventMonitor)
      self.eventMonitor = nil
    }
    if let resignKeyObserver {
      NotificationCenter.default.removeObserver(resignKeyObserver)
      self.resignKeyObserver = nil
    }
    if let resignAppObserver {
      NotificationCenter.default.removeObserver(resignAppObserver)
      self.resignAppObserver = nil
    }
    cancel()
  }

  func select(index: Int) {
    guard items.indices.contains(index) else { return }
    selectedIndex = index
  }

  func confirm(index: Int? = nil) {
    guard isPresented else { return }
    let idx = index ?? selectedIndex
    let target = items.indices.contains(idx) ? items[idx] : nil
    isPresented = false
    items = []
    selectedIndex = 0
    if let target {
      session?.activateSwitchTarget(target)
    }
  }

  func cancel() {
    guard isPresented else { return }
    isPresented = false
    items = []
    selectedIndex = 0
  }

  private func canTrigger(for session: Session) -> Bool {
    guard case .running = session.phase else { return false }
    guard session.rewindSheet == nil, session.renaming == nil else { return false }
    guard let keyWindow = NSApp.keyWindow, !(keyWindow is NSPanel), keyWindow.attachedSheet == nil else {
      return false
    }
    return true
  }

  /// Returns `true` when the event is consumed by the quick switcher and should not reach the focused view.
  private func handle(type: NSEvent.EventType, keyCode: UInt16, modifiers: NSEvent.ModifierFlags) -> Bool {
    guard let session else { return false }

    if type == .flagsChanged {
      if isPresented && !modifiers.contains(.control) {
        confirm()
      }
      return false
    }

    guard type == .keyDown else { return false }
    let mods = modifiers.intersection([.control, .command, .option, .shift])

    if !isPresented {
      // Trigger on `Control + Tab` or `Control + Shift + Tab` (keyCode 48).
      guard keyCode == 48,
            mods.contains(.control),
            !mods.contains(.command),
            !mods.contains(.option),
            canTrigger(for: session) else {
        return false
      }
      let nextItems = session.quickSwitchItems()
      guard !nextItems.isEmpty else { return false }

      items = nextItems
      let currentIsFirst = session.currentSwitchTarget == nextItems.first
      if mods.contains(.shift) {
        selectedIndex = nextItems.count - 1
      } else {
        selectedIndex = (currentIsFirst && nextItems.count > 1) ? 1 : 0
      }
      isPresented = true
      return true
    }

    // Switcher is open: handle navigation, confirm, and cancel.
    switch keyCode {
    case 48: // Tab
      guard !items.isEmpty else { cancel(); return true }
      if mods.contains(.shift) {
        selectedIndex = (selectedIndex - 1 + items.count) % items.count
      } else {
        selectedIndex = (selectedIndex + 1) % items.count
      }
      return true
    case 124: // Right arrow
      guard !items.isEmpty else { return true }
      selectedIndex = (selectedIndex + 1) % items.count
      return true
    case 123: // Left arrow
      guard !items.isEmpty else { return true }
      selectedIndex = (selectedIndex - 1 + items.count) % items.count
      return true
    case 53: // Escape
      cancel()
      return true
    case 36, 76: // Return / Enter
      confirm()
      return true
    default:
      return false
    }
  }
}

/// Centered floating tray showing up to 5 recent conversations and Feature Map in Wivyn's native card style.
struct QuickSwitcherOverlay: View {
  @Environment(Session.self) private var session
  let controller: QuickSwitcherController
  @Namespace private var selectionNamespace

  var body: some View {
    if controller.isPresented, !controller.items.isEmpty {
      ZStack {
        // Subtle scrim that dismisses on outside click without stealing focus.
        Palette.shadow.opacity(0.08)
          .ignoresSafeArea()
          .contentShape(.rect)
          .onTapGesture { controller.cancel() }

        VStack(spacing: 10) {
          HStack(spacing: 8) {
            ForEach(Array(controller.items.enumerated()), id: \.element) { index, target in
              QuickSwitchCard(
                target: target,
                selected: index == controller.selectedIndex,
                isCurrent: target == session.currentSwitchTarget,
                selectionNamespace: selectionNamespace
              )
              .onHover { hovering in
                if hovering {
                  controller.select(index: index)
                }
              }
              .onTapGesture {
                controller.confirm(index: index)
              }
            }
          }
          .padding(10)
          .background(Palette.paper, in: .rect(cornerRadius: 18))
          .overlay(
            RoundedRectangle(cornerRadius: 18)
              .strokeBorder(Palette.line, lineWidth: 0.75)
          )
          .shadow(color: Palette.shadow.opacity(0.14), radius: 28, y: 12)
          .shadow(color: Palette.shadow.opacity(0.06), radius: 6, y: 2)

          Text("Tab 切换 · 鼠标选定 · 松开 ⌃ 跳转 · Esc 取消")
            .font(Typeface.ui(Metrics.meta))
            .foregroundStyle(Palette.ink3)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(Palette.paper.opacity(0.92), in: .capsule)
            .overlay(Capsule().strokeBorder(Palette.lineSoft, lineWidth: 0.5))
            .shadow(color: Palette.shadow.opacity(0.06), radius: 8, y: 2)
        }
        .padding(.horizontal, 28)
        .transition(.opacity.combined(with: .scale(scale: 0.97)))
      }
      .hoverModalScope(true)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .animation(Motion.leave, value: controller.isPresented)
      .animation(Motion.ahead, value: controller.selectedIndex)
      .accessibilityIdentifier("quickSwitcher.overlay")
    }
  }
}

private struct QuickSwitchCard: View {
  @Environment(Session.self) private var session
  let target: QuickSwitchTarget
  let selected: Bool
  let isCurrent: Bool
  let selectionNamespace: Namespace.ID

  var body: some View {
    cardContent
      .padding(11)
      .frame(minWidth: 122, idealWidth: 152, maxWidth: 162, minHeight: 104, maxHeight: 104, alignment: .topLeading)
      .background {
        ZStack {
          RoundedRectangle(cornerRadius: 12)
            .fill(Palette.well.opacity(0.5))
            .overlay(
              RoundedRectangle(cornerRadius: 12)
                .strokeBorder(Palette.lineSoft, lineWidth: 0.5)
            )
          if selected {
            RoundedRectangle(cornerRadius: 12)
              .fill(Palette.wisteriaSoft.opacity(0.85))
              .overlay(
                RoundedRectangle(cornerRadius: 12)
                  .strokeBorder(Palette.wisteria, lineWidth: 1.5)
              )
              .matchedGeometryEffect(id: "quickSwitchSelection", in: selectionNamespace)
          }
        }
      }
      .contentShape(.rect(cornerRadius: 12))
  }

  @ViewBuilder
  private var cardContent: some View {
    switch target {
    case .conversation(let id):
      if let conv = session.conversations.first(where: { $0.conversationId == id }) {
        conversationCard(conv)
      }
    case .featureMap:
      featureMapCard
    }
  }

  private func conversationCard(_ conv: ConversationMetadata) -> some View {
    let working = session.isConversationWorking(conv.conversationId)
    let finished = session.finished.contains(conv.conversationId)
    let projectName = conv.project.map { URL(fileURLWithPath: $0.cwd).lastPathComponent }

    return VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        if let projectName, !projectName.isEmpty {
          projectMonogram(projectName)
          Text(projectName)
            .font(Typeface.ui(Metrics.meta, weight: .medium))
            .foregroundStyle(selected ? Palette.ink2 : Palette.ink3)
            .lineLimit(1)
        } else {
          Image(systemName: "bubble.left")
            .font(Typeface.ui(10, weight: .medium))
            .foregroundStyle(Palette.ink3)
          Text("Wivyn")
            .font(Typeface.ui(Metrics.meta, weight: .medium))
            .foregroundStyle(selected ? Palette.ink2 : Palette.ink3)
            .lineLimit(1)
        }

        Spacer(minLength: 4)

        if working || finished {
          SidebarWorkIndicator(open: !working)
        } else {
          Text(RelativeTime.short(conv.updatedAt))
            .font(Typeface.ui(10))
            .foregroundStyle(Palette.ink4)
            .lineLimit(1)
        }
      }

      Text(conv.title.isEmpty ? "未命名对话" : conv.title)
        .font(Typeface.ui(Metrics.ui - 0.5, weight: selected ? .semibold : .medium))
        .foregroundStyle(selected ? Palette.ink : Palette.inkBody)
        .lineLimit(2)
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)

      Spacer(minLength: 0)

      HStack(spacing: 5) {
        if let branch = conv.project?.branch, !branch.isEmpty {
          Text(branch)
            .font(Typeface.ui(10, design: .monospaced))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
            .padding(.horizontal, 5)
            .padding(.vertical, 1.5)
            .background(Palette.paper.opacity(selected ? 0.85 : 0.6), in: .rect(cornerRadius: 4))
        }
        Spacer(minLength: 0)
        if isCurrent {
          Text("当前")
            .font(Typeface.ui(10, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
        }
      }
    }
  }

  private var featureMapCard: some View {
    let cwd = session.activeProjectCwd
    let projectName = cwd.map { URL(fileURLWithPath: $0).lastPathComponent } ?? "项目"
    let hasMap = cwd.map { session.featureMap.hasMap(for: $0) } ?? false

    return VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        ZStack {
          RoundedRectangle(cornerRadius: 4.5)
            .fill(Palette.wisteriaSoft)
          Image(systemName: "map.fill")
            .font(Typeface.ui(9.5, weight: .semibold))
            .foregroundStyle(Palette.wisteriaInk)
        }
        .frame(width: 17, height: 17)

        Text("Feature Map")
          .font(Typeface.ui(Metrics.meta, weight: .semibold))
          .foregroundStyle(Palette.wisteriaInk)
          .lineLimit(1)

        Spacer(minLength: 4)

        if hasMap {
          Circle()
            .fill(Palette.wisteria)
            .frame(width: 5.5, height: 5.5)
        }
      }

      Text(projectName)
        .font(Typeface.ui(Metrics.ui - 0.5, weight: selected ? .semibold : .medium))
        .foregroundStyle(selected ? Palette.ink : Palette.inkBody)
        .lineLimit(1)

      Text(hasMap ? "界面解剖图鉴" : "查看或生成图鉴")
        .font(Typeface.ui(Metrics.meta))
        .foregroundStyle(Palette.ink3)
        .lineLimit(1)

      Spacer(minLength: 0)

      HStack(spacing: 4) {
        Text("⇧⌘F")
          .font(Typeface.ui(10, weight: .medium, design: .rounded))
          .foregroundStyle(Palette.ink3)
          .padding(.horizontal, 5)
          .padding(.vertical, 1.5)
          .background(Palette.paper.opacity(selected ? 0.85 : 0.6), in: .rect(cornerRadius: 4))
        Spacer(minLength: 0)
        if isCurrent {
          Text("当前")
            .font(Typeface.ui(10, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
        }
      }
    }
  }

  private func projectMonogram(_ name: String) -> some View {
    let initial = String(name.prefix(1)).uppercased()
    let accent = Self.projectTint(for: name)
    return Text(initial)
      .font(Typeface.ui(9.5, weight: .semibold))
      .foregroundStyle(accent)
      .frame(width: 17, height: 17)
      .background(accent.opacity(0.14), in: .rect(cornerRadius: 4.5))
  }

  private static func projectTint(for name: String) -> Color {
    let swatches: [Color] = [
      Palette.wisteriaInk,
      Palette.moss,
      Palette.fog,
      Palette.roseInk,
    ]
    let hash = name.unicodeScalars.reduce(0) { ($0 &* 31) &+ Int($1.value) }
    return swatches[abs(hash) % swatches.count]
  }
}
