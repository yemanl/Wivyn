import AppKit
import KubaiIcons
import SwiftUI
import WivynKit

/// Bottom-left unified owner dock: rests quietly as an opaque pill at the foot of the sidebar and grows
/// upward in place as one cohesive card (`cornerRadius: 21 → 14`) over the list bottom (never compressing
/// the project list at 720×480, never bleeding underlying list text through a translucent backdrop, and
/// clipping the upper menu compartment strictly above the opaque footer so text never collides).
struct SidebarOwnerDock: View {
  @Environment(Session.self) private var session
  @Environment(\.sidebarInteractive) private var sidebarInteractive
  @State private var hovered = false
  @State private var menuHeight: CGFloat = 196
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

  private var mindNote: String? {
    guard session.mind.loaded else { return nil }
    return switch session.mind.state {
    case .awake: nil
    case .sleeping: "睡着了"
    case .exploring: "探索中"
    }
  }

  private var cornerRadius: CGFloat {
    expanded ? 14 : 21
  }

  private var cardFill: Color {
    expanded ? Palette.surface : Palette.paper
  }

  var body: some View {
    VStack(spacing: 0) {
      // Upper menu compartment clipped strictly above the opaque footer (`alignment: .bottom`) so rows
      // glide symmetrically up out of the divider on expand and tuck cleanly back down on collapse.
      VStack(spacing: 0) {
        VStack(spacing: 2) {
          DockMenuRow(
            title: "日程",
            icon: .calendarDays,
            shortcut: "⇧⌘T",
            selected: session.place == .schedule,
            interactive: expanded && sidebarInteractive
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
            wakeBeacon: session.hasUnseenWakeBeacon && mindNote == nil,
            interactive: expanded && sidebarInteractive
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
            selected: session.place == .settings && session.section == .general,
            interactive: expanded && sidebarInteractive
          ) {
            collapseAndRun { session.openSettings(.general) }
          }
          .accessibilityIdentifier("sidebar.settings")

          DockMenuRow(
            title: "外观",
            icon: .sunMoon,
            shortcut: nil,
            selected: session.place == .settings && session.section == .appearance,
            interactive: expanded && sidebarInteractive
          ) {
            collapseAndRun { session.openSettings(.appearance) }
          }

          DockMenuRow(
            title: "模型",
            icon: .cpu,
            shortcut: nil,
            selected: session.place == .settings && session.section == .models,
            interactive: expanded && sidebarInteractive
          ) {
            collapseAndRun { session.openSettings(.models) }
          }

          DockMenuRow(
            title: "MCP 工具",
            icon: .waypoints,
            shortcut: nil,
            selected: session.place == .settings && session.section == .mcp,
            interactive: expanded && sidebarInteractive
          ) {
            collapseAndRun { session.openSettings(.mcp) }
          }
        }
        .padding(6)

        Rectangle()
          .fill(Palette.lineSoft)
          .frame(height: 0.5)
          .padding(.horizontal, 10)
      }
      .fixedSize(horizontal: false, vertical: true)
      .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { _, h in
        if h > 1 { menuHeight = h }
      }
      .opacity(expanded ? 1 : 0)
      .modifier(
        DisclosureClipHeight(
          fraction: expanded ? 1 : 0,
          span: menuHeight,
          settledOpen: false,
          alignment: .bottom
        )
      )
      .allowsHitTesting(expanded)
      .accessibilityHidden(!expanded)

      Button {
        withAnimation(Motion.disclosure ?? Motion.leave) {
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
      .modifier(Haze(radius: cornerRadius, active: !expanded && sidebarInteractive, instant: true, onHoverChange: { hovered = $0 }))
      .background(cardFill)
      .focusable(sidebarInteractive)
      .focused($focused)
      .focusEffectDisabled()
      .zIndex(1)
      .accessibilityIdentifier("sidebar.ownerDock")
      .accessibilityLabel(expanded ? "收起导航与设置菜单" : "展开导航与设置菜单")
    }
    .background(cardFill)
    .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        .strokeBorder(expanded ? Palette.line2 : Palette.line, lineWidth: 0.5)
    )
    .sidebarFocusRing(focused, radius: cornerRadius)
    .shadow(color: Palette.shadow.opacity(expanded ? 0.13 : 0.04), radius: expanded ? 14 : 4, y: expanded ? 4 : 1)
    .animation(Motion.disclosure ?? Motion.leave, value: expanded)
  }

  private func collapseAndRun(_ action: () -> Void) {
    withAnimation(Motion.disclosure ?? Motion.leave) {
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
  var interactive = true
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
      .modifier(Haze(radius: 8, active: !selected && interactive, instant: true, onHoverChange: { hovered = $0 }))
      .sidebarFocusRing(focused, radius: 8)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .focusable(interactive)
    .focused($focused)
    .focusEffectDisabled()
    .animation(Motion.hoverIn, value: hovered)
    .accessibilityLabel(title)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}
