import CoreGraphics
import Foundation
import Testing
import WivynKit

private func notice(_ kind: Notice.Kind, _ id: String = "e1", conversation: String = "c1", ms: Int? = nil) -> Notice {
  Notice(eventId: "\(kind.rawValue):\(id)", conversationId: conversation, requestId: "00000000-0000-4000-8000-000000000001", kind: kind, durationMs: ms)
}

@Test func noticeGateNotifiesOnceAndNeverAboutTheConversationInFront() {
  var gate = NoticeGate()
  do { let admitted = gate.admit(notice(.waitingAsk), enabled: true, viewing: nil); #expect(admitted) }
  do { let admitted = gate.admit(notice(.waitingAsk), enabled: true, viewing: nil); #expect(!admitted, "a replay after a core restart does not notify again") }
  do { let admitted = gate.admit(notice(.failed, "e2"), enabled: true, viewing: "c1"); #expect(!admitted, "the owner is looking at it") }
  do { let admitted = gate.admit(notice(.failed, "e2"), enabled: true, viewing: nil); #expect(!admitted, "decided once, even when declined") }
  do { let admitted = gate.admit(notice(.waitingAsk, "e3"), enabled: true, viewing: "c2"); #expect(admitted) }
  do { let admitted = gate.admit(notice(.failed, "e4"), enabled: false, viewing: nil); #expect(!admitted) }
}

@Test func noticeGateNotifiesACompletedTurnOnlyWhenItWasLong() {
  var gate = NoticeGate()
  do { let admitted = gate.admit(notice(.completed, "short", ms: NoticeGate.longTurnMs - 1), enabled: true, viewing: nil); #expect(!admitted) }
  do { let admitted = gate.admit(notice(.completed, "long", ms: NoticeGate.longTurnMs), enabled: true, viewing: nil); #expect(admitted) }
}

@Test func windowPlacementBringsAWindowFromAGoneDisplayOntoOneThatIsThere() {
  let laptop = CGRect(x: 0, y: 0, width: 1440, height: 875)
  let external = CGRect(x: 1440, y: 0, width: 2560, height: 1415)
  let minimum = CGSize(width: 400, height: 300)
  let onExternal = CGRect(x: 2000, y: 200, width: 1600, height: 1000)

  #expect(WindowPlacement.fitted(onExternal, screens: [laptop, external], minimum: minimum) == onExternal)
  let back = WindowPlacement.fitted(onExternal, screens: [laptop], minimum: minimum)!
  #expect(laptop.contains(back))
  #expect(back.size == CGSize(width: 1440, height: 875))
  let straddling = CGRect(x: 1200, y: 100, width: 800, height: 600)
  #expect(WindowPlacement.fitted(straddling, screens: [laptop, external], minimum: minimum) == CGRect(x: 1440, y: 100, width: 800, height: 600))
  #expect(WindowPlacement.fitted(CGRect(x: 0, y: 0, width: 10, height: 10), screens: [laptop], minimum: minimum) == nil)
}

@Test func quietHoursHandlesOvernightDaytimeAndDisabledWindows() {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = TimeZone(secondsFromGMT: 0)!
  func at(_ hour: Int, _ minute: Int) -> Date {
    calendar.date(from: DateComponents(year: 2026, month: 11, day: 21, hour: hour, minute: minute))!
  }

  let defaultConfig = QuietHoursConfig.default
  #expect(defaultConfig.enabled)
  #expect(defaultConfig.startMinute == 23 * 60)
  #expect(defaultConfig.endMinute == 8 * 60)
  #expect(!defaultConfig.timezone.isEmpty)

  let overnight = QuietHoursConfig(enabled: true, startMinute: 23 * 60, endMinute: 8 * 60, timezone: "UTC")
  #expect(!overnight.isQuiet(at: at(22, 59), calendar: calendar))
  #expect(overnight.isQuiet(at: at(23, 0), calendar: calendar))
  #expect(overnight.isQuiet(at: at(3, 15), calendar: calendar))
  #expect(overnight.isQuiet(at: at(7, 59), calendar: calendar))
  #expect(!overnight.isQuiet(at: at(8, 0), calendar: calendar))

  let shanghai = QuietHoursConfig(enabled: true, startMinute: 23 * 60, endMinute: 8 * 60, timezone: "Asia/Shanghai")
  #expect(shanghai.isQuiet(at: at(15, 0), calendar: calendar))
  #expect(!shanghai.isQuiet(at: at(0, 0), calendar: calendar))

  let daytime = QuietHoursConfig(enabled: true, startMinute: 13 * 60, endMinute: 15 * 60, timezone: "UTC")
  #expect(!daytime.isQuiet(at: at(12, 59), calendar: calendar))
  #expect(daytime.isQuiet(at: at(13, 0), calendar: calendar))
  #expect(!daytime.isQuiet(at: at(15, 0), calendar: calendar))

  let disabled = QuietHoursConfig(enabled: false, startMinute: 23 * 60, endMinute: 8 * 60, timezone: "UTC")
  #expect(!disabled.isQuiet(at: at(2, 0), calendar: calendar))
  #expect(QuietHoursConfig.format(minute: 23 * 60) == "23:00")
  #expect(QuietHoursConfig.format(minute: 8 * 60 + 5) == "08:05")
}
