import SwiftUI
import WivynKit

struct ScheduleDaySlot: Identifiable, Hashable {
  let id: String
  let date: Date
  let isToday: Bool
  var weekdayLabel: String { isToday ? "今" : SchedulePage.weekdayName(Calendar.current.component(.weekday, from: date)) }
  var dayNumber: String { String(Calendar.current.component(.day, from: date)) }
}

struct DayStripCell: View {
  let day: ScheduleDaySlot
  let selected: Bool
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      VStack(spacing: 3) {
        Text(day.weekdayLabel)
          .font(.system(size: Metrics.meta, weight: selected ? .medium : .regular))
          .foregroundStyle(selected ? Palette.wisteriaInk : Palette.ink3)
        Text(day.dayNumber)
          .font(Typeface.mono(Metrics.ui, weight: selected ? .semibold : .medium))
          .foregroundStyle(selected ? Palette.ink : Palette.ink2)
        Circle().fill(day.isToday ? Palette.wisteria : .clear).frame(width: 4, height: 4)
      }
      .frame(maxWidth: .infinity).padding(.vertical, 7)
      .background(selected ? Palette.wisteriaSoft : hovered ? Palette.hover : Palette.well, in: .rect(cornerRadius: Metrics.smallRadius))
      .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(selected ? Palette.wisteria.opacity(0.35) : Palette.lineSoft, lineWidth: 0.5))
      .contentShape(.rect)
    }
    .buttonStyle(Squish(small: true))
    .scrollSafeHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .animation(Motion.hoverOut, value: selected)
  }
}

struct TimelineEntryRow: View {
  let entry: ScheduleTimelineEntry
  let hasConflict: Bool
  let isDone: Bool
  let onToggleDone: () -> Void
  let onToggleLock: (TimeBlock) -> Void
  let onShift30: (TimeBlock) -> Void
  let onDeleteEvent: (ScheduleItem) -> Void
  @State private var hovered = false

  private var accentColor: Color {
    if hasConflict { return Palette.rose }
    if isDone { return Palette.moss }
    if case .block = entry { return Palette.wisteria }
    return Palette.fog
  }

  private var subtitle: String? {
    switch entry {
    case .event(let item):
      var parts: [String] = []
      if item.source == .eventkit { parts.append("Apple 日历") }
      if !item.location.isEmpty { parts.append(item.location) }
      return parts.isEmpty ? nil : parts.joined(separator: " · ")
    case .block(let block):
      return block.locked ? "已锁定时间块" : nil
    }
  }

  var body: some View {
    HStack(alignment: .center, spacing: 11) {
      Text(entry.timeRangeLabel).font(Typeface.mono(Metrics.meta)).foregroundStyle(isDone ? Palette.ink4 : Palette.ink3)
        .lineLimit(1)
        .frame(width: 98, alignment: .leading)
      Capsule().fill(accentColor).frame(width: 2.5, height: 22)
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 6) {
          Text(entry.title).font(.system(size: Metrics.ui, weight: .medium))
            .foregroundStyle(isDone ? Palette.ink3 : Palette.ink).strikethrough(isDone, color: Palette.ink4).lineLimit(2)
          if hasConflict { Tag(text: "冲突", tone: Palette.roseInk, ground: Palette.roseSoft) }
        }
        if let subtitle {
          Text(subtitle).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).lineLimit(1)
        }
      }
      Spacer(minLength: 8)
      HStack(spacing: 4) {
        if case .block(let block) = entry {
          Button { onToggleLock(block) } label: {
            WivynIcon(
              block.locked ? .lock : .lockOpen,
              size: 13,
              color: block.locked ? Palette.wisteriaInk : Palette.ink4,
              emphasized: block.locked,
              background: Palette.surface,
              trigger: block.locked
            )
            .frame(width: 24, height: 24).contentShape(.rect)
          }
          .buttonStyle(Squish(small: true))
          .opacity(block.locked || hovered ? 1 : 0).allowsHitTesting(block.locked || hovered)
          .help(block.locked ? "解锁时间块" : "锁定时间块")

          Button { onShift30(block) } label: {
            Text("+30m").font(Typeface.mono(Metrics.meta, weight: .medium)).foregroundStyle(Palette.ink2)
              .padding(.horizontal, 6).frame(height: 22).background(Palette.well, in: .rect(cornerRadius: 5))
              .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Palette.line, lineWidth: 0.5))
          }
          .buttonStyle(Squish(small: true))
          .opacity(hovered ? 1 : 0).allowsHitTesting(hovered)
          .help("顺延 30 分钟并级联调整后续未锁定时间块")
        } else if case .event(let item) = entry {
          Button { onDeleteEvent(item) } label: {
            WivynIcon(.trash, size: 13, color: Palette.ink4, background: Palette.surface)
              .frame(width: 24, height: 24).contentShape(.rect)
          }
          .buttonStyle(Squish(small: true))
          .opacity(hovered ? 1 : 0).allowsHitTesting(hovered)
          .help("删除日程")
        }
        Button(action: onToggleDone) {
          WivynIcon(
            isDone ? .circleCheck : .circle,
            size: 14.5,
            color: isDone ? Palette.moss : Palette.ink4,
            variant: isDone ? .solidTint : .outline,
            background: Palette.surface,
            trigger: isDone
          )
          .frame(width: 24, height: 24).contentShape(.rect)
        }
        .buttonStyle(Squish(small: true)).help(isDone ? "标为未完成" : "标为已完成")
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 10)
    .background(hovered ? Palette.hover.opacity(0.55) : .clear)
    .scrollSafeHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
  }
}

struct DeadlineItemRow: View {
  let item: ScheduleItem
  let onToggleDone: () -> Void
  let onDelete: () -> Void
  @State private var hovered = false

  private var isDone: Bool { item.status == .done }

  private var urgencyPill: (text: String, tone: Color, ground: Color) {
    guard let due = ScheduleDateCodec.parseISO(item.dueAt) else { return ("待定", Palette.ink3, Palette.well) }
    let hours = due.timeIntervalSinceNow / 3_600, cal = Calendar.current
    let stamp = "\(cal.component(.month, from: due))/\(cal.component(.day, from: due)) \(ScheduleDateCodec.localTimeString(due))"
    if hours < 0 { return ("已逾期 · \(stamp)", Palette.roseInk, Palette.roseSoft) }
    if hours <= 24 || item.priority == .urgent { return ("24h 内 · \(stamp)", Palette.roseInk, Palette.roseSoft) }
    if hours <= 72 || item.priority == .high { return ("临近 · \(stamp)", Palette.wisteriaInk, Palette.wisteriaSoft) }
    return (stamp, Palette.ink3, Palette.well)
  }

  var body: some View {
    let urgency = urgencyPill
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 10) {
        Button(action: onToggleDone) {
          WivynIcon(
            isDone ? .circleCheck : .circle,
            size: 14.5,
            color: isDone ? Palette.moss : Palette.ink4,
            variant: isDone ? .solidTint : .outline,
            background: Palette.surface,
            trigger: isDone
          )
        }
        .buttonStyle(Squish(small: true))
        Text(item.title).font(.system(size: Metrics.ui, weight: .medium))
          .foregroundStyle(isDone ? Palette.ink3 : Palette.ink).strikethrough(isDone, color: Palette.ink4).lineLimit(2)
        Spacer(minLength: 8)
        Tag(text: urgency.text, tone: urgency.tone, ground: urgency.ground)
        Button(action: onDelete) {
          WivynIcon(.trash, size: 13, color: Palette.ink4, background: Palette.surface)
            .frame(width: 22, height: 22).contentShape(.rect)
        }
        .buttonStyle(Squish(small: true))
        .opacity(hovered ? 1 : 0).allowsHitTesting(hovered)
        .help("删除")
      }
      if !item.checklist.isEmpty {
        VStack(alignment: .leading, spacing: 3) {
          ForEach(Array(item.checklist.enumerated()), id: \.offset) { _, step in
            HStack(alignment: .firstTextBaseline, spacing: 6) {
              Circle().fill(Palette.line2).frame(width: 4, height: 4)
              Text(step).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
            }
          }
        }
        .padding(.leading, 24)
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 10)
    .background(hovered ? Palette.hover.opacity(0.55) : .clear)
    .scrollSafeHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
  }
}

struct PendingTaskRow: View {
  let item: ScheduleItem
  let onToggleDone: () -> Void
  let onDelete: () -> Void
  @State private var hovered = false

  private var isDone: Bool { item.status == .done }

  var body: some View {
    HStack(spacing: 10) {
      Button(action: onToggleDone) {
        WivynIcon(
          isDone ? .circleCheck : .circle,
          size: 14.5,
          color: isDone ? Palette.moss : Palette.ink4,
          variant: isDone ? .solidTint : .outline,
          background: Palette.surface,
          trigger: isDone
        )
      }
      .buttonStyle(Squish(small: true))
      VStack(alignment: .leading, spacing: 2) {
        Text(item.title).font(.system(size: Metrics.ui))
          .foregroundStyle(isDone ? Palette.ink3 : Palette.ink).strikethrough(isDone, color: Palette.ink4).lineLimit(2)
        if !item.checklist.isEmpty {
          Text("含 \(item.checklist.count) 项子步骤").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
        }
      }
      Spacer(minLength: 8)
      if item.priority == .high || item.priority == .urgent {
        let style = SchedulePage.priorityStyle(item.priority)
        Tag(text: style.label, tone: style.ink, ground: style.ground)
      }
      Text("\(item.durationMinutes)m").font(Typeface.mono(Metrics.meta)).foregroundStyle(Palette.ink4)
      Button(action: onDelete) {
        WivynIcon(.trash, size: 13, color: Palette.ink4, background: Palette.surface)
          .frame(width: 22, height: 22).contentShape(.rect)
      }
      .buttonStyle(Squish(small: true))
      .opacity(hovered ? 1 : 0).allowsHitTesting(hovered)
      .help("删除")
    }
    .padding(.horizontal, 14).padding(.vertical, 9)
    .background(hovered ? Palette.hover.opacity(0.55) : .clear)
    .scrollSafeHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
  }
}
