import AppKit
import KubaiIcons
import SwiftUI
import WivynKit

/// Bottom-left owner dock: rests quietly at the foot of the sidebar and expands upward in place
/// to reveal Schedule, Mind, and Settings sections without crowding the workspace list.
struct SidebarOwnerDock: View {
  @Environment(Session.self) private var session
  @State private var expanded = UserDefaults.standard.bool(forKey: "dockExpanded")
  @State private var hovered = false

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
    expanded ? 16 : 21
  }

  var body: some View {
    VStack(spacing: 0) {
      if expanded {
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
            icon: .sliders,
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
            title: "工具与通道",
            icon: .wrench,
            shortcut: nil,
            selected: session.place == .settings && session.section == .mcp
          ) {
            collapseAndRun { session.openSettings(.mcp) }
          }
        }
        .padding(.horizontal, 6)
        .padding(.top, 6)
        .padding(.bottom, 6)
        .transition(.opacity.combined(with: .move(edge: .bottom)))

        Rectangle()
          .fill(Palette.lineSoft)
          .frame(height: 0.5)
          .padding(.horizontal, 10)
          .transition(.opacity)
      }

      Button {
        withAnimation(Motion.reveal ?? Motion.leave) {
          expanded.toggle()
        }
      } label: {
        HStack(spacing: 9) {
          ZStack {
            Circle()
              .fill(Palette.wisteriaSoft)
            Text(ownerInitial)
              .font(Typeface.italic(13))
              .foregroundStyle(Palette.wisteriaInk)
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
            .help(workingCount > 0 ? "\(workingCount) 个任务运行中" : "当前无运行中任务")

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
      .accessibilityIdentifier("sidebar.ownerDock")
      .accessibilityLabel(expanded ? "收起导航与设置菜单" : "展开导航与设置菜单")
    }
    .background(
      RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        .fill(expanded ? Palette.surface : Palette.paper.opacity(hovered ? 0.86 : 0.64))
    )
    .modifier(Haze(radius: cornerRadius, active: !expanded, instant: true, onHoverChange: { hovered = $0 }))
    .overlay(
      RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        .strokeBorder(expanded ? Palette.line2 : Palette.line, lineWidth: 0.5)
    )
    .shadow(color: Palette.shadow.opacity(expanded ? 0.09 : 0.03), radius: expanded ? 12 : 4, y: expanded ? 3 : 1)
    .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    .animation(Motion.reveal ?? Motion.leave, value: expanded)
  }

  private func collapseAndRun(_ action: () -> Void) {
    withAnimation(Motion.reveal ?? Motion.leave) {
      expanded = false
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
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .animation(Motion.hoverIn, value: hovered)
    .accessibilityLabel(title)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}
