import AppKit
import KubaiIcons
import SwiftUI
import WivynKit

/// Bottom-left owner dock footer pill: rests quietly at the foot of the sidebar with constant height
/// and opens a bottom-anchored floating overlay menu above itself (`SidebarOwnerDockOverlay`) so
/// expanding never collides with footer text or compresses the project list at minimum window height.
struct SidebarOwnerDock: View {
  @Environment(Session.self) private var session
  @Environment(\.sidebarInteractive) private var sidebarInteractive
  @State private var hovered = false
  @FocusState private var focused: Bool

  private var expanded: Bool { session.ownerDockExpanded }

  private var ownerName: String {
    let raw = NSUserName().trimmingCharacters(in: .whitespacesAndNewlines)
    return raw.isEmpty ? "owner" : raw
  }

  private var ownerInitial: String {
    String(ownerName.prefix(1)).uppercased()
  }

  private var versionText: String {
    (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.3.3"
  }

  private var workingCount: Int {
    session.workingConversations.count
  }

  private let cornerRadius: CGFloat = 21

  var body: some View {
    Button {
      withAnimation(Motion.reveal ?? Motion.leave) {
        session.ownerDockExpanded.toggle()
      }
    } label: {
      HStack(spacing: 9) {
        ZStack {
          Circle()
            .fill(Palette.wisteriaSoft)
          Initial(letter: ownerInitial, font: Typeface.italicFont(13))
            .fill(Palette.wisteriaInk)
        }
        .frame(width: 28, height: 28)
        .overlay(Circle().strokeBorder(Palette.petal.opacity(0.42), lineWidth: 0.5))

        VStack(alignment: .leading, spacing: 1) {
          Text(ownerName)
            .font(Typeface.ui(Metrics.ui, weight: .medium))
            .foregroundStyle(Palette.ink)
            .lineLimit(1)

          Text(versionText)
            .font(Typeface.ui(10, design: .rounded))
            .foregroundStyle(Palette.ink4)
            .lineLimit(1)
        }

        Spacer(minLength: 4)

        HStack(spacing: 5) {
          HStack(spacing: 4) {
            Circle()
              .fill(workingCount > 0 ? Palette.wisteria : Palette.ink4.opacity(0.55))
              .frame(width: 5.5, height: 5.5)
            Text("\(workingCount)")
              .font(Typeface.ui(10.5, weight: .medium, design: .rounded))
              .foregroundStyle(workingCount > 0 ? Palette.ink2 : Palette.ink3)
          }
          .padding(.horizontal, 8)
          .frame(height: 22)
          .background(Capsule().fill(Palette.well))
          .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 0.5))
          .scrollSafeHelp(workingCount > 0 ? "\(workingCount) 个任务运行中" : "当前无运行中任务")

          ZStack(alignment: .topTrailing) {
            WivynIcon(
              expanded ? .chevronDown : .settings,
              size: expanded ? 12 : 12.5,
              color: expanded ? Palette.wisteriaInk : (hovered ? Palette.ink2 : Palette.ink3),
              emphasized: expanded,
              background: expanded ? Palette.wisteriaSoft : Palette.well,
              active: hovered,
              trigger: expanded
            )
            .frame(width: 22, height: 22)
            .background(Circle().fill(expanded ? Palette.wisteriaSoft : Palette.well))
            .overlay(
              Circle().strokeBorder(
                expanded ? Palette.petal.opacity(0.45) : Palette.line,
                lineWidth: 0.5
              )
            )
            if session.hasUnseenWakeBeacon && !expanded {
              Circle()
                .fill(CircadianOptics.pearlBeacon)
                .frame(width: 5.5, height: 5.5)
                .offset(x: 1, y: -1)
            }
          }
        }
      }
      .padding(.leading, 7)
      .padding(.trailing, 8)
      .padding(.vertical, 7)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .focusable(sidebarInteractive)
    .focused($focused)
    .focusEffectDisabled()
    .background(
      RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        .fill(expanded ? Palette.surface : Palette.paper.opacity(hovered ? 0.86 : 0.64))
    )
    .modifier(Haze(radius: cornerRadius, active: !expanded && sidebarInteractive, instant: true, onHoverChange: { hovered = $0 }))
    .overlay(
      RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        .strokeBorder(expanded ? Palette.line2 : Palette.line, lineWidth: 0.5)
    )
    .sidebarFocusRing(focused, radius: cornerRadius)
    .shadow(color: Palette.shadow.opacity(expanded ? 0.08 : 0.03), radius: expanded ? 8 : 4, y: expanded ? 2 : 1)
    .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    .accessibilityIdentifier("sidebar.ownerDock")
    .accessibilityLabel(expanded ? "收起导航与设置菜单" : "展开导航与设置菜单")
  }
}

/// Bottom-anchored floating overlay menu above `SidebarOwnerDock`, isolated in its own hover modal scope
/// so it never collides with footer copy, never crushes the project list, and dismisses cleanly on outside click or Esc.
struct SidebarOwnerDockOverlay: View {
  @Environment(Session.self) private var session

  private var mindNote: String? {
    guard session.mind.loaded else { return nil }
    return switch session.mind.state {
    case .awake: nil
    case .sleeping: "睡着了"
    case .exploring: "探索中"
    }
  }

  var body: some View {
    ZStack(alignment: .bottom) {
      Color.clear
        .contentShape(.rect)
        .onTapGesture { dismiss() }
        .padding(.bottom, 56)

      VStack(spacing: 2) {
        DockMenuRow(
          title: "日程",
          icon: .calendarDays,
          shortcut: "⇧⌘T",
          selected: session.place == .schedule
        ) {
          collapseAndRun { session.openSchedule() }
        }
        .accessibilityIdentifier("sidebar.schedule")

        DockMenuRow(
          title: "心智",
          icon: .orbit,
          shortcut: "⇧⌘M",
          selected: session.place == .mind,
          note: mindNote,
          wakeBeacon: session.hasUnseenWakeBeacon && mindNote == nil
        ) {
          collapseAndRun { session.openMind() }
        }
        .accessibilityIdentifier("sidebar.mind")

        Rectangle()
          .fill(Palette.lineSoft)
          .frame(height: 0.5)
          .padding(.horizontal, 6)
          .padding(.vertical, 3)

        DockMenuRow(
          title: "通用",
          icon: .settings,
          shortcut: "⌘,",
          selected: session.place == .settings && session.section == .general
        ) {
          collapseAndRun { session.openSettings(.general) }
        }
        .accessibilityIdentifier("sidebar.settings")

        DockMenuRow(
          title: "外观",
          icon: .sunMoon,
          shortcut: nil,
          selected: session.place == .settings && session.section == .appearance
        ) {
          collapseAndRun { session.openSettings(.appearance) }
        }

        DockMenuRow(
          title: "模型",
          icon: .cpu,
          shortcut: nil,
          selected: session.place == .settings && session.section == .models
        ) {
          collapseAndRun { session.openSettings(.models) }
        }

        DockMenuRow(
          title: "MCP 工具",
          icon: .waypoints,
          shortcut: nil,
          selected: session.place == .settings && session.section == .mcp
        ) {
          collapseAndRun { session.openSettings(.mcp) }
        }
      }
      .padding(6)
      .background(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .fill(Palette.surface)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder(Palette.line2, lineWidth: 0.5)
      )
      .shadow(color: Palette.shadow.opacity(0.14), radius: 16, y: 4)
      .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
      .padding(.horizontal, Metrics.sidebarInset)
      .padding(.bottom, 60)
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("sidebar.ownerDockMenu")
      .transition(.mist(blur: 3, scale: 0.98, y: 6))
    }
    .background {
      if !session.windowSheet.isPresented {
        Button("") { dismiss() }
          .keyboardShortcut(.cancelAction)
          .opacity(0)
          .frame(width: 0, height: 0)
          .accessibilityHidden(true)
      }
    }
    .hoverModalScope(true)
  }

  private func dismiss() {
    withAnimation(Motion.leave) {
      session.ownerDockExpanded = false
    }
  }

  private func collapseAndRun(_ action: () -> Void) {
    withAnimation(Motion.leave) {
      session.ownerDockExpanded = false
    }
    action()
  }
}

private struct DockMenuRow: View {
  let title: String
  let icon: KubaiLineName
  let shortcut: String?
  var selected = false
  var note: String? = nil
  var wakeBeacon = false
  let action: () -> Void
  @State private var hovered = false
  @FocusState private var focused: Bool

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8) {
        WivynIcon(
          icon,
          size: 14,
          color: wakeBeacon
            ? CircadianOptics.pearlBeacon
            : (selected ? Palette.wisteriaInk : (hovered ? Palette.wisteria : Palette.ink2)),
          emphasized: selected || hovered,
          background: selected ? Palette.select : Palette.surface,
          active: hovered
        )
        .frame(width: 18)

        Text(title)
          .font(Typeface.ui(Metrics.ui, weight: selected ? .medium : .regular))
          .foregroundStyle(Palette.ink)

        Spacer(minLength: 4)

        if let shortcut, hovered {
          Keycap(text: shortcut)
            .transition(.opacity)
        } else if wakeBeacon {
          SidebarWakeBeacon()
            .transition(.mist(blur: 4, scale: 0.6))
        } else if let note {
          Text(note)
            .font(Typeface.ui(Metrics.meta))
            .foregroundStyle(Palette.ink4)
            .transition(.mist(blur: 3))
        }
      }
      .padding(.horizontal, 8)
      .frame(height: Metrics.sidebarRow)
      .background(
        RoundedRectangle(cornerRadius: 8, style: .continuous)
          .fill(selected ? Palette.select : .clear)
      )
      .modifier(Haze(radius: 8, active: !selected, instant: true, onHoverChange: { hovered = $0 }))
      .sidebarFocusRing(focused, radius: 8)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .focused($focused)
    .focusEffectDisabled()
    .animation(Motion.hoverIn, value: hovered)
    .accessibilityLabel(title)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}
