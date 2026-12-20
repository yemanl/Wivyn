import Foundation
import WivynKit

extension DesignFixtures {
  /// Clean, everyday Chinese schedule fixture for `-design YES` sample mode (zero Japanese references).
  static func scheduleOverview(for dateString: String = ScheduleDateCodec.localDateString(from: Date())) -> ScheduleOverview {
    let cal = Calendar.current
    let dayStart = ScheduleDateCodec.parseLocalDate(dateString, calendar: cal) ?? cal.startOfDay(for: Date())

    func iso(dayOffset: Int = 0, hour: Int, minute: Int = 0) -> String {
      let base = cal.date(byAdding: .day, value: dayOffset, to: dayStart) ?? dayStart
      let target = cal.date(bySettingHour: hour, minute: minute, second: 0, of: base) ?? base
      return ScheduleDateCodec.formatISO(target)
    }

    let created = iso(dayOffset: -1, hour: 21, minute: 0)
    let eventMorning = ScheduleItem(
      id: "design-evt-1",
      kind: .event,
      title: "双轨会话结构确认",
      notes: "",
      location: "",
      startAt: iso(hour: 9, minute: 30),
      endAt: iso(hour: 10, minute: 15),
      dueAt: nil,
      durationMinutes: 45,
      priority: .normal,
      energy: .medium,
      status: .done,
      checklist: [],
      source: .manual,
      sourceSnippet: "",
      externalId: nil,
      createdAt: created,
      updatedAt: created
    )
    let eventAfternoon = ScheduleItem(
      id: "design-evt-2",
      kind: .event,
      title: "TextKit 2 行高与排版复查",
      notes: "",
      location: "Wivyn · 约 1 小时",
      startAt: iso(hour: 14, minute: 0),
      endAt: iso(hour: 15, minute: 0),
      dueAt: nil,
      durationMinutes: 60,
      priority: .high,
      energy: .high,
      status: .scheduled,
      checklist: [],
      source: .manual,
      sourceSnippet: "",
      externalId: nil,
      createdAt: created,
      updatedAt: created
    )
    let eventEvening = ScheduleItem(
      id: "design-evt-3",
      kind: .event,
      title: "核对本月账单与订阅续费",
      notes: "",
      location: "",
      startAt: iso(hour: 19, minute: 30),
      endAt: iso(hour: 20, minute: 0),
      dueAt: nil,
      durationMinutes: 30,
      priority: .normal,
      energy: .low,
      status: .scheduled,
      checklist: [],
      source: .manual,
      sourceSnippet: "",
      externalId: nil,
      createdAt: created,
      updatedAt: created
    )
    let weekendDeadline = ScheduleItem(
      id: "design-ddl-1",
      kind: .deadline,
      title: "西山南门徒步 · 确认出发时间",
      notes: "08:00–12:30 · 林道环线",
      location: "",
      startAt: nil,
      endAt: nil,
      dueAt: iso(dayOffset: 2, hour: 9, minute: 0),
      durationMinutes: 180,
      priority: .normal,
      energy: .medium,
      status: .pending,
      checklist: [],
      source: .manual,
      sourceSnippet: "",
      externalId: nil,
      createdAt: created,
      updatedAt: created
    )

    let prefs = SchedulePrefs(
      dayStartMinute: 540,
      dayEndMinute: 1260,
      bufferMinutes: 10,
      highEnergyStartMinute: 570,
      highEnergyEndMinute: 720,
      eventKitSyncEnabled: false,
      eventKitCalendarName: "Wivyn"
    )

    return ScheduleOverview(
      date: dateString,
      rangeStart: iso(hour: 0, minute: 0),
      rangeEnd: iso(dayOffset: 1, hour: 0, minute: 0),
      items: [eventMorning, eventAfternoon, eventEvening],
      blocks: [],
      deadlines: [weekendDeadline],
      prefs: prefs
    )
  }
}
