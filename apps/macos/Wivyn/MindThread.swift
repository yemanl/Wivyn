import SwiftUI
import WivynKit

/// 脉络: airy editorial spread framed in calm whitespace — compact daily journal with inline 14-day mood beads
/// on the left, and borderless high-density concerns & explorations on the right.
struct ThreadFacet: View {
  @Environment(Session.self) private var session

  @State private var toneFilter: MindDay.Tone? = nil
  @State private var dayQuery = ""
  @State private var showSearch = false
  @State private var expandAllDays = false
  @State private var showOlderDays = false
  @State private var expandedDates: Set<String> = []
  @State private var collapsedDefaultDates: Set<String> = []
  @State private var highlightedDate: String? = nil
  @State private var highlightTask: Task<Void, Never>? = nil
  @State private var scrollTargetDate: String? = nil

  private var activeDays: [MindDay] {
    session.mind.days
  }

  /// Only the latest 2 journaled days open by default so the first screen stays light and scannable.
  private var defaultExpandedDates: Set<String> {
    Set(activeDays.filter { !$0.felt.isEmpty }.prefix(2).map(\.date))
  }

  private func isDayExpanded(_ date: String) -> Bool {
    if expandAllDays || !dayQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || toneFilter != nil {
      return true
    }
    if expandedDates.contains(date) { return true }
    if defaultExpandedDates.contains(date) { return !collapsedDefaultDates.contains(date) }
    return false
  }

  private func toggleDay(_ date: String) {
    withAnimation(Motion.spring(0.26) ?? Motion.leave) {
      if isDayExpanded(date) {
        expandedDates.remove(date)
        if defaultExpandedDates.contains(date) {
          collapsedDefaultDates.insert(date)
        }
      } else {
        collapsedDefaultDates.remove(date)
        expandedDates.insert(date)
      }
    }
  }

  private func focusDay(_ day: MindDay) {
    WivynSoundEngine.shared.trigger(.pulseTap)
    if toneFilter != nil && toneFilter != day.tone {
      toneFilter = nil
    }
    if !dayQuery.isEmpty {
      dayQuery = ""
    }
    showOlderDays = true
    collapsedDefaultDates.remove(day.date)
    expandedDates.insert(day.date)
    scrollTargetDate = day.date
    highlightTask?.cancel()
    withAnimation(Motion.spring(0.26) ?? Motion.leave) {
      highlightedDate = day.date
    }
    highlightTask = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(1200))
      guard !Task.isCancelled else { return }
      withAnimation(Motion.fade(0.42)) {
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
      HStack(alignment: .top, spacing: 0) {
        DayJournalPane(
          days: activeDays,
          toneFilter: $toneFilter,
          query: $dayQuery,
          showSearch: $showSearch,
          expandAll: $expandAllDays,
          showOlder: $showOlderDays,
          highlightedDate: highlightedDate,
          scrollTargetDate: $scrollTargetDate,
          isExpanded: isDayExpanded,
          onToggleDay: toggleDay,
          onToggleExpandAll: {
            withAnimation(Motion.spring(0.26) ?? Motion.leave) {
              expandAllDays.toggle()
              if expandAllDays {
                showOlderDays = true
              } else {
                expandedDates.removeAll()
                collapsedDefaultDates.removeAll()
              }
            }
          },
          onPickDay: focusDay
        )
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(.trailing, MindLayout.columnGutter / 2)

        MindPaneDivider()

        ThreadRightDock()
          .frame(width: MindLayout.dockWidth)
          .frame(maxHeight: .infinity)
          .padding(.leading, MindLayout.columnGutter / 2)
      }
      .frame(maxWidth: MindLayout.maxWidth)
      .padding(.horizontal, MindLayout.outerPadding)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .onDisappear {
        highlightTask?.cancel()
        highlightTask = nil
      }
    }
  }
}

// MARK: Left Column — Journal & Inline Mood Strand

private struct DayJournalPane: View {
  let days: [MindDay]
  @Binding var toneFilter: MindDay.Tone?
  @Binding var query: String
  @Binding var showSearch: Bool
  @Binding var expandAll: Bool
  @Binding var showOlder: Bool
  let highlightedDate: String?
  @Binding var scrollTargetDate: String?
  let isExpanded: (String) -> Bool
  let onToggleDay: (String) -> Void
  let onToggleExpandAll: () -> Void
  let onPickDay: (MindDay) -> Void

  @Environment(Session.self) private var session
  @State private var hoveredBead: MindDay?
  @State private var scrollProxy = NativeScrollProxy()

  private static let initialKnotLimit = 10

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

  /// Recent 14 days (oldest -> newest) woven right into the journal header.
  private var ribbonDays: [MindDay] {
    Array(days.prefix(14).reversed())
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

  private var allKnots: [Knot] {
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

  private var isFiltering: Bool {
    toneFilter != nil || !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private var visibleKnots: [Knot] {
    if showOlder || expandAll || isFiltering { return allKnots }
    return Array(allKnots.prefix(Self.initialKnotLimit))
  }

  private var hiddenKnotCount: Int {
    max(0, allKnots.count - visibleKnots.count)
  }

  private var journaledCount: Int {
    filteredDays.filter { !$0.felt.isEmpty }.count
  }

  var body: some View {
    NativeScrollView(showsIndicators: false, proxy: scrollProxy, tag: "mind-thread") {
      VStack(alignment: .leading, spacing: 0) {
        headerRow
          .padding(.top, 20)
          .padding(.bottom, (showSearch || toneFilter != nil || !query.isEmpty) ? 10 : 14)

        if showSearch || toneFilter != nil || !query.isEmpty {
          filterRow
            .padding(.bottom, 14)
            .transition(.mist(blur: 4, y: -3))
        }

        if visibleKnots.isEmpty {
          VStack(alignment: .leading, spacing: 8) {
            Text(isFiltering ? "没有符合筛选的心境记录。" : "这些天还没有记下心境。")
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink3)
            if isFiltering {
              MindQuietTextButton(title: "清除筛选", tone: Palette.wisteriaInk, hoverTone: Palette.wisteriaHover) {
                withAnimation(Motion.spring(0.24) ?? Motion.leave) {
                  query = ""
                  toneFilter = nil
                }
              }
            }
          }
          .padding(.top, 8)
        } else {
          VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(visibleKnots.enumerated()), id: \.element.id) { index, knot in
              let isFirst = index == 0
              let isLast = index == visibleKnots.count - 1 && hiddenKnotCount == 0
              switch knot {
              case .day(let day):
                DayJournalRow(
                  day: day,
                  first: isFirst,
                  last: isLast,
                  expanded: isExpanded(day.date),
                  highlighted: highlightedDate == day.date,
                  onToggle: { onToggleDay(day.date) }
                )
                .id(day.date)
                .nativeScrollAnchor(day.date)
              case .quiet(let run):
                QuietRunRow(days: run, first: isFirst, last: isLast)
                  .id(knot.id)
              }
            }
          }

          if hiddenKnotCount > 0 {
            Button {
              withAnimation(Motion.spring(0.28) ?? Motion.leave) { showOlder = true }
            } label: {
              Text("再往前看")
                .font(.system(size: Metrics.meta, weight: .medium))
                .foregroundStyle(Palette.ink3)
                .padding(.vertical, 4)
            }
            .buttonStyle(.plain)
            .padding(.leading, 22)
            .padding(.top, 4)
            .accessibilityIdentifier("mind.thread.showOlder")
          }
        }
      }
      .padding(.bottom, 44)
      .animation(Motion.spring(0.26) ?? Motion.leave, value: showSearch)
      .animation(Motion.spring(0.26) ?? Motion.leave, value: toneFilter)
    }
    .onChange(of: scrollTargetDate) { _, target in
      guard let target else { return }
      scrollProxy.scrollTo(target, anchor: .top, animated: true)
      Task { @MainActor in scrollTargetDate = nil }
    }
    .onChange(of: session.mind.searchFocusNonce) { _, _ in
      if session.mind.facet == .thread {
        withAnimation(Motion.spring(0.24) ?? Motion.leave) { showSearch = true }
      }
    }
  }

  private var headerRow: some View {
    HStack(spacing: 10) {
      Text("这些天")
        .font(Typeface.label(Metrics.label))
        .tracking(0.8)
        .foregroundStyle(Palette.ink3)

      if !ribbonDays.isEmpty {
        HStack(spacing: 2.5) {
          ForEach(Array(ribbonDays.enumerated()), id: \.element.date) { idx, day in
            let isToday = idx == ribbonDays.count - 1
            let matchesTone = toneFilter == nil || (!day.felt.isEmpty && day.tone == toneFilter)
            InlineMoodBead(
              day: day,
              isToday: isToday,
              isHighlighted: highlightedDate == day.date,
              dimmed: !matchesTone,
              onHover: { inside in
                hoveredBead = inside ? day : (hoveredBead?.date == day.date ? nil : hoveredBead)
              },
              onTap: { onPickDay(day) }
            )
          }
        }
        .padding(.leading, 2)
      }

      if let hovered = hoveredBead {
        Text("\(MindWords.day(hovered.date)) · \(hovered.felt.isEmpty ? "安静" : hovered.tone.word)")
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.wisteriaInk)
          .lineLimit(1)
          .transition(.opacity)
      }

      Spacer(minLength: 8)

      HStack(spacing: 2) {
        Menu {
          Button {
            withAnimation(Motion.spring(0.24) ?? Motion.leave) { toneFilter = nil }
          } label: {
            HStack {
              Text("全部心境")
              if toneFilter == nil { Image(systemName: "checkmark") }
            }
          }
          Divider()
          ForEach([MindDay.Tone.bright, .even, .low], id: \.self) { tone in
            Button {
              withAnimation(Motion.spring(0.24) ?? Motion.leave) {
                toneFilter = toneFilter == tone ? nil : tone
              }
            } label: {
              HStack {
                Text(tone.word)
                if toneFilter == tone { Image(systemName: "checkmark") }
              }
            }
          }
        } label: {
          Color.clear.frame(width: 24, height: 24)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .overlay {
          ZStack(alignment: .topTrailing) {
            WivynIcon(
              .filter,
              size: 13,
              color: toneFilter != nil ? Palette.wisteriaInk : Palette.ink3,
              emphasized: toneFilter != nil,
              background: toneFilter != nil ? Palette.wisteriaSoft : Palette.paper
            )
            .frame(width: 24, height: 24)
            .background(toneFilter != nil ? Palette.wisteriaSoft.opacity(0.75) : .clear, in: .rect(cornerRadius: 6))
            if toneFilter != nil {
              Circle().fill(Palette.wisteria).frame(width: 4, height: 4).offset(x: -3, y: 3)
            }
          }
          .allowsHitTesting(false)
        }
        .help("按心境筛选")
        .accessibilityIdentifier("mind.thread.toneFilter")

        MindIconAction(
          symbol: "magnifyingglass",
          active: showSearch || !query.isEmpty,
          helpText: "搜索日记（⌘F）",
          accessibilityId: "mind.thread.searchToggle"
        ) {
          withAnimation(Motion.spring(0.24) ?? Motion.leave) {
            if showSearch && query.isEmpty {
              showSearch = false
            } else {
              showSearch = true
              session.mind.focusSearch()
            }
          }
        }

        if journaledCount > 2 && !isFiltering {
          MindIconAction(
            symbol: expandAll ? "rectangle.compress.vertical" : "rectangle.expand.vertical",
            active: expandAll,
            helpText: expandAll ? "收起较早日记" : "展开全部日记",
            accessibilityId: "mind.thread.expandAll",
            action: onToggleExpandAll
          )
        }
      }
    }
    .animation(Motion.hoverOut, value: hoveredBead?.date)
  }

  private var filterRow: some View {
    HStack(spacing: 8) {
      if showSearch || !query.isEmpty {
        MindSearchField(
          prompt: "搜她写下的心境…",
          text: $query,
          focusNonce: session.mind.facet == .thread ? session.mind.searchFocusNonce : 0,
          accessibilityId: "mind.thread.search"
        )
        .frame(maxWidth: 240)
      }

      if let toneFilter {
        Button {
          withAnimation(Motion.spring(0.24) ?? Motion.leave) { self.toneFilter = nil }
        } label: {
          HStack(spacing: 4) {
            Text(toneFilter.word)
            WivynIcon(.x, size: 10, color: Palette.wisteriaInk, strokeWidth: 2.0, background: Palette.wisteriaSoft)
          }
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.horizontal, 7)
          .frame(height: 22)
          .background(Palette.wisteriaSoft.opacity(0.8), in: .rect(cornerRadius: 6))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("mind.thread.clearTone")
      }

      Spacer(minLength: 0)

      if showSearch && query.isEmpty {
        MindQuietTextButton(title: "收起") {
          withAnimation(Motion.spring(0.22) ?? Motion.leave) { showSearch = false }
        }
      }
    }
  }
}
