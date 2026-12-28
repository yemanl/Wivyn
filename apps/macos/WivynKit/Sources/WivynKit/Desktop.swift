import CoreGraphics
import Foundation

/// Decides which of the core's notices become system notifications: each once, never about the conversation the owner
/// is looking at, and a completed turn only when it took long enough to have been waited on.
public struct NoticeGate: Sendable {
  /// A turn shorter than this finished while the owner was still around; it is not worth a notification.
  public static let longTurnMs = 15_000
  private static let remembered = 256

  private var seen: [String] = []

  public init() {}

  /// Whether to notify. `viewing` is the conversation the owner has in front of them now, if any. A notice decided
  /// against is remembered too, so the same event replayed after the core restarts never notifies later.
  public mutating func admit(_ notice: Notice, enabled: Bool, viewing: ConversationId?) -> Bool {
    guard !seen.contains(notice.eventId) else { return false }
    seen.append(notice.eventId)
    if seen.count > Self.remembered { seen.removeFirst(seen.count - Self.remembered) }
    guard enabled else { return false }
    if let conversationId = notice.conversationId, conversationId == viewing { return false }
    if notice.kind == .completed { return (notice.durationMs ?? 0) >= Self.longTurnMs }
    return true
  }
}

/// Where a remembered window goes: on the screen it overlaps most, moved and shrunk to fit inside it, so a window last
/// seen on a display that has since gone comes back on one that is there.
public enum WindowPlacement {
  public static func fitted(_ saved: CGRect, screens: [CGRect], minimum: CGSize) -> CGRect? {
    guard saved.width >= minimum.width, saved.height >= minimum.height, let first = screens.first else { return nil }
    let screen = screens.max { overlap($0, saved) < overlap($1, saved) }.flatMap { overlap($0, saved) > 0 ? $0 : nil } ?? first
    var frame = saved
    frame.size.width = min(frame.width, screen.width)
    frame.size.height = min(frame.height, screen.height)
    frame.origin.x = min(max(frame.minX, screen.minX), screen.maxX - frame.width)
    frame.origin.y = min(max(frame.minY, screen.minY), screen.maxY - frame.height)
    return frame
  }

  private static func overlap(_ a: CGRect, _ b: CGRect) -> CGFloat {
    let shared = a.intersection(b)
    return shared.isNull ? 0 : shared.width * shared.height
  }
}

/// A global shortcut as Carbon registers it: a virtual key code and Carbon modifier flags, with how it reads.
public struct HotKeyCombo: Codable, Hashable, Sendable {
  public var keyCode: UInt32
  public var modifiers: UInt32
  public var display: String

  public init(keyCode: UInt32, modifiers: UInt32, display: String) {
    self.keyCode = keyCode
    self.modifiers = modifiers
    self.display = display
  }
}

public extension QuietHoursConfig {
  /// Default overnight quiet hours: 23:00 to 08:00 in the current system timezone.
  static var `default`: QuietHoursConfig {
    QuietHoursConfig(
      enabled: true,
      startMinute: 23 * 60,
      endMinute: 8 * 60,
      timezone: TimeZone.current.identifier
    )
  }

  /// Whether `date` falls inside this quiet-hours window in `timezone` (falling back to `calendar` if invalid).
  /// Supports overnight ranges such as 23:00–08:00.
  func isQuiet(at date: Date = Date(), calendar: Calendar = .current) -> Bool {
    guard enabled, startMinute != endMinute else { return false }
    var effectiveCalendar = calendar
    if let tz = TimeZone(identifier: timezone) {
      effectiveCalendar.timeZone = tz
    }
    let components = effectiveCalendar.dateComponents([.hour, .minute], from: date)
    let minute = (components.hour ?? 0) * 60 + (components.minute ?? 0)
    if startMinute < endMinute {
      return minute >= startMinute && minute < endMinute
    }
    return minute >= startMinute || minute < endMinute
  }

  /// Formats a minute-of-day (0...1439) as HH:mm.
  static func format(minute: Int) -> String {
    let clamped = min(max(minute, 0), 1439)
    let hour = clamped / 60
    let minPart = clamped % 60
    return String(format: "%02d:%02d", hour, minPart)
  }
}
