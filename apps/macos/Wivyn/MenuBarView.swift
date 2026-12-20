import AppKit
import SwiftUI
import WivynKit

/// The menu bar glyph: quiet by default, with a soft wisteria glow dot when a reminder fired, a turn finished
/// elsewhere, or she woke with a line to share.
///
/// Rendered via a cached AppKit `NSImage` instead of a compound SwiftUI view hierarchy so macOS's
/// `NSStatusItem._redrawReplicantSnapshot` never enters a `setAppearance:` / SwiftUI invalidation loop.
struct MenuBarLabel: View {
  let attention: Bool
  let working: Bool
  let quiet: Bool

  var body: some View {
    Image(nsImage: MenuBarGlyphCache.image(symbol: symbol, attention: attention))
      .accessibilityLabel(accessibilityText)
  }

  private var symbol: String {
    if quiet && !attention { return "moon.stars" }
    if working { return "sparkles" }
    return "sparkle"
  }

  private var accessibilityText: String {
    if attention { return "Wivyn 有未读提醒或消息" }
    if working { return "Wivyn 正在处理中" }
    if quiet { return "Wivyn 免打扰中" }
    return "Wivyn"
  }
}

@MainActor private enum MenuBarGlyphCache {
  private struct Key: Hashable {
    let symbol: String
    let attention: Bool
  }

  private static var cache: [Key: NSImage] = [:]

  static func image(symbol: String, attention: Bool) -> NSImage {
    let key = Key(symbol: symbol, attention: attention)
    if let cached = cache[key] { return cached }

    let config = NSImage.SymbolConfiguration(pointSize: 13, weight: .regular)
      .applying(.init(hierarchicalColor: .labelColor))
    let baseSymbol = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
      .withSymbolConfiguration(config)
    let symbolSize = baseSymbol?.size ?? NSSize(width: 15, height: 15)

    let dotDiameter: CGFloat = 5.5
    let spacing: CGFloat = attention ? 3 : 0
    let glowPad: CGFloat = attention ? 3 : 0
    let width = ceil(symbolSize.width + (attention ? spacing + dotDiameter + glowPad : 0))
    let height = max(18, ceil(symbolSize.height))

    let rendered = NSImage(size: NSSize(width: width, height: height), flipped: false) { rect in
      let symbolRect = NSRect(
        x: 0,
        y: (rect.height - symbolSize.height) / 2,
        width: symbolSize.width,
        height: symbolSize.height
      )
      if let sym = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?.withSymbolConfiguration(config) {
        sym.draw(in: symbolRect, from: .zero, operation: .sourceOver, fraction: 1)
      }

      if attention {
        let dotRect = NSRect(
          x: symbolSize.width + spacing,
          y: (rect.height - dotDiameter) / 2,
          width: dotDiameter,
          height: dotDiameter
        )
        NSGraphicsContext.saveGraphicsState()
        let shadow = NSShadow()
        shadow.shadowColor = NSColor(Palette.glow).withAlphaComponent(0.85)
        shadow.shadowBlurRadius = 2.5
        shadow.shadowOffset = .zero
        shadow.set()
        NSColor(Palette.wisteria).setFill()
        NSBezierPath(ovalIn: dotRect).fill()
        NSGraphicsContext.restoreGraphicsState()
      }
      return true
    }
    rendered.isTemplate = !attention
    cache[key] = rendered
    return rendered
  }
}

/// Lightweight menu bar popover: shows fired reminders, active/finished conversations, upcoming reminders,
/// and quick controls without turning into a cluttered dashboard.
struct MenuBarView: View {
  @Environment(Session.self) private var session
  @Environment(\.openWindow) private var openWindow
  @Environment(\.dismiss) private var dismiss

  private var isQuietNow: Bool {
    session.quietHours.isQuiet()
  }

  private var statusLine: String {
    let fired = session.firedReminders.count
    if fired > 0 { return "有 \(fired) 条提醒等着你" }
    if !session.finished.isEmpty { return "有 \(session.finished.count) 段对话刚做完" }
    if !session.working.isEmpty { return "正在处理 \(session.working.count) 段对话" }
    if isQuietNow { return "免打扰中 · \(QuietHours.format(minute: session.quietHours.endMinute)) 结束" }
    return "安静待命中"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Divider().overlay(Palette.lineSoft)

      NativeScrollView(shrinkToFit: true, tag: "menubar") {
        VStack(alignment: .leading, spacing: 14) {
          if let line = session.presence, !line.isEmpty, !isQuietNow {
            presenceCard(line)
          }

          if !session.firedReminders.isEmpty {
            section(title: "刚刚响起") {
              ForEach(session.firedReminders, id: \.id) { reminder in
                firedReminderRow(reminder)
              }
            }
          }

          if !session.workingConversations.isEmpty || !session.finishedConversations.isEmpty {
            section(title: "对话动态") {
              ForEach(session.finishedConversations, id: \.conversationId) { conv in
                conversationRow(conv, working: false)
              }
              ForEach(session.workingConversations, id: \.conversationId) { conv in
                conversationRow(conv, working: true)
              }
            }
          }

          if !session.schedule.timelineEntries.isEmpty {
            let conflicts = session.schedule.conflictingEntryIds
            let topEntries = Array(session.schedule.timelineEntries.prefix(3))
            section(title: "今日日程") {
              ForEach(topEntries) { entry in
                let dotColor = scheduleDotColor(entry: entry, conflicts: conflicts)
                Button {
                  openMainWindow()
                  session.openSchedule()
                } label: {
                  HStack(spacing: 8) {
                    Circle().fill(dotColor).frame(width: 5, height: 5)
                    Text(entry.timeRangeLabel)
                      .font(Typeface.mono(Metrics.meta))
                      .foregroundStyle(Palette.ink3)
                      .frame(width: 84, alignment: .leading)
                    Text(entry.title)
                      .font(.system(size: Metrics.ui))
                      .foregroundStyle(Palette.ink)
                      .lineLimit(1)
                    Spacer(minLength: 4)
                  }
                  .padding(.horizontal, 10)
                  .padding(.vertical, 6)
                  .modifier(Haze())
                  .background(Palette.well, in: .rect(cornerRadius: 7))
                }
                .buttonStyle(.plain)
              }
            }
          }

          if !session.pendingReminders.isEmpty {
            section(title: "接下来的提醒") {
              ForEach(session.pendingReminders, id: \.id) { reminder in
                pendingReminderRow(reminder)
              }
            }
          }

          if session.firedReminders.isEmpty,
            session.pendingReminders.isEmpty,
            session.schedule.timelineEntries.isEmpty,
            session.workingConversations.isEmpty,
            session.finishedConversations.isEmpty,
            (session.presence ?? "").isEmpty || isQuietNow
          {
            emptyState
          }
        }
        .padding(14)
      }
      .frame(maxHeight: 360)

      Divider().overlay(Palette.lineSoft)
      footer
    }
    .frame(width: 316)
    .background(Palette.paper)
  }

  private func scheduleDotColor(entry: ScheduleTimelineEntry, conflicts: Set<ScheduleId>) -> Color {
    if conflicts.contains(entry.entityId) { return Palette.rose }
    if case .block = entry { return Palette.wisteria }
    return Palette.fog
  }

  private var header: some View {
    HStack(spacing: 10) {
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 6) {
          Text(session.runtimePaths.channel.productName)
            .font(Typeface.name(14, weight: .semibold))
            .foregroundStyle(Palette.ink)
          if session.hasMenuBarAttention {
            Circle()
              .fill(Palette.wisteria)
              .frame(width: 6, height: 6)
          }
        }
        Text(statusLine)
          .font(Typeface.ui(11.5))
          .foregroundStyle(Palette.ink3)
      }

      Spacer(minLength: 8)

      Button {
        var next = session.quietHours
        next.enabled.toggle()
        session.updateQuietHours(next)
      } label: {
        WivynIcon(
          .moon,
          size: 14,
          color: isQuietNow ? Palette.wisteria : Palette.ink3,
          emphasized: session.quietHours.enabled,
          background: isQuietNow ? Palette.wisteriaSoft : Palette.well,
          trigger: session.quietHours.enabled
        )
        .frame(width: 26, height: 26)
        .background(isQuietNow ? Palette.wisteriaSoft : Palette.well, in: .rect(cornerRadius: 7))
      }
      .buttonStyle(.plain)
      .help(session.quietHours.enabled ? "已开启免打扰时段（点此关闭）" : "已关闭免打扰时段（点此开启）")

      Button("打开窗口") {
        openMainWindow()
      }
      .buttonStyle(QuietButton())
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
  }

  private func presenceCard(_ line: String) -> some View {
    Button {
      openMainWindow()
      session.openWivynConversation()
    } label: {
      HStack(alignment: .top, spacing: 8) {
        Circle()
          .fill(Palette.petal)
          .frame(width: 6, height: 6)
          .padding(.top, 5)
        Text(Typeface.voice(line, size: 12.5))
          .foregroundStyle(Palette.ink2)
          .multilineTextAlignment(.leading)
          .lineLimit(3)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(10)
      .background(Palette.wisteriaSoft.opacity(0.65), in: .rect(cornerRadius: 9))
      .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.line, lineWidth: 0.5))
    }
    .buttonStyle(.plain)
  }

  private func section<Content: View>(title: String, @ViewBuilder content: () -> Content) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title)
        .font(Typeface.ui(11, weight: .medium))
        .foregroundStyle(Palette.ink3)
        .padding(.horizontal, 2)
      VStack(spacing: 4) {
        content()
      }
    }
  }

  private func firedReminderRow(_ reminder: Reminder) -> some View {
    HStack(alignment: .top, spacing: 8) {
      Button {
        ensureMainWindowHandler()
        session.openReminder(reminder)
        dismiss()
      } label: {
        HStack(alignment: .top, spacing: 8) {
          Circle()
            .fill(Palette.wisteria)
            .frame(width: 7, height: 7)
            .padding(.top, 4)
          VStack(alignment: .leading, spacing: 2) {
            Text(reminder.title)
              .font(Typeface.ui(12.5, weight: .medium))
              .foregroundStyle(Palette.ink)
              .lineLimit(2)
              .multilineTextAlignment(.leading)
            if !reminder.body.isEmpty {
              Text(reminder.body)
                .font(Typeface.ui(11.5))
                .foregroundStyle(Palette.ink3)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(.rect)
      }
      .buttonStyle(.plain)

      Button("知道了") {
        session.dismissReminder(reminder.id)
      }
      .font(Typeface.ui(11))
      .foregroundStyle(Palette.ink3)
      .padding(.horizontal, 7)
      .padding(.vertical, 3)
      .background(Palette.well, in: .rect(cornerRadius: 6))
      .buttonStyle(.plain)
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .background(Palette.surface, in: .rect(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.line, lineWidth: 0.5))
  }

  private func conversationRow(_ conv: ConversationMetadata, working: Bool) -> some View {
    Button {
      ensureMainWindowHandler()
      session.reveal(conv.conversationId)
      dismiss()
    } label: {
      HStack(spacing: 8) {
        Circle()
          .fill(working ? Palette.petal : Palette.wisteria)
          .frame(width: 6, height: 6)
        Text(conv.title)
          .font(Typeface.ui(12.5))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
        Spacer(minLength: 8)
        Text(working ? "处理中" : "刚完成")
          .font(Typeface.ui(11))
          .foregroundStyle(working ? Palette.ink3 : Palette.wisteriaInk)
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 7)
      .background(Palette.surface, in: .rect(cornerRadius: 8))
      .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }

  private func pendingReminderRow(_ reminder: Reminder) -> some View {
    HStack(spacing: 8) {
      VStack(alignment: .leading, spacing: 2) {
        Text(reminder.title)
          .font(Typeface.ui(12))
          .foregroundStyle(Palette.ink2)
          .lineLimit(1)
        Text(Self.dueLabel(for: reminder.dueAt))
          .font(Typeface.ui(11))
          .foregroundStyle(Palette.ink4)
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      Button {
        session.cancelReminder(reminder.id)
      } label: {
        WivynIcon(.x, size: 12, color: Palette.ink4, background: Palette.well)
          .frame(width: 20, height: 20)
      }
      .buttonStyle(.plain)
      .help("取消提醒")
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 7)
    .background(Palette.well.opacity(0.65), in: .rect(cornerRadius: 8))
  }

  private var emptyState: some View {
    Text("一切安静，随时都在。")
      .font(Typeface.ui(12))
      .foregroundStyle(Palette.ink4)
      .frame(maxWidth: .infinity, alignment: .center)
      .padding(.vertical, 18)
  }

  private var footer: some View {
    HStack(spacing: 12) {
      Button("随手问") {
        dismiss()
        session.showQuickPanel()
      }
      .font(Typeface.ui(12, weight: .medium))
      .foregroundStyle(Palette.wisteriaInk)
      .buttonStyle(.plain)

      Button("新对话") {
        openMainWindow()
        session.newConversation()
      }
      .font(Typeface.ui(12))
      .foregroundStyle(Palette.ink2)
      .buttonStyle(.plain)

      Spacer()

      Button("通知与免打扰…") {
        openMainWindow()
        session.openSettings(.general)
      }
      .font(Typeface.ui(12))
      .foregroundStyle(Palette.ink3)
      .buttonStyle(.plain)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
  }

  private func ensureMainWindowHandler() {
    if session.openMainWindow == nil {
      session.openMainWindow = { openWindow(id: "main") }
    }
  }

  private func openMainWindow() {
    ensureMainWindowHandler()
    session.openMain()
    dismiss()
  }

  private static let isoFormatter: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
  }()

  private static let isoFallbackFormatter: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    return formatter
  }()

  private static let timeFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "zh_CN")
    formatter.dateFormat = "HH:mm"
    return formatter
  }()

  private static let dateTimeFormatter: DateFormatter = {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "zh_CN")
    formatter.dateFormat = "M月d日 HH:mm"
    return formatter
  }()

  private static func dueLabel(for iso: String) -> String {
    guard let date = isoFormatter.date(from: iso) ?? isoFallbackFormatter.date(from: iso) else {
      return iso
    }
    let delta = date.timeIntervalSinceNow
    if delta <= 60 { return "马上就到" }
    if delta < 3600 { return "\(Int(round(delta / 60))) 分钟后" }
    if Calendar.current.isDateInToday(date) { return "今天 \(timeFormatter.string(from: date))" }
    if Calendar.current.isDateInTomorrow(date) { return "明天 \(timeFormatter.string(from: date))" }
    return dateTimeFormatter.string(from: date)
  }
}
