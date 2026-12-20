import Foundation
import Observation
import WivynKit

/// A single chronological row in the day's timeline: either a fixed calendar event or a planned time block.
enum ScheduleTimelineEntry: Identifiable, Hashable {
  case event(ScheduleItem)
  case block(TimeBlock)

  var id: String {
    switch self {
    case .event(let item): "event:\(item.id)"
    case .block(let block): "block:\(block.id)"
    }
  }

  var entityId: ScheduleId {
    switch self {
    case .event(let item): item.id
    case .block(let block): block.id
    }
  }

  var linkedItemId: ScheduleId? {
    switch self {
    case .event(let item): item.id
    case .block(let block): block.itemId
    }
  }

  var title: String {
    switch self {
    case .event(let item): item.title
    case .block(let block): block.title
    }
  }

  var startDate: Date? {
    switch self {
    case .event(let item): ScheduleDateCodec.parseISO(item.startAt)
    case .block(let block): ScheduleDateCodec.parseISO(block.startAt)
    }
  }

  var endDate: Date? {
    switch self {
    case .event(let item):
      if let end = ScheduleDateCodec.parseISO(item.endAt) { return end }
      return ScheduleDateCodec.parseISO(item.startAt)?.addingTimeInterval(Double(item.durationMinutes) * 60)
    case .block(let block):
      return ScheduleDateCodec.parseISO(block.endAt)
    }
  }

  var timeRangeLabel: String {
    guard let start = startDate, let end = endDate else { return "--:--" }
    return "\(ScheduleDateCodec.localTimeString(start)) – \(ScheduleDateCodec.localTimeString(end))"
  }
}

/// View-model and core bridge for the Schedule page (`日程`) and two-way EventKit sync.
@MainActor @Observable
final class ScheduleStore {
  let eventKit = EventKitSync()

  var selectedDate: String
  private(set) var overview: ScheduleOverview?
  private(set) var isDesignSample = false
  private(set) var loading = false
  private(set) var planning = false
  var error: String?
  var showCompleted = false {
    didSet { if showCompleted != oldValue { load() } }
  }
  private(set) var lastConflicts: [ScheduleConflict] = []
  private(set) var lastNotice: String?
  private(set) var completedBlockIds: Set<ScheduleId> = []

  @ObservationIgnored private var core: Core?
  @ObservationIgnored private var eventsTask: Task<Void, Never>?
  @ObservationIgnored private var loadTask: Task<Void, Never>?
  @ObservationIgnored private var syncTask: Task<Void, Never>?

  init(initialDate: Date = Date()) {
    self.selectedDate = ScheduleDateCodec.localDateString(from: initialDate)
  }

  deinit {
    eventsTask?.cancel()
    loadTask?.cancel()
    syncTask?.cancel()
  }

  var calendarName: String { overview?.prefs.eventKitCalendarName ?? "Wivyn" }
  var eventKitSyncEnabled: Bool { overview?.prefs.eventKitSyncEnabled ?? false }

  // MARK: Derived collections

  /// Chronologically ordered fixed events and planned blocks for `selectedDate`.
  var timelineEntries: [ScheduleTimelineEntry] {
    guard let overview else { return [] }
    let fixedEvents = overview.items
      .filter { $0.kind == .event && $0.startAt != nil && (showCompleted || $0.status != .cancelled) }
      .map(ScheduleTimelineEntry.event)
    let blocks = overview.blocks
      .filter { showCompleted || $0.status != .skipped }
      .map(ScheduleTimelineEntry.block)

    return (fixedEvents + blocks).sorted { lhs, rhs in
      let lStart = lhs.startDate ?? .distantFuture
      let rStart = rhs.startDate ?? .distantFuture
      return lStart != rStart ? lStart < rStart : lhs.id < rhs.id
    }
  }

  /// IDs of timeline entries that overlap another active entry or appear in `lastConflicts`.
  var conflictingEntryIds: Set<ScheduleId> {
    var ids = Set(lastConflicts.map(\.id))
    let active = timelineEntries.filter { entry in
      switch entry {
      case .event(let item): item.status != .done && item.status != .cancelled
      case .block(let block): block.status != .skipped && !isBlockDone(block)
      }
    }
    for i in active.indices {
      guard let aStart = active[i].startDate, let aEnd = active[i].endDate, aEnd > aStart else { continue }
      for j in active.indices where j > i {
        guard let bStart = active[j].startDate, let bEnd = active[j].endDate, bEnd > bStart else { continue }
        if active[i].linkedItemId != nil && active[i].linkedItemId == active[j].linkedItemId { continue }
        if aStart < bEnd && aEnd > bStart {
          ids.insert(active[i].entityId)
          ids.insert(active[j].entityId)
        }
      }
    }
    return ids
  }

  /// Upcoming deadlines sorted by due date.
  var approachingDeadlines: [ScheduleItem] {
    guard let overview else { return [] }
    return overview.deadlines
      .filter { showCompleted || ($0.status != .done && $0.status != .cancelled) }
      .sorted { lhs, rhs in
        let lDue = ScheduleDateCodec.parseISO(lhs.dueAt) ?? .distantFuture
        let rDue = ScheduleDateCodec.parseISO(rhs.dueAt) ?? .distantFuture
        return lDue != rDue ? lDue < rDue : lhs.id < rhs.id
      }
  }

  /// Pending (and optionally completed) non-event tasks not already listed under approaching deadlines.
  var pendingTasks: [ScheduleItem] {
    guard let overview else { return [] }
    let deadlineIds = Set(approachingDeadlines.map(\.id))
    return overview.items
      .filter { item in
        item.kind != .event && !deadlineIds.contains(item.id)
          && (showCompleted || (item.status != .done && item.status != .cancelled))
      }
      .sorted { lhs, rhs in
        if (lhs.status == .done) != (rhs.status == .done) { return lhs.status != .done }
        let lRank = Self.priorityRank(lhs.priority), rRank = Self.priorityRank(rhs.priority)
        return lRank != rRank ? lRank > rRank : lhs.createdAt < rhs.createdAt
      }
  }

  func isBlockDone(_ block: TimeBlock) -> Bool {
    if block.status == .done || completedBlockIds.contains(block.id) { return true }
    if let itemId = block.itemId, let linked = findItem(id: itemId) { return linked.status == .done }
    return false
  }

  func dismissError() { error = nil }
  func dismissConflicts() { lastConflicts = [] }
  func dismissNotice() { lastNotice = nil }

  // MARK: Lifecycle

  func attach(core: Core) {
    detach()
    self.core = core
    eventKit.refreshAuthorizationState()
    eventKit.startObserving(
      using: core,
      calendarName: { [weak self] in self?.calendarName ?? "Wivyn" },
      isEnabled: { [weak self] in self?.eventKitSyncEnabled ?? false }
    )

    eventsTask = Task { [weak self] in
      for await _ in core.events(Modules.Schedule.ChangedEvent.self) {
        guard !Task.isCancelled, let self else { break }
        self.load()
        if self.eventKitSyncEnabled && self.eventKit.authorizationState == .authorized && !self.eventKit.isSyncing {
          await self.eventKit.flushOutbound(using: core, calendarName: self.calendarName)
        }
      }
    }

    loadTask = Task { [weak self] in
      guard let self else { return }
      await self.fetchOverview(core: core)
      if self.eventKitSyncEnabled && self.eventKit.authorizationState == .authorized {
        await self.eventKit.syncNow(using: core, calendarName: self.calendarName)
        await self.fetchOverview(core: core)
      }
    }
  }

  func detach() {
    eventsTask?.cancel()
    eventsTask = nil
    loadTask?.cancel()
    loadTask = nil
    syncTask?.cancel()
    syncTask = nil
    eventKit.stopObserving()
    core = nil
  }

  // MARK: Queries & mutations

  func loadDesignSample(_ sample: ScheduleOverview) {
    isDesignSample = true
    selectedDate = sample.date
    overview = sample
    completedBlockIds = Set(sample.blocks.filter { $0.status == .done }.map(\.id))
  }

  func load() {
    if isDesignSample {
      if overview == nil { loadDesignSample(DesignFixtures.scheduleOverview(for: selectedDate)) }
      return
    }
    guard let core else { return }
    loadTask?.cancel()
    loadTask = Task { [weak self] in await self?.fetchOverview(core: core) }
  }

  func selectDate(_ date: String) {
    guard date != selectedDate else { return }
    selectedDate = date
    lastConflicts = []
    lastNotice = nil
    load()
  }

  func quickCapture(
    title: String,
    kind: ScheduleItemKind = .task,
    priority: SchedulePriority = .normal,
    startAt: String? = nil,
    endAt: String? = nil,
    dueAt: String? = nil,
    durationMinutes: Int? = nil,
    notes: String? = nil,
    location: String? = nil
  ) {
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, let core else { return }

    let dur = durationMinutes ?? 60
    var resolvedStart = startAt, resolvedEnd = endAt, resolvedDue = dueAt
    if kind == .event && resolvedStart == nil {
      let start = defaultEventStartDate(for: selectedDate)
      resolvedStart = ScheduleDateCodec.formatISO(start)
      resolvedEnd = resolvedEnd ?? ScheduleDateCodec.formatISO(start.addingTimeInterval(Double(dur) * 60))
    } else if kind == .deadline && resolvedDue == nil {
      resolvedDue = ScheduleDateCodec.formatISO(defaultDeadlineDate(for: selectedDate))
    }

    runMutation(core: core) {
      let result = try await core.call(
        Modules.Schedule.UpsertItem.self,
        .init(
          kind: kind, title: trimmed, notes: notes, location: location,
          startAt: resolvedStart, endAt: resolvedEnd, dueAt: resolvedDue,
          durationMinutes: dur, priority: priority, source: .quickCapture
        )
      )
      self.lastConflicts = result.conflicts
    }
  }

  func toggleDone(item: ScheduleItem) {
    let nextStatus: ScheduleItemStatus = item.status == .done
      ? (item.kind == .event && item.startAt != nil ? .scheduled : .pending)
      : .done
    if isDesignSample, core == nil, var current = overview {
      if let idx = current.items.firstIndex(where: { $0.id == item.id }) {
        current.items[idx].status = nextStatus
      }
      if let idx = current.deadlines.firstIndex(where: { $0.id == item.id }) {
        current.deadlines[idx].status = nextStatus
      }
      overview = current
      return
    }
    guard let core else { return }
    runMutation(core: core) {
      _ = try await core.call(
        Modules.Schedule.UpsertItem.self,
        .init(id: item.id, kind: item.kind, title: item.title, status: nextStatus)
      )
    }
  }

  func deleteItem(_ item: ScheduleItem) {
    guard let core else { return }
    runMutation(core: core) {
      _ = try await core.call(Modules.Schedule.DeleteItem.self, .init(id: item.id))
    }
  }

  func planDay(apply: Bool = true) {
    guard let core, !planning else { return }
    planning = true
    let targetDate = selectedDate
    runMutation(core: core, onFinish: { self.planning = false }) {
      let result = try await core.call(Modules.Schedule.PlanDay.self, .init(date: targetDate, apply: apply))
      self.lastNotice = Self.formatPlanNotice(result)
    }
  }

  func shiftBlock(_ block: TimeBlock, minutes: Int) {
    guard let core else { return }
    runMutation(core: core) {
      let result = try await core.call(
        Modules.Schedule.Reschedule.self,
        .init(targetId: block.id, targetKind: .block, shiftMinutes: minutes)
      )
      self.lastConflicts = result.conflicts
      self.lastNotice = Self.formatRescheduleNotice(block: block, minutes: minutes, result: result)
    }
  }

  func toggleBlockLock(_ block: TimeBlock) {
    guard let core else { return }
    runMutation(core: core) {
      let result = try await core.call(
        Modules.Schedule.Reschedule.self,
        .init(targetId: block.id, targetKind: .block, newStartAt: block.startAt, newEndAt: block.endAt, lockTarget: !block.locked)
      )
      self.lastConflicts = result.conflicts
    }
  }

  func toggleBlockDone(_ block: TimeBlock) {
    let nextDone = !isBlockDone(block)
    if nextDone { completedBlockIds.insert(block.id) } else { completedBlockIds.remove(block.id) }
    guard let core, let itemId = block.itemId, let linked = findItem(id: itemId) else { return }
    let nextStatus: ScheduleItemStatus = nextDone ? .done : .scheduled
    runMutation(core: core) {
      _ = try await core.call(
        Modules.Schedule.UpsertItem.self,
        .init(id: linked.id, kind: linked.kind, title: linked.title, status: nextStatus)
      )
    }
  }

  func syncCalendar() {
    guard let core else { return }
    syncTask?.cancel()
    syncTask = Task { [weak self] in
      guard let self else { return }
      self.error = nil
      await self.eventKit.syncNow(using: core, calendarName: self.calendarName)
      await self.fetchOverview(core: core)
    }
  }

  func setEventKitEnabled(_ enabled: Bool) {
    guard let core else { return }
    Task { [weak self] in
      guard let self else { return }
      self.error = nil
      if enabled {
        guard await self.eventKit.requestAccessIfNeeded() else {
          self.error = "请在系统设置中允许 Wivyn 访问日历"
          return
        }
      }
      do {
        _ = try await core.call(Modules.Schedule.Prefs.self, .init(prefs: SchedulePrefsPatch(eventKitSyncEnabled: enabled)))
        await self.fetchOverview(core: core)
        if enabled {
          await self.eventKit.syncNow(using: core, calendarName: self.calendarName)
          await self.fetchOverview(core: core)
        }
      } catch {
        self.error = error.localizedDescription
      }
    }
  }

  // MARK: Private helpers

  private func runMutation(
    core: Core,
    onFinish: (@MainActor () -> Void)? = nil,
    _ work: @escaping @MainActor () async throws -> Void
  ) {
    Task { [weak self] in
      guard let self else { return }
      defer { onFinish?() }
      self.error = nil
      do {
        try await work()
        await self.fetchOverview(core: core)
      } catch {
        self.error = error.localizedDescription
      }
    }
  }

  private func fetchOverview(core: Core) async {
    loading = true
    defer { loading = false }
    let date = selectedDate, includeDone = showCompleted
    do {
      let next = try await core.call(Modules.Schedule.Overview.self, .init(date: date, days: 1, includeCompleted: includeDone))
      guard date == selectedDate else { return }
      overview = next
      let validIds = Set(next.blocks.map(\.id))
      completedBlockIds = completedBlockIds.intersection(validIds)
      for block in next.blocks where block.status == .done { completedBlockIds.insert(block.id) }
    } catch {
      if !Task.isCancelled { self.error = error.localizedDescription }
    }
  }

  private func findItem(id: ScheduleId) -> ScheduleItem? {
    overview?.items.first(where: { $0.id == id }) ?? overview?.deadlines.first(where: { $0.id == id })
  }

  private func defaultEventStartDate(for dateString: String) -> Date {
    let cal = Calendar.current, now = Date()
    if dateString == ScheduleDateCodec.localDateString(from: now, calendar: cal) {
      let comps = cal.dateComponents([.year, .month, .day, .hour], from: now)
      if let cur = cal.date(from: comps), let next = cal.date(byAdding: .hour, value: 1, to: cur) { return next }
      return now
    }
    let dayStart = ScheduleDateCodec.parseLocalDate(dateString, calendar: cal) ?? cal.startOfDay(for: now)
    return dayStart.addingTimeInterval(Double(overview?.prefs.dayStartMinute ?? 540) * 60)
  }

  private func defaultDeadlineDate(for dateString: String) -> Date {
    let cal = Calendar.current
    let dayStart = ScheduleDateCodec.parseLocalDate(dateString, calendar: cal) ?? cal.startOfDay(for: Date())
    return dayStart.addingTimeInterval(18 * 3_600)
  }

  private static func formatPlanNotice(_ result: SchedulePlanDayResult) -> String {
    if result.blocks.isEmpty {
      return result.unplacedIds.isEmpty ? "当天没有待排入的时间块。" : "当天空闲时段不足，还有 \(result.unplacedIds.count) 项未排入。"
    }
    let slots = result.blocks.prefix(3).map { block -> String in
      let range: String
      if let start = ScheduleDateCodec.parseISO(block.startAt), let end = ScheduleDateCodec.parseISO(block.endAt) {
        range = "\(ScheduleDateCodec.localTimeString(start))–\(ScheduleDateCodec.localTimeString(end))"
      } else {
        range = ""
      }
      return range.isEmpty ? block.title : "\(range) \(block.title)"
    }.joined(separator: "、")
    let overflow = result.blocks.count > 3 ? " 等 \(result.blocks.count) 项" : ""
    let unplacedNote = result.unplacedIds.isEmpty ? "" : "；另有 \(result.unplacedIds.count) 项未排入"
    return "已排好 \(result.blocks.count) 个时间块：\(slots)\(overflow)\(unplacedNote)"
  }

  private static func formatRescheduleNotice(block: TimeBlock, minutes: Int, result: ScheduleRescheduleResult) -> String {
    let dir = minutes >= 0 ? "顺延 \(minutes)" : "提前 \(-minutes)"
    let extra = result.movedBlocks.count > 1 ? "，并联动顺延后续 \(result.movedBlocks.count - 1) 个时间块" : ""
    let conflict = result.conflicts.isEmpty ? "" : "（存在 \(result.conflicts.count) 处时段冲突）"
    return "已将「\(block.title)」\(dir) 分钟\(extra)\(conflict)"
  }

  private static func priorityRank(_ priority: SchedulePriority) -> Int {
    switch priority {
    case .urgent: 4
    case .high: 3
    case .normal: 2
    case .low: 1
    }
  }
}
