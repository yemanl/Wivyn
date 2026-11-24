import Foundation
import Testing
@testable import WivynKit

@Suite("EditorialTime")
struct EditorialTimeTests {
  private var shanghai: Calendar {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Shanghai")!
    return cal
  }

  private func date(_ y: Int, _ m: Int, _ d: Int, _ h: Int, _ min: Int = 0) -> Date {
    shanghai.date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: min))!
  }

  @Test func openingTurnProducesDateHeader() {
    let first = date(2026, 11, 24, 3, 30)
    let header = EditorialTime.divider(from: nil, to: first, calendar: shanghai)
    #expect(header != nil)
    #expect(header?.major == true)
    #expect(header?.title == "十一月廿四 · 深夜")
    #expect(header?.subtitle == nil)
  }

  @Test func shortReplyHasNoDivider() {
    let a = date(2026, 11, 24, 14, 10)
    let b = date(2026, 11, 24, 14, 45)
    #expect(EditorialTime.divider(from: a, to: b, calendar: shanghai) == nil)
  }

  @Test func sameDayPeriodShiftProducesMinorDivider() {
    let a = date(2026, 11, 24, 4, 6)
    let b = date(2026, 11, 24, 6, 24)
    let header = EditorialTime.divider(from: a, to: b, calendar: shanghai)
    #expect(header != nil)
    #expect(header?.major == false)
    #expect(header?.title == "清晨 · 隔了两小时")
  }

  @Test func sameDayLongGapProducesMinorDivider() {
    let a = date(2026, 11, 24, 10, 0)
    let b = date(2026, 11, 24, 18, 15)
    let header = EditorialTime.divider(from: a, to: b, calendar: shanghai)
    #expect(header != nil)
    #expect(header?.major == false)
    #expect(header?.title == "薄暮 · 隔了八小时")
  }

  @Test func overnightCrossDayProducesMajorEditorialHeader() {
    let prev = date(2026, 11, 23, 23, 30)
    let next = date(2026, 11, 24, 3, 30)
    let header = EditorialTime.divider(from: prev, to: next, calendar: shanghai)
    #expect(header != nil)
    #expect(header?.major == true)
    #expect(header?.title == "十一月廿四 · 深夜")
    #expect(header?.subtitle == "昨夜之后，隔了四小时")
  }

  @Test func chineseDateCoversBoundaries() {
    #expect(EditorialTime.chineseDate(for: date(2026, 1, 1, 8), calendar: shanghai) == "一月初一")
    #expect(EditorialTime.chineseDate(for: date(2026, 10, 10, 8), calendar: shanghai) == "十月初十")
    #expect(EditorialTime.chineseDate(for: date(2026, 12, 20, 8), calendar: shanghai) == "十二月二十")
    #expect(EditorialTime.chineseDate(for: date(2026, 12, 31, 8), calendar: shanghai) == "十二月卅一")
  }
}
