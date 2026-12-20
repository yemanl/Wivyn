import SwiftUI
import WivynKit

/// 日程: calm editorial workspace for the owner's day — 7-day strip, progressive quick capture
/// (with native time/deadline pickers), chronological timeline, approaching deadlines, and pending tasks.
struct SchedulePage: View {
  let store: ScheduleStore

  @State private var captureTitle = ""
  @State private var captureKind: ScheduleItemKind = .task
  @State private var capturePriority: SchedulePriority = .normal
  @State private var captureDuration = 60
  @State private var captureLocation = ""
  @State private var captureStart = SchedulePage.defaultEventStart()
  @State private var captureEnd = SchedulePage.defaultEventStart().addingTimeInterval(3_600)
  @State private var captureDue = SchedulePage.defaultDeadline()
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

  private var selectedDateCaption: String {
    guard let date = ScheduleDateCodec.parseLocalDate(store.selectedDate) else { return store.selectedDate }
    let cal = Calendar.current
    let month = cal.component(.month, from: date), day = cal.component(.day, from: date)
    let wd = Self.weekdayName(cal.component(.weekday, from: date))
    return "\(month)月\(day)日 · 周\(wd)"
  }

  private var daySummaryLine: String {
    let count = store.timelineEntries.count
    let urgent = store.approachingDeadlines.count
    var parts: [String] = []
    if count > 0 { parts.append("\(count) 项时间安排") }
    if urgent > 0 { parts.append("\(urgent) 个临近截止") }
    if parts.isEmpty { parts.append(store.selectedDate == todayString ? "今天还很宽裕" : "这一天暂无安排") }
    if let lastSync = store.eventKit.lastSyncAt {
      parts.append("日历同步于 \(ScheduleDateCodec.localTimeString(lastSync))")
    }
    return parts.joined(separator: " · ")
  }

  var body: some View {
    NativeScrollView(showsIndicators: false, tag: "schedule") {
      VStack(alignment: .leading, spacing: 22) {
        headerSection
        quickCaptureBar
        statusBanners
        timelineSection
        backlogSection
      }
      .frame(maxWidth: Metrics.column, alignment: .leading)
      .padding(.horizontal, 32).padding(.top, 26).padding(.bottom, 52)
      .frame(maxWidth: .infinity)
    }
    .accessibilityIdentifier("schedule.page")
    .onAppear {
      store.load()
      syncCaptureDates(to: store.selectedDate)
    }
    .onChange(of: store.selectedDate) { _, next in syncCaptureDates(to: next) }
  }

  // MARK: Header & 7-day strip

  private var headerSection: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(alignment: .firstTextBaseline, spacing: 12) {
        VStack(alignment: .leading, spacing: 4) {
          HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("日程").font(Typeface.greeting(22)).tracking(0.6).foregroundStyle(Palette.ink)
            Text(selectedDateCaption).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
            if store.selectedDate != todayString {
              Button("回到今天") { store.selectDate(todayString) }
                .buttonStyle(.plain)
                .font(.system(size: Metrics.meta, weight: .medium))
                .foregroundStyle(Palette.wisteriaInk)
            }
          }
          Text(daySummaryLine)
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink4)
        }
        Spacer(minLength: 8)
        HStack(spacing: 8) {
          calendarSyncButton
          Button { store.planDay(apply: true) } label: {
            HStack(spacing: 5) {
              if store.planning { Spinner(size: 10) }
              else { WivynIcon(.sparkles, size: 13, background: Palette.wisteria) }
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

  private var calendarSyncButton: some View {
    let dotColor: Color = {
      if store.eventKit.isSyncing { return Palette.wisteria }
      if !store.eventKitSyncEnabled { return Palette.ink4 }
      switch store.eventKit.authorizationState {
      case .authorized: return Palette.moss
      case .denied, .restricted: return Palette.rose
      case .notDetermined: return Palette.fog
      }
    }()
    let helpText: String = {
      if !store.eventKitSyncEnabled { return "日历自动同步已关闭（点击立即同步，右键可开关自动同步）" }
      switch store.eventKit.authorizationState {
      case .authorized: return "已连接 Apple 日历「\(store.calendarName)」（点击立即同步，右键可关闭）"
      case .denied, .restricted: return "缺少系统日历权限，请在系统设置 → 隐私与安全性 → 日历中授权"
      case .notDetermined: return "点击授权并双向同步 Apple 日历「\(store.calendarName)」"
      }
    }()

    return Button { store.syncCalendar() } label: {
      HStack(spacing: 6) {
        if store.eventKit.isSyncing {
          Spinner(size: 10)
        } else {
          Circle().fill(dotColor).frame(width: 5.5, height: 5.5)
        }
        Text("同步日历")
      }
    }
    .buttonStyle(QuietButton())
    .disabled(store.eventKit.isSyncing)
    .help(helpText)
    .contextMenu {
      Button(store.eventKitSyncEnabled ? "暂停系统日历自动同步" : "开启系统日历自动同步") {
        store.setEventKitEnabled(!store.eventKitSyncEnabled)
      }
      Button("立即双向同步") { store.syncCalendar() }
    }
    .accessibilityIdentifier("schedule.syncCalendar")
  }

  // MARK: Quick Capture

  private var quickCaptureBar: some View {
    let style = Self.priorityStyle(capturePriority)
    return VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        Choice(options: [ScheduleItemKind.task, .event, .deadline], selection: $captureKind) { kind in
          Text(Self.kindLabel(kind))
        }
        .fixedSize()

        Spacer(minLength: 8)

        Button { capturePriority = Self.nextPriority(capturePriority) } label: {
          HStack(spacing: 5) {
            Circle().fill(style.dot).frame(width: 5.5, height: 5.5)
            Text("优先级：\(style.label)")
              .font(.system(size: Metrics.meta, weight: .medium))
              .foregroundStyle(style.ink)
          }
          .padding(.horizontal, 8).frame(height: 22)
          .background(style.ground, in: .rect(cornerRadius: 6))
        }
        .buttonStyle(Squish(small: true))
        .help("点击循环切换优先级")
      }

      HStack(spacing: 8) {
        TextField(capturePlaceholder, text: $captureTitle)
          .textFieldStyle(.plain)
          .font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
          .focused($captureFocused)
          .onSubmit(submitQuickCapture)
          .accessibilityIdentifier("schedule.quickCapture")
          .modifier(FieldRing(lit: captureFocused, height: 32))

        Button("添加", action: submitQuickCapture)
          .buttonStyle(PrimaryButton())
          .disabled(captureTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }

      captureDetailsStrip
    }
    .padding(12)
    .background(Palette.surface, in: .rect(cornerRadius: Metrics.radius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line, lineWidth: 0.5))
    .animation(Motion.leave, value: captureKind)
  }

  @ViewBuilder
  private var captureDetailsStrip: some View {
    switch captureKind {
    case .task:
      HStack(spacing: 6) {
        Text("预计耗时").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
        ForEach([30, 60, 90, 120], id: \.self) { mins in
          let active = captureDuration == mins
          Button { captureDuration = mins } label: {
            Text(mins >= 120 ? "2h" : "\(mins)m")
              .font(Typeface.mono(Metrics.meta, weight: active ? .semibold : .regular))
              .foregroundStyle(active ? Palette.wisteriaInk : Palette.ink3)
              .padding(.horizontal, 7).frame(height: 21)
              .background(active ? Palette.wisteriaSoft : Palette.well, in: .rect(cornerRadius: 5))
          }
          .buttonStyle(Squish(small: true))
        }
        Spacer(minLength: 0)
      }

    case .event:
      HStack(spacing: 8) {
        DatePicker("开始", selection: $captureStart, displayedComponents: .hourAndMinute)
          .labelsHidden().datePickerStyle(.compact)
          .onChange(of: captureStart) { _, next in
            if captureEnd <= next { captureEnd = next.addingTimeInterval(3_600) }
          }
        Text("–").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
        DatePicker("结束", selection: $captureEnd, displayedComponents: .hourAndMinute)
          .labelsHidden().datePickerStyle(.compact)
        TextField("地点（可选）", text: $captureLocation)
          .textFieldStyle(.plain)
          .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink2)
          .padding(.horizontal, 8).frame(height: 24)
          .background(Palette.well, in: .rect(cornerRadius: 6))
      }

    case .deadline:
      HStack(spacing: 8) {
        Text("截止时间").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
        DatePicker("截止", selection: $captureDue, displayedComponents: [.date, .hourAndMinute])
          .labelsHidden().datePickerStyle(.compact)
        Spacer(minLength: 0)
      }
    }
  }

  private var capturePlaceholder: String {
    switch captureKind {
    case .task: "记一条待办事项，回车添加…"
    case .event: "记一条固定日程（如组会、答辩、课程）…"
    case .deadline: "记一个截止事项（如作业提交、报名截止）…"
    }
  }

  private func submitQuickCapture() {
    let trimmed = captureTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    let locationTrimmed = captureLocation.trimmingCharacters(in: .whitespacesAndNewlines)
    switch captureKind {
    case .task:
      store.quickCapture(title: trimmed, kind: .task, priority: capturePriority, durationMinutes: captureDuration)
    case .event:
      let end = captureEnd > captureStart ? captureEnd : captureStart.addingTimeInterval(3_600)
      store.quickCapture(
        title: trimmed, kind: .event, priority: capturePriority,
        startAt: ScheduleDateCodec.formatISO(captureStart),
        endAt: ScheduleDateCodec.formatISO(end),
        location: locationTrimmed.isEmpty ? nil : locationTrimmed
      )
    case .deadline:
      store.quickCapture(
        title: trimmed, kind: .deadline, priority: capturePriority,
        dueAt: ScheduleDateCodec.formatISO(captureDue)
      )
    }
    captureTitle = ""
    captureLocation = ""
  }

  private func syncCaptureDates(to dateString: String) {
    guard let dayStart = ScheduleDateCodec.parseLocalDate(dateString) else { return }
    let cal = Calendar.current
    let startComps = cal.dateComponents([.hour, .minute], from: captureStart)
    let duration = max(900, captureEnd.timeIntervalSince(captureStart))
    if let anchored = cal.date(bySettingHour: startComps.hour ?? 10, minute: startComps.minute ?? 0, second: 0, of: dayStart) {
      captureStart = anchored
      captureEnd = anchored.addingTimeInterval(duration)
    }
    if let due = cal.date(bySettingHour: 23, minute: 59, second: 0, of: dayStart) {
      captureDue = due
    }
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
        EmptyNote(title: "这一天的时间轴还是空的", note: "在上方快速记一条日程，或点右上角「自动排程」把待办铺进空闲时段。") { EmptyView() }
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
            WivynIcon(
              store.showCompleted ? .circleCheck : .circle,
              size: 13,
              emphasized: store.showCompleted,
              background: Palette.paper,
              trigger: store.showCompleted
            )
            Text("显示已完成")
          }
        }
        .buttonStyle(QuietButton())
      }
      .padding(.horizontal, 2)

      if deadlines.isEmpty && tasks.isEmpty {
        EmptyNote(title: "眼下没有待办或临近截止", note: "把群里通知直接贴到对话里，或者在顶部随手记下一条。") { EmptyView() }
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

  // MARK: Helpers

  private static func defaultEventStart() -> Date {
    let cal = Calendar.current, now = Date()
    let hour = min(21, max(9, cal.component(.hour, from: now) + 1))
    return cal.date(bySettingHour: hour, minute: 0, second: 0, of: now) ?? now
  }

  private static func defaultDeadline() -> Date {
    let cal = Calendar.current
    return cal.date(bySettingHour: 23, minute: 59, second: 0, of: Date()) ?? Date()
  }

  nonisolated static func weekdayName(_ weekday: Int) -> String {
    ["日", "一", "二", "三", "四", "五", "六"][max(0, min(6, weekday - 1))]
  }

  private static func kindLabel(_ kind: ScheduleItemKind) -> String {
    switch kind { case .task: "任务"; case .event: "日程"; case .deadline: "截止" }
  }

  private static func nextPriority(_ p: SchedulePriority) -> SchedulePriority {
    switch p { case .low: .normal; case .normal: .high; case .high: .urgent; case .urgent: .low }
  }

  static func priorityStyle(_ p: SchedulePriority) -> (label: String, dot: Color, ink: Color, ground: Color) {
    switch p {
    case .low: ("低", Palette.ink4, Palette.ink3, Palette.well)
    case .normal: ("普通", Palette.fog, Palette.ink3, Palette.well)
    case .high: ("高", Palette.wisteria, Palette.wisteriaInk, Palette.wisteriaSoft)
    case .urgent: ("紧急", Palette.rose, Palette.roseInk, Palette.roseSoft)
    }
  }
}
