import SwiftUI
import WivynKit

struct SidebarScheduleRowModel: Identifiable {
  let id: String
  let time: String
  let title: String
  let subtitle: String?
  let done: Bool
  let toggle: () -> Void
}

struct SidebarScheduleRow: View {
  @Environment(\.colorScheme) private var colorScheme
  let row: SidebarScheduleRowModel
  let isNext: Bool
  @State private var hovered = false

  private var isDark: Bool { colorScheme == .dark }

  var body: some View {
    HStack(alignment: .top, spacing: 8) {
      Button {
        withAnimation(Motion.reveal ?? Motion.leave) { row.toggle() }
      } label: {
        WivynIcon(
          row.done ? .circleCheck : .circle,
          size: 14,
          color: row.done ? Palette.moss : (isNext ? Palette.wisteria : (hovered ? Palette.ink2 : Palette.ink4)),
          variant: row.done ? .solidTint : .outline,
          background: isNext ? (isDark ? Palette.surface : Palette.well) : Palette.paper,
          active: hovered,
          trigger: row.done
        )
        .padding(.top, 1)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(row.done ? "标为未完成" : "标为已完成")

      VStack(alignment: .leading, spacing: 2) {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Text(row.time)
            .font(Typeface.mono(10.5))
            .foregroundStyle(row.done ? Palette.ink4 : Palette.wisteriaInk)
          if isNext {
            Text("接下来")
              .font(Typeface.ui(10, weight: .medium))
              .foregroundStyle(Palette.wisteriaInk)
          }
        }

        Text(row.title)
          .font(Typeface.ui(Metrics.ui, weight: isNext ? .medium : .regular))
          .foregroundStyle(row.done ? Palette.ink4 : Palette.ink)
          .strikethrough(row.done)
          .lineSpacing(2)
          .fixedSize(horizontal: false, vertical: true)

        if let subtitle = row.subtitle {
          Text(subtitle)
            .font(Typeface.ui(10.5))
            .foregroundStyle(Palette.ink4)
            .lineLimit(1)
        }
      }

      Spacer(minLength: 0)
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 7)
    .background(
      RoundedRectangle(cornerRadius: 9, style: .continuous)
        .fill(isNext ? (isDark ? Palette.surface : Palette.well) : .clear)
    )
    .overlay(
      RoundedRectangle(cornerRadius: 9, style: .continuous)
        .strokeBorder(isNext ? (isDark ? Palette.line : Palette.lineSoft) : .clear, lineWidth: 0.5)
    )
    .onHover { hovered = $0 }
  }
}

struct MiniMoodStrand: View {
  @Environment(\.colorScheme) private var colorScheme
  let days: [MindDay]
  let action: () -> Void
  @State private var hovered = false

  private var isDark: Bool { colorScheme == .dark }

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8) {
        if days.isEmpty {
          Text("脉络尚未起笔")
            .font(Typeface.ui(10.5))
            .foregroundStyle(Palette.ink4)
          Spacer(minLength: 4)
        } else {
          ZStack {
            Rectangle()
              .fill(isDark ? Palette.line2 : Palette.line)
              .frame(height: 0.75)

            HStack(spacing: 0) {
              ForEach(Array(days.enumerated()), id: \.offset) { idx, day in
                bead(for: day.tone)
                if idx < days.count - 1 {
                  Spacer(minLength: 4)
                }
              }
            }
          }
          .frame(height: 12)
        }

        WivynIcon(
          .chevronRight,
          size: 11,
          color: hovered ? Palette.wisteriaInk : Palette.ink4,
          background: isDark ? Palette.surface : Palette.well,
          active: hovered
        )
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 6)
      .background(
        RoundedRectangle(cornerRadius: 8, style: .continuous)
          .fill(
            isDark
              ? (hovered ? Palette.hover : Palette.surface)
              : (hovered ? Palette.well : Palette.well.opacity(0.55))
          )
      )
      .overlay(
        RoundedRectangle(cornerRadius: 8, style: .continuous)
          .strokeBorder(
            hovered ? Palette.petal.opacity(0.4) : (isDark ? Palette.line : Palette.lineSoft),
            lineWidth: 0.5
          )
      )
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
    .animation(Motion.hoverIn, value: hovered)
    .help(days.isEmpty ? "展开心智脉络" : "近 \(days.count) 日心境脉络 · 点击展开")
  }

  @ViewBuilder private func bead(for tone: MindDay.Tone) -> some View {
    switch tone {
    case .bright:
      Circle()
        .fill(Palette.wisteria)
        .frame(width: 6, height: 6)
    case .even:
      Circle()
        .fill(Palette.ink3)
        .frame(width: 4.5, height: 4.5)
    case .low:
      Circle()
        .fill(Palette.paper)
        .frame(width: 6, height: 6)
        .overlay(Circle().strokeBorder(Palette.fog, lineWidth: 1.25))
    }
  }
}

struct SidebarSectionHeader: View {
  let title: String
  var trailing: String?
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    HStack(spacing: 4) {
      Text(title)
        .font(Typeface.label(Metrics.meta))
        .tracking(0.8)
        .foregroundStyle(Palette.ink3)
      Spacer(minLength: 4)
      Button(action: action) {
        HStack(spacing: 3) {
          if let trailing {
            Text(trailing)
              .font(Typeface.ui(10.5))
          }
          WivynIcon(
            .chevronRight,
            size: 10.5,
            color: hovered ? Palette.wisteriaInk : Palette.ink4,
            background: Palette.paper,
            active: hovered
          )
        }
        .foregroundStyle(hovered ? Palette.wisteriaInk : Palette.ink4)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .onHover { hovered = $0 }
      .animation(Motion.hoverIn, value: hovered)
    }
  }
}

struct SidebarConcernRow: View {
  let concern: ConcernView
  let onRelease: () -> Void
  @State private var hovered = false

  var body: some View {
    HStack(alignment: .top, spacing: 7) {
      Circle()
        .fill(Palette.petal)
        .frame(width: 4.5, height: 4.5)
        .padding(.top, 5.5)

      VStack(alignment: .leading, spacing: 2) {
        Text(concern.summary)
          .font(Typeface.ui(Metrics.meta))
          .foregroundStyle(Palette.ink2)
          .lineLimit(2)
          .lineSpacing(2)

        if hovered {
          Button("已释怀", action: onRelease)
            .buttonStyle(.plain)
            .font(Typeface.ui(10, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
            .transition(.opacity)
        }
      }

      Spacer(minLength: 0)
    }
    .onHover { hovered = $0 }
    .animation(Motion.hoverIn, value: hovered)
  }
}

struct SidebarMemoryRow: View {
  @Environment(\.colorScheme) private var colorScheme
  let title: String
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 7) {
        Rectangle()
          .fill(hovered ? Palette.wisteria : Palette.petal)
          .frame(width: 4, height: 4)
          .rotationEffect(.degrees(45))

        Text(title)
          .font(Typeface.ui(Metrics.meta))
          .foregroundStyle(hovered ? Palette.ink : Palette.ink2)
          .lineLimit(1)

        Spacer(minLength: 4)

        if hovered {
          WivynIcon(
            .chevronRight,
            size: 10.5,
            color: Palette.wisteriaInk,
            background: colorScheme == .dark ? Palette.hover : Palette.well,
            active: hovered
          )
          .transition(.opacity)
        }
      }
      .padding(.horizontal, 6)
      .padding(.vertical, 5)
      .background(
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .fill(hovered ? (colorScheme == .dark ? Palette.hover : Palette.well) : .clear)
      )
      .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
    .animation(Motion.hoverIn, value: hovered)
  }
}

struct SidebarMindFooter: View {
  let changesCount: Int
  let hasAlarms: Bool
  let onOpenPrune: () -> Void
  let onOpenAll: () -> Void
  @State private var hoveredPrune = false
  @State private var hoveredAll = false

  var body: some View {
    HStack(spacing: 8) {
      Button(action: onOpenPrune) {
        HStack(spacing: 4) {
          WivynIcon(
            .scissors,
            size: 12,
            color: hoveredPrune ? Palette.wisteriaInk : Palette.ink4,
            emphasized: hoveredPrune,
            background: Palette.paper,
            active: hoveredPrune
          )
          Text(changesCount > 0 ? "修枝 · \(changesCount) 条变更" : "修枝")
            .font(Typeface.ui(10.5))
          if hasAlarms {
            Circle()
              .fill(Palette.rose)
              .frame(width: 4.5, height: 4.5)
          }
        }
        .foregroundStyle(hoveredPrune ? Palette.wisteriaInk : Palette.ink4)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .onHover { hoveredPrune = $0 }
      .accessibilityIdentifier("rightSidebar.prune")

      Spacer(minLength: 4)

      Button(action: onOpenAll) {
        HStack(spacing: 3) {
          Text("完整心智")
            .font(Typeface.ui(10.5, weight: .medium))
          WivynIcon(
            .arrowUpRight,
            size: 11.5,
            color: hoveredAll ? Palette.wisteriaInk : Palette.ink3,
            background: Palette.paper,
            active: hoveredAll
          )
        }
        .foregroundStyle(hoveredAll ? Palette.wisteriaInk : Palette.ink3)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .onHover { hoveredAll = $0 }
      .accessibilityIdentifier("rightSidebar.fullMind")
    }
    .padding(.top, 4)
    .animation(Motion.hoverIn, value: hoveredPrune)
    .animation(Motion.hoverIn, value: hoveredAll)
  }
}
