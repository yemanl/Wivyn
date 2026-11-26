import SwiftUI
import WivynKit

/// 脉络: a two-pane living studio — interactive mood ribbon on top, smart-folding daily journal on the left,
/// and an always-reachable dock for open concerns and autonomous explorations on the right.
struct ThreadFacet: View {
  @Environment(Session.self) private var session

  @State private var toneFilter: MindDay.Tone? = nil
  @State private var dayQuery = ""
  @State private var expandAllDays = false
  @State private var expandedDates: Set<String> = []
  @State private var highlightedDate: String? = nil
  @State private var highlightTask: Task<Void, Never>? = nil
  @State private var scrollTargetDate: String? = nil

  private var activeDays: [MindDay] {
    session.mind.days
  }

  /// First 3 journaled dates default to expanded so the left column opens crisp and scannable.
  private var defaultExpandedDates: Set<String> {
    Set(activeDays.filter { !$0.felt.isEmpty }.prefix(3).map(\.date))
  }

  private func isDayExpanded(_ date: String) -> Bool {
    if expandAllDays || !dayQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || toneFilter != nil {
      return true
    }
    return defaultExpandedDates.contains(date) || expandedDates.contains(date)
  }

  private func focusDay(_ day: MindDay) {
    WivynSoundEngine.shared.trigger(.pulseTap)
    if toneFilter != nil && toneFilter != day.tone {
      toneFilter = nil
    }
    if !dayQuery.isEmpty {
      dayQuery = ""
    }
    expandedDates.insert(day.date)
    scrollTargetDate = day.date
    highlightTask?.cancel()
    withAnimation(Motion.spring(0.28) ?? Motion.leave) {
      highlightedDate = day.date
    }
    highlightTask = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(1250))
      guard !Task.isCancelled else { return }
      withAnimation(Motion.fade(0.45)) {
        if highlightedDate == day.date {
          highlightedDate = nil
        }
      }
    }
  }

  var body: some View {
    let mind = session.mind
    if !mind.hasAnything {
      MindColumn {
        EmptyNote(title: "这里还是空的", note: "她和你说过话、睡过一觉以后，这里会记下她每天的心境、惦记的事，\n和她慢慢写出来的自己。") { EmptyView() }
      }
    } else {
      VStack(spacing: 0) {
        if !activeDays.isEmpty {
          MoodRibbonBar(
            days: activeDays,
            toneFilter: $toneFilter,
            highlightedDate: highlightedDate,
            onPickDay: focusDay
          )
          Rectangle()
            .fill(Palette.lineSoft)
            .frame(height: 0.5)
        }

        HStack(spacing: 0) {
          DayJournalPane(
            days: activeDays,
            toneFilter: $toneFilter,
            query: $dayQuery,
            expandAll: $expandAllDays,
            expandedDates: $expandedDates,
            highlightedDate: highlightedDate,
            scrollTargetDate: $scrollTargetDate,
            isExpanded: isDayExpanded
          )
          .frame(maxWidth: .infinity, maxHeight: .infinity)

          MindPaneDivider()

          ThreadRightDock()
            .frame(width: 364)
            .frame(maxHeight: .infinity)
        }
      }
      .onDisappear {
        highlightTask?.cancel()
        highlightTask = nil
      }
    }
  }
}

// MARK: Interactive Mood Ribbon

/// A quiet horizontal strand of recent days (oldest on the left, today on the right).
/// Hovering a bead previews that day's date and mood; clicking glides the journal straight to it.
private struct MoodRibbonBar: View {
  let days: [MindDay]
  @Binding var toneFilter: MindDay.Tone?
  let highlightedDate: String?
  let onPickDay: (MindDay) -> Void

  @State private var hoveredDay: MindDay?

  /// Oldest -> newest, capped at 21 days (three weeks) so the strand always breathes cleanly alongside controls.
  private var chronologicalDays: [MindDay] {
    Array(days.prefix(21).reversed())
  }

  private var caption: String {
    if let hovered = hoveredDay {
      let moodText = hovered.felt.isEmpty ? "这天很安静" : hovered.tone.word
      return "\(MindWords.day(hovered.date)) · \(moodText)"
    }
    let noted = chronologicalDays.filter { !$0.felt.isEmpty }.count
    return noted > 0 ? "近 \(chronologicalDays.count) 天 · \(noted) 天有记" : "近 \(chronologicalDays.count) 天都很安静"
  }

  var body: some View {
    HStack(spacing: 14) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text("心境微澜")
          .font(Typeface.label(Metrics.meta))
          .tracking(0.8)
          .foregroundStyle(Palette.ink3)
          .fixedSize()
        Text(caption)
          .font(.system(size: Metrics.meta))
          .foregroundStyle(hoveredDay != nil ? Palette.wisteriaInk : Palette.ink4)
          .lineLimit(1)
          .fixedSize()
          .frame(minWidth: 118, alignment: .leading)
          .animation(Motion.hoverOut, value: hoveredDay?.date)
      }

      ScrollView(.horizontal) {
        HStack(spacing: 4) {
          ForEach(Array(chronologicalDays.enumerated()), id: \.element.date) { idx, day in
            let isToday = idx == chronologicalDays.count - 1
            let matchesTone = toneFilter == nil || (!day.felt.isEmpty && day.tone == toneFilter)
            MoodRibbonBead(
              day: day,
              isToday: isToday,
              isHighlighted: highlightedDate == day.date,
              dimmed: !matchesTone,
              onHover: { inside in
                hoveredDay = inside ? day : (hoveredDay?.date == day.date ? nil : hoveredDay)
              },
              onTap: { onPickDay(day) }
            )
          }
        }
        .padding(.vertical, 2)
      }
      .scrollIndicators(.never)
      .frame(maxWidth: .infinity)

      HStack(spacing: 4) {
        MindFilterChip(title: "全部", active: toneFilter == nil) {
          withAnimation(Motion.spring(0.26) ?? Motion.leave) { toneFilter = nil }
        }
        ForEach([MindDay.Tone.bright, .even, .low], id: \.self) { tone in
          MindFilterChip(title: tone.word, active: toneFilter == tone) {
            withAnimation(Motion.spring(0.26) ?? Motion.leave) {
              toneFilter = toneFilter == tone ? nil : tone
            }
          }
        }
      }
      .fixedSize()
    }
    .padding(.horizontal, 20)
    .padding(.vertical, 8)
    .background(Palette.paper.opacity(0.6))
  }
}

private struct MoodRibbonBead: View {
  let day: MindDay
  let isToday: Bool
  let isHighlighted: Bool
  let dimmed: Bool
  let onHover: (Bool) -> Void
  let onTap: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: onTap) {
      ZStack {
        if isHighlighted || isToday {
          Circle()
            .strokeBorder(
              isHighlighted ? Palette.wisteria : Palette.line2,
              lineWidth: isHighlighted ? 1.2 : 0.75
            )
            .frame(width: isHighlighted ? 14 : 12, height: isHighlighted ? 14 : 12)
        }
        beadShape
          .scaleEffect(hovered ? 1.32 : 1.0)
          .offset(y: hovered ? -1.5 : 0)
      }
      .frame(width: 14, height: 18)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .opacity(dimmed ? 0.25 : 1)
    .onHover { inside in
      hovered = inside
      onHover(inside)
    }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .animation(Motion.spring(0.28) ?? Motion.leave, value: isHighlighted)
    .accessibilityLabel("\(MindWords.day(day.date)) \(day.felt.isEmpty ? "安静" : day.tone.word)")
  }

  @ViewBuilder private var beadShape: some View {
    if day.felt.isEmpty {
      Circle().fill(hovered ? Palette.ink3 : Palette.line2).frame(width: 3.5, height: 3.5)
    } else {
      switch day.tone {
      case .bright:
        Circle().fill(Palette.wisteria).frame(width: 7, height: 7)
      case .even:
        Circle().fill(hovered ? Palette.wisteriaInk : Palette.ink3.opacity(0.75)).frame(width: 5.5, height: 5.5)
      case .low:
        Circle()
          .fill(hovered ? Palette.fog.opacity(0.22) : .clear)
          .overlay(Circle().strokeBorder(Palette.fog, lineWidth: 1.3))
          .frame(width: 7, height: 7)
      }
    }
  }
}

// MARK: Left Pane — Smart-Folding Daily Journal

private struct DayJournalPane: View {
  let days: [MindDay]
  @Binding var toneFilter: MindDay.Tone?
  @Binding var query: String
  @Binding var expandAll: Bool
  @Binding var expandedDates: Set<String>
  let highlightedDate: String?
  @Binding var scrollTargetDate: String?
  let isExpanded: (String) -> Bool

  @Environment(Session.self) private var session

  private enum Knot: Identifiable {
    case day(MindDay)
    case quiet([MindDay])

    var id: String {
      switch self {
      case .day(let day): day.date
      case .quiet(let days): "quiet-" + (days.first?.date ?? "")
      }
    }
  }

  private var filteredDays: [MindDay] {
    let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
    return days.filter { day in
      if let toneFilter {
        guard !day.felt.isEmpty && day.tone == toneFilter else { return false }
      }
      if !q.isEmpty {
        guard !day.felt.isEmpty else { return false }
        let matchedFelt = day.felt.contains { $0.localizedCaseInsensitiveContains(q) }
        let matchedDate = MindWords.day(day.date).localizedCaseInsensitiveContains(q) || day.tone.word.localizedCaseInsensitiveContains(q)
        return matchedFelt || matchedDate
      }
      return true
    }
  }

  private var knots: [Knot] {
    var out: [Knot] = []
    for day in filteredDays {
      if day.felt.isEmpty, case .quiet(let run)? = out.last {
        out[out.count - 1] = .quiet(run + [day])
      } else {
        out.append(day.felt.isEmpty ? .quiet([day]) : .day(day))
      }
    }
    return out
  }

  private var journaledCount: Int {
    filteredDays.filter { !$0.felt.isEmpty }.count
  }

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 10) {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
          Text("这些天")
            .font(Typeface.label(Metrics.label))
            .tracking(1)
            .foregroundStyle(Palette.ink2)
          if journaledCount > 0 {
            MindCountLabel(text: "\(journaledCount) 天")
          }
        }

        MindSearchField(
          prompt: "搜她写下的心境…",
          text: $query,
          focusNonce: session.mind.facet == .thread ? session.mind.searchFocusNonce : 0
        )
        .frame(maxWidth: 220)

        Spacer(minLength: 4)

        if journaledCount > 3 && query.isEmpty && toneFilter == nil {
          Button {
            withAnimation(Motion.spring(0.28) ?? Motion.leave) {
              expandAll.toggle()
              if !expandAll { expandedDates.removeAll() }
            }
          } label: {
            HStack(spacing: 4) {
              Image(systemName: expandAll ? "rectangle.compress.vertical" : "rectangle.expand.vertical")
                .font(Typeface.ui(9.5, weight: .medium))
              Text(expandAll ? "收起较早" : "展开全部")
                .font(.system(size: Metrics.meta, weight: .medium))
            }
            .foregroundStyle(Palette.ink3)
            .padding(.horizontal, 8)
            .frame(height: 24)
            .background(Palette.well, in: .rect(cornerRadius: 6))
            .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
          }
          .buttonStyle(Squish(small: true))
        }
      }
      .padding(.horizontal, 22)
      .padding(.vertical, 11)

      Rectangle().fill(Palette.lineSoft).frame(height: 0.5)

      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 0) {
            if knots.isEmpty {
              VStack(alignment: .leading, spacing: 6) {
                Text(query.isEmpty && toneFilter == nil ? "这些天还没有记下心境。" : "没有符合筛选的心境记录。")
                  .font(.system(size: Metrics.ui))
                  .foregroundStyle(Palette.ink3)
                if !query.isEmpty || toneFilter != nil {
                  Button("清除筛选") {
                    withAnimation(Motion.spring(0.24) ?? Motion.leave) {
                      query = ""
                      toneFilter = nil
                    }
                  }
                  .buttonStyle(QuietButton())
                }
              }
              .padding(.top, 12)
            } else {
              ForEach(Array(knots.enumerated()), id: \.element.id) { index, knot in
                let isFirst = index == 0
                let isLast = index == knots.count - 1
                switch knot {
                case .day(let day):
                  DayJournalRow(
                    day: day,
                    first: isFirst,
                    last: isLast,
                    expanded: isExpanded(day.date),
                    highlighted: highlightedDate == day.date,
                    onToggle: {
                      withAnimation(Motion.spring(0.28) ?? Motion.leave) {
                        if expandedDates.contains(day.date) {
                          expandedDates.remove(day.date)
                        } else {
                          expandedDates.insert(day.date)
                        }
                      }
                    }
                  )
                  .id(day.date)
                case .quiet(let run):
                  QuietRunRow(days: run, first: isFirst, last: isLast)
                    .id(knot.id)
                }
              }
            }
          }
          .padding(.horizontal, 22)
          .padding(.top, 16)
          .padding(.bottom, 36)
        }
        .scrollIndicators(.never)
        .onChange(of: scrollTargetDate) { _, target in
          guard let target else { return }
          withAnimation(Motion.spring(0.34) ?? Motion.leave) {
            proxy.scrollTo(target, anchor: .top)
          }
          Task { @MainActor in
            scrollTargetDate = nil
          }
        }
      }
    }
  }
}

private struct DayJournalRow: View {
  let day: MindDay
  let first: Bool
  let last: Bool
  let expanded: Bool
  let highlighted: Bool
  let onToggle: () -> Void
  @State private var hovered = false

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      VStack(spacing: 0) {
        Rectangle().fill(first ? .clear : Palette.line2).frame(width: 0.5, height: 9)
        ToneKnot(tone: day.tone)
        Rectangle().fill(last ? .clear : Palette.line2).frame(width: 0.5).frame(maxHeight: .infinity)
      }
      .frame(width: 10)

      VStack(alignment: .leading, spacing: expanded ? 7 : 3) {
        Button(action: onToggle) {
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(MindWords.day(day.date))
              .font(.system(size: Metrics.ui, weight: .medium))
              .foregroundStyle(Palette.ink)
            Text(day.tone.word)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(toneColor)
            if !expanded, let preview = day.felt.first {
              Text(preview)
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink3)
                .lineLimit(1)
            }
            Spacer(minLength: 6)
            if day.felt.count > 1 && !expanded {
              MindCountLabel(text: "\(day.felt.count) 句")
            }
            Image(systemName: "chevron.right")
              .font(Typeface.ui(8, weight: .semibold))
              .foregroundStyle(hovered ? Palette.wisteriaInk : Palette.ink4)
              .rotationEffect(.degrees(expanded ? 90 : 0))
          }
          .padding(.vertical, 3)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)

        if expanded {
          VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(day.felt.enumerated()), id: \.offset) { _, line in
              HerWords(text: line)
            }
          }
          .padding(.top, 1)
          .transition(.mist(blur: 4, y: -3))
        }
      }
      .padding(.horizontal, 10)
      .padding(.vertical, expanded ? 8 : 5)
      .background(
        RoundedRectangle(cornerRadius: 9)
          .fill(highlighted ? Palette.wisteriaSoft.opacity(0.68) : hovered && !expanded ? Palette.well.opacity(0.7) : .clear)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 9)
          .strokeBorder(highlighted ? Palette.wisteria.opacity(0.32) : .clear, lineWidth: 0.5)
      )
      .padding(.leading, -10)
      .padding(.bottom, last ? 4 : (expanded ? 12 : 6))
      .scrollSafeHover { hovered = $0 }
    }
    .fixedSize(horizontal: false, vertical: true)
    .animation(Motion.spring(0.28) ?? Motion.leave, value: expanded)
    .animation(Motion.hoverOut, value: hovered)
  }

  private var toneColor: Color {
    switch day.tone {
    case .bright: Palette.wisteriaInk
    case .even: Palette.ink4
    case .low: Palette.fog
    }
  }
}
