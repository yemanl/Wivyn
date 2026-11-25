import SwiftUI
import WivynKit

/// 日程: calm editorial workspace for the owner's day — 7-day strip, quick capture, chronological timeline of fixed
/// events and time blocks, approaching deadlines, and pending tasks.
struct SchedulePage: View {
  let store: ScheduleStore

  @State private var captureTitle = ""
  @State private var captureKind: ScheduleItemKind = .task
  @State private var capturePriority: SchedulePriority = .normal
  @FocusState private var captureFocused: Bool

  private var todayString: String { ScheduleDateCodec.localDateString(from: Date()) }

  private var weekDays: [ScheduleDaySlot] {
    let cal = Calendar.current, start = cal.startOfDay(for: Date())
    return (0..<7).compactMap { offset in
      cal.date(byAdding: .day, value: offset, to: start).map {
        ScheduleDaySlot(id: ScheduleDateCodec.localDateString(from: $0, calendar: cal), date: $0, isToday: offset == 0)
      }
    }
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 20) {
        headerSection
        quickCaptureBar
        statusBanners
        timelineSection
        backlogSection
      }
      .frame(maxWidth: Metrics.column, alignment: .leading)
      .padding(.horizontal, 32).padding(.top, 20).padding(.bottom, 48)
      .frame(maxWidth: .infinity)
    }
    .scrollIndicators(.never)
    .background(Palette.paper)
    .accessibilityIdentifier("schedule.page")
    .onAppear { store.load() }
  }

  // MARK: Header & 7-day strip

  private var headerSection: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(alignment: .firstTextBaseline, spacing: 12) {
        VStack(alignment: .leading, spacing: 3) {
          HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("日程").font(Typeface.greeting(20)).tracking(0.6).foregroundStyle(Palette.ink)
            Text(selectedDateCaption).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
          }
          if let lastSync = store.eventKit.lastSyncAt {
            Text("日历上次同步于 \(ScheduleDateCodec.localTimeString(lastSync))")
              .font(Typeface.ui(Metrics.meta)).foregroundStyle(Palette.ink4)
          }
        }
        Spacer(minLength: 8)
        HStack(spacing: 8) {
          eventKitStatusPill
          Button { store.syncCalendar() } label: {
            HStack(spacing: 5) {
              if store.eventKit.isSyncing { Spinner(size: 10) }
              else { Image(systemName: "arrow.triangle.2.circlepath").font(Typeface.icon(Metrics.meta, weight: .medium)) }
              Text("同步日历")
            }
          }
          .buttonStyle(QuietButton())
          .disabled(store.eventKit.isSyncing)
          .accessibilityIdentifier("schedule.syncCalendar")

          Button { store.planDay(apply: true) } label: {
            HStack(spacing: 5) {
              if store.planning { Spinner(size: 10) }
              else { Image(systemName: "sparkles").font(Typeface.icon(Metrics.meta, weight: .medium)) }
              Text("自动排程")
            }
          }
          .buttonStyle(PrimaryButton())
          .disabled(store.planning)
          .accessibilityIdentifier("schedule.planDay")
        }
      }

      HStack(spacing: 6) {
        ForEach(weekDays) { day in
          DayStripCell(day: day, selected: store.selectedDate == day.id) { store.selectDate(day.id) }
        }
      }
    }
  }

  private var eventKitStatusPill: some View {
    let status = eventKitBadgeInfo
    return Button { store.setEventKitEnabled(!store.eventKitSyncEnabled) } label: {
      HStack(spacing: 5) {
        Circle().fill(status.dot).frame(width: 5.5, height: 5.5)
        Text(status.label).font(.system(size: Metrics.meta, weight: .medium)).foregroundStyle(status.ink)
      }
      .padding(.horizontal, 8).frame(height: 22)
      .background(status.ground, in: Capsule())
      .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 0.5))
      .contentShape(Capsule())
    }
    .buttonStyle(Squish(small: true))
    .help(store.eventKitSyncEnabled ? "点击关闭系统日历双向同步" : "点击开启系统日历双向同步")
  }

  private var eventKitBadgeInfo: (label: String, dot: Color, ink: Color, ground: Color) {
    if store.eventKit.isSyncing { return ("同步中", Palette.wisteria, Palette.wisteriaInk, Palette.wisteriaSoft) }
    switch store.eventKit.authorizationState {
    case .denied: return ("无日历权限", Palette.rose, Palette.roseInk, Palette.roseSoft)
    case .restricted: return ("日历受限", Palette.rose, Palette.roseInk, Palette.roseSoft)
    case .notDetermined:
      return (store.eventKitSyncEnabled ? "待授权日历" : "日历未开启", Palette.ink4, Palette.ink3, Palette.well)
    case .authorized:
      return store.eventKitSyncEnabled
        ? ("日历已同步", Palette.moss, Palette.ink2, Palette.well)
        : ("日历未开启", Palette.ink4, Palette.ink3, Palette.well)
    }
  }

  private var selectedDateCaption: String {
    guard let date = ScheduleDateCodec.parseLocalDate(store.selectedDate) else { return store.selectedDate }
    let cal = Calendar.current
    let m = cal.component(.month, from: date), d = cal.component(.day, from: date)
    let w = Self.weekdayName(cal.component(.weekday, from: date))
    return "\(store.selectedDate == todayString ? "今天 · " : "")\(m)月\(d)日 周\(w)"
  }

  // MARK: Quick Capture

  private var quickCaptureBar: some View {
    VStack(alignment: .leading, spacing: 9) {
      HStack(spacing: 8) {
        Choice(options: [ScheduleItemKind.task, .event, .deadline], selection: $captureKind) { Text(Self.kindLabel($0)) }
        Spacer(minLength: 8)
        Button { capturePriority = Self.nextPriority(capturePriority) } label: {
          let style = Self.priorityStyle(capturePriority)
          HStack(spacing: 4) {
            Circle().fill(style.dot).frame(width: 5, height: 5)
            Text("优先级：\(style.label)").font(.system(size: Metrics.meta, weight: .medium)).foregroundStyle(style.ink)
          }
          .padding(.horizontal, 8).frame(height: 22)
          .background(style.ground, in: .rect(cornerRadius: 6))
        }
        .buttonStyle(Squish(small: true))
        .help("点击切换优先级")
      }

      HStack(spacing: 8) {
        TextField(capturePlaceholder, text: $captureTitle)
          .textFieldStyle(.plain)
          .font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
          .focused($captureFocused)
          .onSubmit(submitQuickCapture)
          .accessibilityIdentifier("schedule.quickCapture")
          .modifier(FieldRing(lit: captureFocused, height: 30))

        Button("添加", action: submitQuickCapture)
          .buttonStyle(PrimaryButton())
          .disabled(captureTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
    }
    .padding(12)
    .background(Palette.surface, in: .rect(cornerRadius: Metrics.radius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line, lineWidth: 0.5))
  }

  private var capturePlaceholder: String {
    switch captureKind {
    case .task: "记一条待办事项，回车添加…"
    case .event: "记一条固定日程，回车添加到当天…"
    case .deadline: "记一个截止日期，回车添加…"
    }
  }

  private func submitQuickCapture() {
    let trimmed = captureTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    store.quickCapture(title: trimmed, kind: captureKind, priority: capturePriority)
    captureTitle = ""
  }

  // MARK: Banners

  @ViewBuilder
  private var statusBanners: some View {
    if let err = store.error ?? store.eventKit.lastError {
      Banner(symbol: "exclamationmark.triangle", text: err, tone: Palette.rose) {
        Button("知道了") { store.dismissError() }.buttonStyle(QuietButton())
      }
      .transition(.mist(blur: 4, y: -4))
    }
    if !store.lastConflicts.isEmpty {
      let names = store.lastConflicts.prefix(2).map(\.title).joined(separator: "、")
      Banner(symbol: "clock.badge.exclamationmark", text: "检测到 \(store.lastConflicts.count) 处时间冲突（\(names)）", tone: Palette.rose) {
        Button("收起") { store.dismissConflicts() }.buttonStyle(QuietButton())
      }
      .transition(.mist(blur: 4, y: -4))
    }
    if let notice = store.lastNotice {
      Banner(symbol: "sparkles", text: notice, tone: Palette.wisteria) {
        Button("收起") { store.dismissNotice() }.buttonStyle(QuietButton())
      }
      .transition(.mist(blur: 4, y: -4))
    }
  }

  // MARK: Timeline section

  private var timelineSection: some View {
    let entries = store.timelineEntries
    let conflicts = store.conflictingEntryIds
    let title = store.selectedDate == todayString ? "今日时间轴" : "日程时间轴"

    return VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .lastTextBaseline, spacing: 8) {
        Text(title).font(Typeface.label(Metrics.label)).tracking(1).foregroundStyle(Palette.ink3)
        if !entries.isEmpty { Text("\(entries.count) 项").font(Typeface.mono(Metrics.meta)).foregroundStyle(Palette.ink4) }
        Spacer(minLength: 8)
        if store.loading { Spinner(size: 10) }
      }
      .padding(.horizontal, 2)

      if entries.isEmpty {
        EmptyNote(title: "这一天的时间轴还是空的", note: "在上方快速记一条日程，或点击「自动排程」把待办排进空闲时段。") { EmptyView() }
      } else {
        Card {
          ForEach(entries) { entry in
            TimelineEntryRow(
              entry: entry,
              hasConflict: conflicts.contains(entry.entityId),
              isDone: entryIsDone(entry),
              onToggleDone: { handleTimelineDone(entry) },
              onToggleLock: { store.toggleBlockLock($0) },
              onShift30: { store.shiftBlock($0, minutes: 30) },
              onDeleteEvent: { store.deleteItem($0) }
            )
          }
        }
      }
    }
  }

  private func entryIsDone(_ entry: ScheduleTimelineEntry) -> Bool {
    switch entry {
    case .event(let item): item.status == .done
    case .block(let block): store.isBlockDone(block)
    }
  }

  private func handleTimelineDone(_ entry: ScheduleTimelineEntry) {
    switch entry {
    case .event(let item): store.toggleDone(item: item)
    case .block(let block): store.toggleBlockDone(block)
    }
  }

  // MARK: Deadlines & pending tasks

  private var backlogSection: some View {
    let deadlines = store.approachingDeadlines, tasks = store.pendingTasks
    return VStack(alignment: .leading, spacing: 12) {
      HStack(alignment: .lastTextBaseline, spacing: 8) {
        Text("待办与临近截止").font(Typeface.label(Metrics.label)).tracking(1).foregroundStyle(Palette.ink3)
        Spacer(minLength: 8)
        Button { store.showCompleted.toggle() } label: {
          HStack(spacing: 4) {
            Image(systemName: store.showCompleted ? "checkmark.circle.fill" : "circle").font(Typeface.icon(Metrics.meta))
            Text("显示已完成")
          }
        }
        .buttonStyle(QuietButton())
      }
      .padding(.horizontal, 2)

      if deadlines.isEmpty && tasks.isEmpty {
        EmptyNote(title: "眼下没有待办或临近截止", note: "有想记住的任务或截止时间，随时在顶部快速录入。") { EmptyView() }
      } else {
        if !deadlines.isEmpty {
          VStack(alignment: .leading, spacing: 6) {
            Text("临近截止").font(.system(size: Metrics.meta, weight: .medium)).foregroundStyle(Palette.ink4).padding(.horizontal, 2)
            Card {
              ForEach(deadlines, id: \.id) { item in
                DeadlineItemRow(item: item, onToggleDone: { store.toggleDone(item: item) }, onDelete: { store.deleteItem(item) })
              }
            }
          }
        }
        if !tasks.isEmpty {
          VStack(alignment: .leading, spacing: 6) {
            Text("待办清单").font(.system(size: Metrics.meta, weight: .medium)).foregroundStyle(Palette.ink4).padding(.horizontal, 2)
            Card {
              ForEach(tasks, id: \.id) { item in
                PendingTaskRow(item: item, onToggleDone: { store.toggleDone(item: item) }, onDelete: { store.deleteItem(item) })
              }
            }
          }
        }
      }
    }
  }

  // MARK: Copy & token helpers

  nonisolated fileprivate static func weekdayName(_ weekday: Int) -> String {
    ["日", "一", "二", "三", "四", "五", "六"][max(0, min(6, weekday - 1))]
  }

  private static func kindLabel(_ kind: ScheduleItemKind) -> String {
    switch kind { case .task: "任务"; case .event: "日程"; case .deadline: "截止" }
  }

  private static func nextPriority(_ p: SchedulePriority) -> SchedulePriority {
    switch p { case .low: .normal; case .normal: .high; case .high: .urgent; case .urgent: .low }
  }

  fileprivate static func priorityStyle(_ p: SchedulePriority) -> (label: String, dot: Color, ink: Color, ground: Color) {
    switch p {
    case .low: ("低", Palette.ink4, Palette.ink3, Palette.well)
    case .normal: ("普通", Palette.fog, Palette.ink3, Palette.well)
    case .high: ("高", Palette.wisteria, Palette.wisteriaInk, Palette.wisteriaSoft)
    case .urgent: ("紧急", Palette.rose, Palette.roseInk, Palette.roseSoft)
    }
  }
}

// MARK: Subviews

private struct ScheduleDaySlot: Identifiable, Hashable {
  let id: String
  let date: Date
  let isToday: Bool
  var weekdayLabel: String { isToday ? "今" : SchedulePage.weekdayName(Calendar.current.component(.weekday, from: date)) }
  var dayNumber: String { String(Calendar.current.component(.day, from: date)) }
}

private struct DayStripCell: View {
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
    .onHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .animation(Motion.hoverOut, value: selected)
  }
}

private struct TimelineEntryRow: View {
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

  var body: some View {
    HStack(alignment: .center, spacing: 11) {
      Text(entry.timeRangeLabel).font(Typeface.mono(Metrics.meta)).foregroundStyle(isDone ? Palette.ink4 : Palette.ink3)
        .frame(width: 86, alignment: .leading)
      Capsule().fill(accentColor).frame(width: 2.5, height: 24)
      VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 6) {
          Text(entry.title).font(.system(size: Metrics.ui, weight: .medium))
            .foregroundStyle(isDone ? Palette.ink3 : Palette.ink).strikethrough(isDone, color: Palette.ink4).lineLimit(2)
          if hasConflict { Tag(text: "冲突", tone: Palette.roseInk, ground: Palette.roseSoft) }
        }
        HStack(spacing: 6) {
          switch entry {
          case .event(let item):
            Tag(text: item.source == .eventkit ? "日历" : "固定日程", tone: Palette.ink3, ground: Palette.well)
            if !item.location.isEmpty { Text(item.location).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).lineLimit(1) }
          case .block(let block):
            Tag(text: block.locked ? "已锁定" : "时间块", tone: block.locked ? Palette.wisteriaInk : Palette.ink3, ground: block.locked ? Palette.wisteriaSoft : Palette.well)
          }
        }
      }
      Spacer(minLength: 8)
      HStack(spacing: 4) {
        if case .block(let block) = entry {
          Button { onToggleLock(block) } label: {
            Image(systemName: block.locked ? "lock.fill" : "lock.open").font(Typeface.icon(Metrics.meta))
              .foregroundStyle(block.locked ? Palette.wisteriaInk : Palette.ink4).frame(width: 24, height: 24).contentShape(.rect)
          }
          .buttonStyle(Squish(small: true)).help(block.locked ? "解锁时间块" : "锁定时间块")

          Button { onShift30(block) } label: {
            Text("+30m").font(Typeface.mono(Metrics.meta, weight: .medium)).foregroundStyle(Palette.ink2)
              .padding(.horizontal, 6).frame(height: 22).background(Palette.well, in: .rect(cornerRadius: 5))
              .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Palette.line, lineWidth: 0.5))
          }
          .buttonStyle(Squish(small: true)).help("顺延 30 分钟并级联调整后续未锁定时间块")
        } else if case .event(let item) = entry, hovered {
          Button { onDeleteEvent(item) } label: {
            Image(systemName: "trash").font(Typeface.icon(Metrics.meta)).foregroundStyle(Palette.ink4)
              .frame(width: 24, height: 24).contentShape(.rect)
          }
          .buttonStyle(Squish(small: true)).help("删除日程")
        }
        Button(action: onToggleDone) {
          Image(systemName: isDone ? "checkmark.circle.fill" : "circle").font(Typeface.icon(Metrics.body))
            .foregroundStyle(isDone ? Palette.moss : Palette.ink4).frame(width: 24, height: 24).contentShape(.rect)
        }
        .buttonStyle(Squish(small: true)).help(isDone ? "标为未完成" : "标为已完成")
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 10)
    .background(hovered ? Palette.hover.opacity(0.55) : .clear)
    .onHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
  }
}

private struct DeadlineItemRow: View {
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
          Image(systemName: isDone ? "checkmark.circle.fill" : "circle").font(Typeface.icon(Metrics.body))
            .foregroundStyle(isDone ? Palette.moss : Palette.ink4)
        }
        .buttonStyle(Squish(small: true))
        Text(item.title).font(.system(size: Metrics.ui, weight: .medium))
          .foregroundStyle(isDone ? Palette.ink3 : Palette.ink).strikethrough(isDone, color: Palette.ink4).lineLimit(2)
        Spacer(minLength: 8)
        Tag(text: urgency.text, tone: urgency.tone, ground: urgency.ground)
        if hovered {
          Button(action: onDelete) {
            Image(systemName: "trash").font(Typeface.icon(Metrics.meta)).foregroundStyle(Palette.ink4)
          }
          .buttonStyle(Squish(small: true)).help("删除")
        }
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
    .onHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
  }
}

private struct PendingTaskRow: View {
  let item: ScheduleItem
  let onToggleDone: () -> Void
  let onDelete: () -> Void
  @State private var hovered = false

  private var isDone: Bool { item.status == .done }

  var body: some View {
    HStack(spacing: 10) {
      Button(action: onToggleDone) {
        Image(systemName: isDone ? "checkmark.circle.fill" : "circle").font(Typeface.icon(Metrics.body))
          .foregroundStyle(isDone ? Palette.moss : Palette.ink4)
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
      if hovered {
        Button(action: onDelete) {
          Image(systemName: "trash").font(Typeface.icon(Metrics.meta)).foregroundStyle(Palette.ink4)
        }
        .buttonStyle(Squish(small: true)).help("删除")
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 9)
    .background(hovered ? Palette.hover.opacity(0.55) : .clear)
    .onHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
  }
}
