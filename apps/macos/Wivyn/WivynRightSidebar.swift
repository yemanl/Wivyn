import SwiftUI
import WivynKit

/// Collapsible right companion sidebar inside Wivyn's personal main conversation:
/// a live directory into real `session.mind` (wake/sleep state, mood bead strand, open concerns,
/// clickable memories, prune ledger, full Mind drill-in) alongside real `session.schedule` entries.
struct WivynRightSidebar: View {
  /// Fixed rail width, and the conversation width below which the rail floats over the page instead of docking
  /// beside it and squeezing the reading column.
  static let width: CGFloat = 268
  static let minInlineConversationWidth: CGFloat = 560
  static var inlineThreshold: CGFloat { width + minInlineConversationWidth }

  @Environment(Session.self) private var session
  @Environment(\.colorScheme) private var colorScheme
  let onDrillIntoMind: (_ facet: MindStore.Facet, _ nodeId: MindId?) -> Void
  let onOpenSchedulePage: () -> Void

  private var mind: MindStore { session.mind }
  private var schedule: ScheduleStore { session.schedule }
  private var isDark: Bool { colorScheme == .dark }
  private var isSleeping: Bool { mind.state == .sleeping || mind.triggeringSleep }
  private var isExploring: Bool { mind.state == .exploring }

  private var dividerColor: Color { isDark ? Palette.line : Palette.lineSoft }

  private var latestFelt: String? {
    let dayFelt = mind.days.compactMap(\.felt.last).first?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let dayFelt, !dayFelt.isEmpty { return dayFelt }
    let presence = session.presence?.trimmingCharacters(in: .whitespacesAndNewlines)
    return (presence?.isEmpty == false) ? presence : nil
  }

  private var scheduleDateCaption: String {
    guard let date = ScheduleDateCodec.parseLocalDate(schedule.selectedDate) else { return schedule.selectedDate }
    let cal = Calendar.current
    let month = cal.component(.month, from: date)
    let day = cal.component(.day, from: date)
    let isToday = schedule.selectedDate == ScheduleDateCodec.localDateString(from: Date(), calendar: cal)
    return isToday ? "今天 · \(month)月\(day)日" : "\(month)月\(day)日"
  }

  private var scheduleRows: [SidebarScheduleRowModel] {
    var rows: [SidebarScheduleRowModel] = []
    for entry in schedule.timelineEntries {
      switch entry {
      case .event(let item):
        let timeText = entry.startDate.map { ScheduleDateCodec.localTimeString($0) } ?? "--:--"
        let subtitle = item.location.trimmingCharacters(in: .whitespacesAndNewlines)
        rows.append(
          SidebarScheduleRowModel(
            id: entry.id,
            time: timeText,
            title: item.title,
            subtitle: subtitle.isEmpty ? nil : subtitle,
            done: item.status == .done,
            toggle: { schedule.toggleDone(item: item) }
          )
        )
      case .block(let block):
        let timeText = entry.startDate.map { ScheduleDateCodec.localTimeString($0) } ?? "--:--"
        let durationSubtitle: String? = {
          guard let start = entry.startDate, let end = entry.endDate else { return nil }
          let mins = max(1, Int(end.timeIntervalSince(start) / 60))
          return mins >= 60 && mins % 60 == 0 ? "约 \(mins / 60) 小时" : "约 \(mins) 分钟"
        }()
        rows.append(
          SidebarScheduleRowModel(
            id: entry.id,
            time: timeText,
            title: block.title,
            subtitle: durationSubtitle,
            done: schedule.isBlockDone(block),
            toggle: { schedule.toggleBlockDone(block) }
          )
        )
      }
    }

    if rows.count < 5 {
      for item in schedule.approachingDeadlines where rows.count < 5 {
        let timeLabel: String = {
          guard let due = ScheduleDateCodec.parseISO(item.dueAt) else { return "截止" }
          let cal = Calendar.current
          if cal.isDateInToday(due) { return ScheduleDateCodec.localTimeString(due) }
          let wd = SchedulePage.weekdayName(cal.component(.weekday, from: due))
          return "周\(wd)"
        }()
        let subtitle: String? = {
          let loc = item.location.trimmingCharacters(in: .whitespacesAndNewlines)
          if !loc.isEmpty { return loc }
          let notes = item.notes.trimmingCharacters(in: .whitespacesAndNewlines)
          return notes.isEmpty ? nil : notes
        }()
        rows.append(
          SidebarScheduleRowModel(
            id: "deadline:\(item.id)",
            time: timeLabel,
            title: item.title,
            subtitle: subtitle,
            done: item.status == .done,
            toggle: { schedule.toggleDone(item: item) }
          )
        )
      }
    }

    if rows.count < 5 {
      for item in schedule.pendingTasks where rows.count < 5 {
        rows.append(
          SidebarScheduleRowModel(
            id: "task:\(item.id)",
            time: "待办",
            title: item.title,
            subtitle: item.durationMinutes > 0 ? "约 \(item.durationMinutes) 分钟" : nil,
            done: item.status == .done,
            toggle: { schedule.toggleDone(item: item) }
          )
        )
      }
    }
    return Array(rows.prefix(5))
  }

  private var nextUpcomingRowId: String? {
    scheduleRows.first(where: { !$0.done })?.id
  }

  var body: some View {
    HStack(spacing: 0) {
      Rectangle()
        .fill(dividerColor)
        .frame(width: 0.5)
        .padding(.vertical, 14)

      ScrollView(.vertical, showsIndicators: false) {
        VStack(alignment: .leading, spacing: 0) {
          mindSection
            .padding(10)

          Rectangle()
            .fill(dividerColor)
            .frame(height: 0.5)
            .padding(.horizontal, 10)
            .padding(.vertical, 12)

          scheduleSection
            .padding(10)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 12)
      }
      .frame(width: Self.width)
    }
    .frame(maxHeight: .infinity)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("wivyn.rightSidebar")
    .animation(Motion.reveal ?? Motion.leave, value: isSleeping)
    .onAppear {
      if !mind.loaded { mind.load() }
      if schedule.overview == nil { schedule.load() }
    }
  }

  // MARK: - Live Mind Directory

  private var mindSection: some View {
    VStack(alignment: .leading, spacing: 13) {
      HStack(alignment: .center, spacing: 6) {
        Button {
          onDrillIntoMind(.thread, nil)
        } label: {
          HStack(spacing: 6) {
            Circle()
              .fill(isSleeping ? Palette.fog : (isExploring ? Palette.wisteria : Palette.moss))
              .frame(width: 6.5, height: 6.5)
            Text(isSleeping ? "睡着了" : (isExploring ? "探索中" : "醒着"))
              .font(Typeface.ui(Metrics.ui, weight: .semibold))
              .foregroundStyle(Palette.ink)
          }
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("rightSidebar.mindState")

        Spacer(minLength: 4)

        Button {
          if isSleeping {
            onDrillIntoMind(.thread, nil)
          } else if isExploring, let live = mind.explorations.first(where: \.live) {
            session.openExploration(live.conversationId)
          } else {
            mind.sleepNow()
          }
        } label: {
          Text(isSleeping ? "看看梦境" : (isExploring ? "查看探索" : "睡一觉"))
            .font(Typeface.ui(Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
            .padding(.horizontal, 8)
            .padding(.vertical, 3.5)
            .background(
              RoundedRectangle(cornerRadius: 7, style: .continuous)
                .fill(Palette.wisteriaSoft)
            )
            .overlay(
              RoundedRectangle(cornerRadius: 7, style: .continuous)
                .strokeBorder(Palette.petal.opacity(isDark ? 0.28 : 0.22), lineWidth: 0.5)
            )
        }
        .buttonStyle(Squish(small: true))
        .accessibilityIdentifier("rightSidebar.sleep")
      }

      MiniMoodStrand(days: Array(mind.days.prefix(10).reversed())) {
        onDrillIntoMind(.thread, nil)
      }
      .accessibilityIdentifier("rightSidebar.moodStrand")

      if let felt = latestFelt {
        Button {
          onDrillIntoMind(.portrait, nil)
        } label: {
          Text(Typeface.voice("「\(felt)」", size: 12))
            .foregroundStyle(Palette.ink2)
            .lineSpacing(3.5)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help("翻看她的自画像与脉络")
        .accessibilityIdentifier("rightSidebar.portrait")
      }

      // Live open concerns
      VStack(alignment: .leading, spacing: 7) {
        SidebarSectionHeader(title: "挂念", trailing: mind.openConcerns.count > 2 ? "全部" : nil) {
          onDrillIntoMind(.thread, nil)
        }

        if mind.openConcerns.isEmpty {
          Text(Typeface.voice("此刻没有悬着的事。", size: 12))
            .foregroundStyle(Palette.ink4)
        } else {
          VStack(alignment: .leading, spacing: 7) {
            ForEach(mind.openConcerns.prefix(2), id: \.id) { concern in
              SidebarConcernRow(concern: concern) {
                withAnimation(Motion.reveal ?? Motion.leave) {
                  mind.release(concern)
                }
              }
            }
          }
        }
      }

      // Clickable recent memories
      VStack(alignment: .leading, spacing: 6) {
        SidebarSectionHeader(title: "记忆", trailing: "图谱") {
          onDrillIntoMind(.memory, mind.visibleNodes.first?.id)
        }

        if mind.visibleNodes.isEmpty {
          Text("还没有记下的条目。")
            .font(Typeface.ui(Metrics.meta))
            .foregroundStyle(Palette.ink4)
        } else {
          VStack(alignment: .leading, spacing: 3) {
            ForEach(mind.visibleNodes.prefix(3), id: \.id) { node in
              SidebarMemoryRow(title: node.title) {
                onDrillIntoMind(.memory, node.id)
              }
              .accessibilityIdentifier("rightSidebar.memory.\(node.id)")
            }
          }
        }
      }

      SidebarMindFooter(
        changesCount: mind.changesets.count,
        hasAlarms: !mind.alarms.isEmpty,
        onOpenPrune: { onDrillIntoMind(.prune, nil) },
        onOpenAll: { onDrillIntoMind(.thread, nil) }
      )
    }
  }

  // MARK: - Live Schedule Directory

  private var scheduleSection: some View {
    VStack(alignment: .leading, spacing: 11) {
      HStack(alignment: .firstTextBaseline, spacing: 4) {
        Button(action: onOpenSchedulePage) {
          Text("日程")
            .font(Typeface.label(Metrics.label))
            .tracking(1)
            .foregroundStyle(Palette.ink3)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("rightSidebar.openSchedule")

        Spacer(minLength: 4)

        Text(scheduleDateCaption)
          .font(Typeface.ui(Metrics.meta))
          .foregroundStyle(Palette.ink4)
      }

      if scheduleRows.isEmpty {
        Text("今天暂无安排")
          .font(Typeface.ui(Metrics.meta))
          .foregroundStyle(Palette.ink4)
          .padding(.horizontal, 8)
          .padding(.vertical, 2)
      } else {
        VStack(alignment: .leading, spacing: 5) {
          ForEach(scheduleRows) { row in
            SidebarScheduleRow(row: row, isNext: row.id == nextUpcomingRowId)
          }
        }
      }

      Button(action: onOpenSchedulePage) {
        HStack(spacing: 5) {
          WivynIcon(.calendarDays, size: 12, color: Palette.ink4, background: Palette.paper)
          Text(schedule.eventKitSyncEnabled && schedule.eventKit.authorizationState == .authorized ? "已同步 Apple 日历" : "查看完整日程")
            .font(Typeface.ui(10.5))
            .foregroundStyle(Palette.ink4)
        }
        .padding(.horizontal, 8)
        .padding(.top, 2)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
    }
  }
}
