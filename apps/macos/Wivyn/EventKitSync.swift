import EventKit
import Foundation
import Observation
import WivynKit

/// ISO-8601 and local `YYYY-MM-DD` date formatting shared by EventKit sync, `ScheduleStore`, and `SchedulePage`.
enum ScheduleDateCodec {
  private static func fractionalISOFormatter() -> ISO8601DateFormatter {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
  }

  private static func plainISOFormatter() -> ISO8601DateFormatter {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime]
    return f
  }

  static func parseISO(_ raw: String?) -> Date? {
    guard let raw, !raw.isEmpty else { return nil }
    return fractionalISOFormatter().date(from: raw) ?? plainISOFormatter().date(from: raw)
  }

  static func formatISO(_ date: Date) -> String {
    fractionalISOFormatter().string(from: date)
  }

  static func localDateString(from date: Date, calendar: Calendar = .current) -> String {
    let comps = calendar.dateComponents([.year, .month, .day], from: date)
    let y = comps.year ?? 1970
    let m = comps.month ?? 1
    let d = comps.day ?? 1
    return String(format: "%04d-%02d-%02d", y, m, d)
  }

  static func parseLocalDate(_ yyyyMMdd: String, calendar: Calendar = .current) -> Date? {
    let parts = yyyyMMdd.split(separator: "-")
    guard parts.count == 3,
          let y = Int(parts[0]),
          let m = Int(parts[1]),
          let d = Int(parts[2])
    else { return nil }
    var comps = DateComponents()
    comps.calendar = calendar
    comps.timeZone = calendar.timeZone
    comps.year = y
    comps.month = m
    comps.day = d
    return calendar.date(from: comps)
  }

  static func localTimeString(_ date: Date, calendar: Calendar = .current) -> String {
    let comps = calendar.dateComponents([.hour, .minute], from: date)
    return String(format: "%02d:%02d", comps.hour ?? 0, comps.minute ?? 0)
  }
}

/// Two-way macOS EventKit calendar bridge owned by `ScheduleStore`.
///
/// Outbound drains `schedule.pendingEventKitWrites` into a writable calendar (default `"Wivyn"`) and acknowledges each
/// write with its `EKEvent.eventIdentifier`. Inbound fetches events in `[today - 1d .. today + 14d]` and calls
/// `schedule.syncFromEventKit`, skipping unmodified echoes of our own outbound writes to prevent sync loops.
@MainActor @Observable
final class EventKitSync {
  enum AuthorizationState: String, Equatable, Sendable {
    case notDetermined
    case authorized
    case denied
    case restricted
  }

  private struct EventFingerprint: Equatable {
    let title: String
    let startSec: Int64
    let endSec: Int64
    let notes: String
    let location: String
    let allDay: Bool

    init(title: String, start: Date, end: Date, notes: String, location: String, allDay: Bool) {
      self.title = title.trimmingCharacters(in: .whitespacesAndNewlines)
      self.startSec = Int64(start.timeIntervalSince1970.rounded())
      self.endSec = Int64(end.timeIntervalSince1970.rounded())
      self.notes = notes.trimmingCharacters(in: .whitespacesAndNewlines)
      self.location = location.trimmingCharacters(in: .whitespacesAndNewlines)
      self.allDay = allDay
    }
  }

  private struct TrackedInbound {
    let start: Date
    let end: Date
  }

  private(set) var authorizationState: AuthorizationState = .notDetermined
  private(set) var isSyncing = false
  private(set) var lastSyncAt: Date?
  private(set) var lastError: String?

  @ObservationIgnored private let eventStore = EKEventStore()
  @ObservationIgnored private var observerTask: Task<Void, Never>?
  @ObservationIgnored private var debounceTask: Task<Void, Never>?
  @ObservationIgnored private var suppressNotificationsUntil: Date = .distantPast
  /// Snapshots of events written outbound so the subsequent inbound scan does not echo them back into core.
  @ObservationIgnored private var recentOutbound: [String: EventFingerprint] = [:]
  /// Previously synced inbound events with their intervals, used to detect true deletions within the fetch window.
  @ObservationIgnored private var trackedInbound: [String: TrackedInbound] = [:]

  init() {
    refreshAuthorizationState()
  }

  deinit {
    observerTask?.cancel()
    debounceTask?.cancel()
  }

  func refreshAuthorizationState() {
    authorizationState = Self.mapStatus(EKEventStore.authorizationStatus(for: .event))
  }

  func requestAccessIfNeeded() async -> Bool {
    refreshAuthorizationState()
    switch authorizationState {
    case .authorized:
      return true
    case .denied, .restricted:
      return false
    case .notDetermined:
      do {
        let granted = try await eventStore.requestFullAccessToEvents()
        refreshAuthorizationState()
        if !granted {
          lastError = "未获得系统日历访问权限"
        }
        return granted && authorizationState == .authorized
      } catch {
        refreshAuthorizationState()
        lastError = error.localizedDescription
        return false
      }
    }
  }

  /// Runs a full outbound + inbound EventKit sync cycle against the core's schedule module.
  func syncNow(using core: Core, calendarName: String = "Wivyn") async {
    guard !isSyncing else { return }
    let granted = await requestAccessIfNeeded()
    guard granted else {
      if lastError == nil {
        lastError = authorizationState == .restricted ? "系统限制了日历访问" : "未获得系统日历访问权限"
      }
      return
    }

    isSyncing = true
    lastError = nil
    defer { isSyncing = false }

    do {
      let deletedOutboundIds = try await pushOutboundWrites(using: core, calendarName: calendarName)
      try await pullInboundEvents(using: core, ignoringDeletedIds: deletedOutboundIds)
      lastSyncAt = Date()
    } catch {
      lastError = error.localizedDescription
    }
  }

  /// Drains pending outbound EventKit writes without performing an inbound scan.
  func flushOutbound(using core: Core, calendarName: String = "Wivyn") async {
    guard !isSyncing, authorizationState == .authorized else { return }
    isSyncing = true
    defer { isSyncing = false }
    do {
      _ = try await pushOutboundWrites(using: core, calendarName: calendarName)
    } catch {
      lastError = error.localizedDescription
    }
  }

  /// Observes `.EKEventStoreChanged` while attached and triggers a debounced (~2s) two-way sync.
  func startObserving(
    using core: Core,
    calendarName: @escaping @MainActor () -> String = { "Wivyn" },
    isEnabled: @escaping @MainActor () -> Bool = { true }
  ) {
    stopObserving()
    observerTask = Task { [weak self] in
      for await _ in NotificationCenter.default.notifications(named: .EKEventStoreChanged) {
        guard !Task.isCancelled, let self else { break }
        guard Date() >= self.suppressNotificationsUntil else { continue }
        guard isEnabled(), self.authorizationState == .authorized else { continue }
        self.debounceTask?.cancel()
        self.debounceTask = Task { [weak self] in
          try? await Task.sleep(for: .seconds(2))
          guard !Task.isCancelled, let self else { return }
          guard isEnabled(), self.authorizationState == .authorized else { return }
          await self.syncNow(using: core, calendarName: calendarName())
        }
      }
    }
  }

  func stopObserving() {
    observerTask?.cancel()
    observerTask = nil
    debounceTask?.cancel()
    debounceTask = nil
  }

  // MARK: Outbound

  private func pushOutboundWrites(using core: Core, calendarName: String) async throws -> Set<String> {
    let pending = try await core.call(Modules.Schedule.PendingEventKitWrites.self, .init(limit: 100))
    guard !pending.writes.isEmpty else { return [] }

    let targetCalendar = try findOrCreateCalendar(named: calendarName)
    var acks: [EventKitWriteAck] = []
    var committedUpserts: [(entry: EventKitOutboxEntry, event: EKEvent, start: Date, end: Date, title: String)] = []
    var deletedExternalIds: Set<String> = []
    var mutatedStore = false

    // Suppress self-induced `.EKEventStoreChanged` callbacks around our own commits.
    suppressNotificationsUntil = Date().addingTimeInterval(3.5)

    for entry in pending.writes {
      switch entry.op {
      case .delete:
        if let extId = entry.externalId, let existing = eventStore.event(withIdentifier: extId) {
          do {
            try eventStore.remove(existing, span: .thisEvent, commit: false)
            mutatedStore = true
            deletedExternalIds.insert(extId)
            recentOutbound.removeValue(forKey: extId)
            trackedInbound.removeValue(forKey: extId)
            acks.append(EventKitWriteAck(id: entry.id, externalId: extId, ok: true))
          } catch {
            acks.append(EventKitWriteAck(id: entry.id, externalId: extId, ok: false, error: error.localizedDescription))
          }
        } else {
          if let extId = entry.externalId {
            deletedExternalIds.insert(extId)
            recentOutbound.removeValue(forKey: extId)
            trackedInbound.removeValue(forKey: extId)
          }
          acks.append(EventKitWriteAck(id: entry.id, externalId: entry.externalId, ok: true))
        }

      case .upsert:
        guard let start = ScheduleDateCodec.parseISO(entry.startAt),
              let end = ScheduleDateCodec.parseISO(entry.endAt),
              end > start
        else {
          acks.append(EventKitWriteAck(id: entry.id, externalId: entry.externalId, ok: false, error: "invalid_time_range"))
          continue
        }

        let event: EKEvent
        if let extId = entry.externalId, let existing = eventStore.event(withIdentifier: extId) {
          event = existing
        } else {
          event = EKEvent(eventStore: eventStore)
          event.calendar = targetCalendar
        }

        let trimmedTitle = entry.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let finalTitle = trimmedTitle.isEmpty ? "Wivyn 日程" : trimmedTitle
        event.title = finalTitle
        event.notes = entry.notes.isEmpty ? nil : entry.notes
        event.location = entry.location.isEmpty ? nil : entry.location
        event.isAllDay = entry.allDay
        event.startDate = start
        event.endDate = end

        do {
          try eventStore.save(event, span: .thisEvent, commit: false)
          mutatedStore = true
          committedUpserts.append((entry: entry, event: event, start: start, end: end, title: finalTitle))
        } catch {
          acks.append(EventKitWriteAck(id: entry.id, externalId: entry.externalId, ok: false, error: error.localizedDescription))
        }
      }
    }

    if mutatedStore {
      try eventStore.commit()
      suppressNotificationsUntil = Date().addingTimeInterval(3.5)
    }

    for saved in committedUpserts {
      let assignedId = saved.event.eventIdentifier ?? saved.entry.externalId
      if let assignedId {
        recentOutbound[assignedId] = EventFingerprint(
          title: saved.event.title ?? saved.title,
          start: saved.start,
          end: saved.end,
          notes: saved.entry.notes,
          location: saved.entry.location,
          allDay: saved.entry.allDay
        )
      }
      acks.append(EventKitWriteAck(id: saved.entry.id, externalId: assignedId, ok: true))
    }

    if !acks.isEmpty {
      _ = try await core.call(Modules.Schedule.AckEventKitWrites.self, .init(acks: acks))
    }

    return deletedExternalIds
  }

  // MARK: Inbound

  private func pullInboundEvents(using core: Core, ignoringDeletedIds: Set<String>) async throws {
    let calendar = Calendar.current
    let todayStart = calendar.startOfDay(for: Date())
    guard let windowStart = calendar.date(byAdding: .day, value: -1, to: todayStart),
          let windowEnd = calendar.date(byAdding: .day, value: 14, to: todayStart)
    else { return }

    let predicate = eventStore.predicateForEvents(withStart: windowStart, end: windowEnd, calendars: nil)
    let ekEvents = eventStore.events(matching: predicate)

    var seenInWindow: Set<String> = []
    var inboundPayload: [EventKitInboundEvent] = []

    for event in ekEvents {
      guard let extId = event.eventIdentifier, !extId.isEmpty else { continue }
      guard !ignoringDeletedIds.contains(extId) else { continue }
      guard let start = event.startDate, let end = event.endDate, end > start else { continue }
      let rawTitle = (event.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !rawTitle.isEmpty else { continue }

      seenInWindow.insert(extId)

      let notes = (event.notes ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let location = (event.location ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let fingerprint = EventFingerprint(
        title: rawTitle,
        start: start,
        end: end,
        notes: notes,
        location: location,
        allDay: event.isAllDay
      )

      // Skip unmodified echoes of events we wrote outbound.
      if recentOutbound[extId] == fingerprint {
        continue
      }
      // If the user edited a Wivyn-written event in Apple Calendar, clear the stale outbound snapshot so the edit syncs in.
      if recentOutbound[extId] != nil {
        recentOutbound.removeValue(forKey: extId)
      }

      trackedInbound[extId] = TrackedInbound(start: start, end: end)
      inboundPayload.append(
        EventKitInboundEvent(
          externalId: extId,
          title: String(rawTitle.prefix(300)),
          notes: notes.isEmpty ? nil : String(notes.prefix(4_000)),
          location: location.isEmpty ? nil : String(location.prefix(500)),
          startAt: ScheduleDateCodec.formatISO(start),
          endAt: ScheduleDateCodec.formatISO(end),
          allDay: event.isAllDay
        )
      )
    }

    // Detect external deletions only for previously tracked inbound events strictly within the current fetch window.
    var deletedExternalIds: [ScheduleId] = []
    for (extId, tracked) in trackedInbound {
      guard !seenInWindow.contains(extId), !ignoringDeletedIds.contains(extId) else { continue }
      if tracked.start >= windowStart && tracked.end <= windowEnd {
        deletedExternalIds.append(extId)
      }
    }
    for extId in deletedExternalIds {
      trackedInbound.removeValue(forKey: extId)
    }

    guard !inboundPayload.isEmpty || !deletedExternalIds.isEmpty else { return }
    _ = try await core.call(
      Modules.Schedule.SyncFromEventKit.self,
      .init(
        events: inboundPayload,
        deletedExternalIds: deletedExternalIds.isEmpty ? nil : deletedExternalIds
      )
    )
  }

  // MARK: Calendar lookup

  private func findOrCreateCalendar(named name: String) throws -> EKCalendar {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    let targetName = trimmed.isEmpty ? "Wivyn" : trimmed
    let writable = eventStore.calendars(for: .event).filter(\.allowsContentModifications)
    if let match = writable.first(where: { $0.title == targetName }) {
      return match
    }

    // Try writable sources in priority order: some CalDAV accounts (notably Google) allow editing events
    // but reject creating new sub-calendars via EventKit (`该账户不允许添加或移除日历`).
    var lastSaveError: Error?
    for source in writableSourceCandidates() {
      let calendar = EKCalendar(for: .event, eventStore: eventStore)
      calendar.title = targetName
      calendar.source = source
      do {
        try eventStore.saveCalendar(calendar, commit: true)
        return calendar
      } catch {
        lastSaveError = error
      }
    }

    // If no account permits creating a dedicated calendar, fall back to the default writable calendar.
    if let fallback = eventStore.defaultCalendarForNewEvents, fallback.allowsContentModifications {
      return fallback
    }
    if let firstWritable = writable.first {
      return firstWritable
    }
    throw lastSaveError ?? NSError(
      domain: "Wivyn.EventKitSync",
      code: 1,
      userInfo: [NSLocalizedDescriptionKey: "没有找到可写入的 Apple 日历账户。"]
    )
  }

  private func writableSourceCandidates() -> [EKSource] {
    var ordered: [EKSource] = []
    var seen: Set<String> = []
    func appendIfEligible(_ source: EKSource?) {
      guard let source else { return }
      guard source.sourceType != .subscribed && source.sourceType != .birthdays else { return }
      guard seen.insert(source.sourceIdentifier).inserted else { return }
      ordered.append(source)
    }

    let sources = eventStore.sources
    // Prefer iCloud first (supports sub-calendar creation & multi-device sync), then default source,
    // then other CalDAV / Local / Exchange accounts.
    for source in sources where source.sourceType == .calDAV && source.title.localizedCaseInsensitiveContains("icloud") {
      appendIfEligible(source)
    }
    appendIfEligible(eventStore.defaultCalendarForNewEvents?.source)
    for source in sources where source.sourceType == .calDAV && !source.calendars(for: .event).isEmpty {
      appendIfEligible(source)
    }
    for source in sources where source.sourceType == .local {
      appendIfEligible(source)
    }
    for source in sources where source.sourceType == .exchange {
      appendIfEligible(source)
    }
    for source in sources where source.sourceType == .calDAV {
      appendIfEligible(source)
    }
    for source in sources {
      appendIfEligible(source)
    }
    return ordered
  }

  private static func mapStatus(_ status: EKAuthorizationStatus) -> AuthorizationState {
    switch status {
    case .fullAccess:
      return .authorized
    case .notDetermined:
      return .notDetermined
    case .restricted:
      return .restricted
    case .denied, .writeOnly:
      return .denied
    @unknown default:
      return .denied
    }
  }
}
