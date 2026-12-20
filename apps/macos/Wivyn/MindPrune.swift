import SwiftUI
import WivynKit

/// 修枝: framed timeline & borderless change ledger — mirrors 记忆's exact proportions so switching
/// facets feels calm and structurally steady.
struct PruneFacet: View {
  @Environment(Session.self) private var session

  var body: some View {
    let mind = session.mind
    if mind.changesets.isEmpty && mind.events.isEmpty {
      MindColumn {
        EmptyNote(title: "还没有变化", note: "她每记下、想通或放下一件事，这里就多一行。\n哪一步不对，可以单独把它退回去。") { EmptyView() }
      }
    } else {
      HStack(alignment: .top, spacing: 0) {
        PruneList()
          .frame(width: MindLayout.indexWidth)
          .padding(.trailing, MindLayout.columnGutter / 2)

        MindPaneDivider()

        Group {
          if let selected = mind.selectedPruneEntry {
            PruneDetailPane(entry: selected)
              .id(selected.id)
              .transition(.asymmetric(insertion: .mist(blur: 3, scale: 0.996), removal: .opacity.animation(Motion.leave)))
          } else {
            Text("这一筛选下暂时没有变化记录")
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink4)
              .frame(maxWidth: .infinity, maxHeight: .infinity)
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(.leading, MindLayout.columnGutter / 2)
        .animation(Motion.spring(0.26) ?? Motion.leave, value: mind.selectedPruneEntry?.id)
      }
      .frame(maxWidth: MindLayout.maxWidth)
      .padding(.horizontal, MindLayout.outerPadding)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .onAppear {
        mind.ensurePruneSelection()
      }
    }
  }
}

// MARK: Left Timeline List

private struct PruneList: View {
  @Environment(Session.self) private var session
  @FocusState private var listFocused: Bool
  @State private var scrollProxy = NativeScrollProxy()

  private static let origins: [ChangesetOrigin?] = [nil, .turn, .sleep, .tool, .owner, .explore]

  private func groupedByDay(_ entries: [PruneEntry]) -> [(day: String, entries: [PruneEntry])] {
    var groups: [(day: String, entries: [PruneEntry])] = []
    for entry in entries {
      let day = MindWords.day(entry.at)
      if groups.last?.day == day {
        groups[groups.count - 1].entries.append(entry)
      } else {
        groups.append((day, [entry]))
      }
    }
    return groups
  }

  private func alarmWords(_ alarms: [VisibilityEvent]) -> String {
    let kinds = Set(alarms.map(\.kind))
    return switch (kinds.contains(.tamper), kinds.contains(.escape)) {
    case (true, true): "心智库曾被外部修改，且有探索越界被拦"
    case (true, false): "心智库在 Wivyn 之外被修改过"
    default: "有探索想越出沙盒，已被拦下"
    }
  }

  var body: some View {
    @Bindable var mind = session.mind
    let entries = mind.filteredEntries
    let groups = groupedByDay(entries)
    let activeId = mind.selectedPruneEntry?.id

    VStack(alignment: .leading, spacing: 9) {
      // Row 1: slim search + quiet count
      HStack(spacing: 8) {
        MindSearchField(
          prompt: "搜变更…",
          text: $mind.pruneQuery,
          focusNonce: mind.facet == .prune ? mind.searchFocusNonce : 0,
          accessibilityId: "mind.prune.search",
          onSubmit: { listFocused = true }
        )
        MindCountLabel(text: mind.moreChangesets != nil ? "\(entries.count)+" : "\(entries.count)")
      }

      // Row 2: borderless origin tabs
      MindTextTabs(
        options: Self.origins,
        selection: $mind.origin,
        spacing: 9,
        label: { $0?.word ?? "全部" },
        identifier: { "mind.prune.origin.\($0?.rawValue ?? "all")" }
      )
      .padding(.horizontal, 1)

      if !mind.alarms.isEmpty {
        Button {
          mind.origin = nil
          mind.pruneQuery = ""
          if let first = mind.alarms.first {
            mind.selectPrune(.event(first))
          }
        } label: {
          HStack(spacing: 6) {
            WivynIcon(.shieldAlert, size: 12.5, color: Palette.rose, emphasized: true, background: Palette.roseSoft)
            Text(alarmWords(mind.alarms))
              .font(.system(size: Metrics.meta, weight: .medium))
              .foregroundStyle(Palette.roseInk)
              .lineLimit(1)
            Spacer(minLength: 4)
            Text("查看")
              .font(Typeface.ui(10, weight: .medium))
              .foregroundStyle(Palette.roseInk)
          }
          .padding(.horizontal, 8)
          .padding(.vertical, 6)
          .background(Palette.roseSoft.opacity(0.68), in: .rect(cornerRadius: 6.5))
          .contentShape(.rect)
        }
        .buttonStyle(Squish(small: true))
        .accessibilityIdentifier("mind.prune.alarmBanner")
      }

      NativeScrollView(showsIndicators: false, proxy: scrollProxy, tag: "mind-prune-list") {
        VStack(alignment: .leading, spacing: 1) {
          if groups.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
              Text("没有找到匹配的记录。")
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink4)
              if mind.origin != nil || !mind.pruneQuery.isEmpty {
                MindQuietTextButton(title: "清空筛选", tone: Palette.wisteriaInk, hoverTone: Palette.wisteriaHover) {
                  mind.origin = nil
                  mind.pruneQuery = ""
                }
              }
            }
            .padding(.horizontal, 4)
            .padding(.top, 10)
          } else {
            ForEach(Array(groups.enumerated()), id: \.offset) { groupIdx, group in
              Text(group.day.isEmpty ? "更早" : group.day)
                .font(Typeface.ui(10.5, weight: .medium))
                .foregroundStyle(Palette.ink4)
                .padding(.horizontal, 8)
                .padding(.top, groupIdx == 0 ? 2 : 12)
                .padding(.bottom, 3)

              ForEach(group.entries) { entry in
                PruneListRow(entry: entry, selected: entry.id == activeId)
                  .id(entry.id)
                  .nativeScrollAnchor(entry.id)
              }
            }

            if mind.moreChangesets != nil {
              Button("再往前看") { mind.findMoreChangesets() }
                .buttonStyle(.plain)
                .font(.system(size: Metrics.meta, weight: .medium))
                .foregroundStyle(Palette.ink3)
                .padding(.horizontal, 8)
                .padding(.top, 10)
                .onAppear { mind.findMoreChangesets() }
            }
          }
        }
        .modifier(SlipTrack())
        .padding(.bottom, 28)
      }
      .onChange(of: activeId) { _, id in
        guard let id else { return }
        scrollProxy.scrollTo(id, anchor: .center, animated: true)
      }
      .focusable()
      .focused($listFocused)
      .focusEffectDisabled()
      .onKeyPress(.upArrow) { mind.stepPrune(-1); return .handled }
      .onKeyPress(.downArrow) { mind.stepPrune(1); return .handled }
    }
    .padding(.top, 18)
  }
}

private struct PruneListRow: View {
  let entry: PruneEntry
  let selected: Bool
  @Environment(Session.self) private var session

  private var isAlarmingEvent: Bool {
    if case .event(let event) = entry { return event.kind.alarming }
    return false
  }

  private var iconTone: Color {
    if isAlarmingEvent { return Palette.rose }
    if entry.isReverted { return Palette.ink4.opacity(0.6) }
    if case .event = entry { return Palette.fog }
    return selected ? Palette.wisteriaInk : Palette.ink4
  }

  var body: some View {
    Button {
      session.mind.selectPrune(entry)
    } label: {
      HStack(alignment: .top, spacing: 7) {
        WivynIcon(
          WivynIconMapper.lineName(for: entry.symbol),
          size: 12.5,
          color: iconTone,
          emphasized: selected || isAlarmingEvent,
          background: selected ? Palette.surface : Palette.paper
        )
        .frame(width: 14, height: 16)
        .padding(.top, 1)

        VStack(alignment: .leading, spacing: 2) {
          HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text(entry.titleWords)
              .font(.system(size: Metrics.ui, weight: selected || isAlarmingEvent ? .medium : .regular))
              .foregroundStyle(isAlarmingEvent ? Palette.roseInk : entry.isReverted ? Palette.ink4 : Palette.ink)
              .strikethrough(entry.isReverted, color: Palette.ink4.opacity(0.55))
              .lineLimit(1)
            Spacer(minLength: 4)
            if entry.isReverted {
              Text("已回滚")
                .font(Typeface.ui(9.5))
                .foregroundStyle(Palette.ink4)
            }
            Text(MindWords.time(entry.at))
              .font(Typeface.ui(10))
              .foregroundStyle(Palette.ink4)
          }

          if let sub = entry.subtitleWords {
            Text(sub)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
          } else if case .night(let phases) = entry {
            Text("\(phases.count) 个睡眠阶段")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
          }
        }
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 6.5)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(isAlarmingEvent && !selected ? Palette.roseSoft.opacity(0.42) : .clear, in: .rect(cornerRadius: 7))
      .modifier(Haze(active: !selected, instant: true))
      .slipMark(selected ? entry.id : nil)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
    .accessibilityIdentifier("mind.prune.row.\(entry.id)")
  }
}
