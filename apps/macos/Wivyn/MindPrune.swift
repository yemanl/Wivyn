import SwiftUI
import WivynKit

/// 修枝: a master-detail journal workbench for inspecting and selectively reverting mind changes.
/// Left pane keeps hundreds of changesets scannable by origin and keyword without accordion jumps;
/// right pane (`MindPruneDetail.swift`) inspects every phase, before/after operation diff, rejected proposal, and revert action.
struct PruneFacet: View {
  @Environment(Session.self) private var session

  var body: some View {
    let mind = session.mind
    if mind.changesets.isEmpty && mind.events.isEmpty {
      MindColumn {
        EmptyNote(title: "还没有变化", note: "她每记下、想通或放下一件事，这里就多一行。\n哪一步不对，可以单独把它退回去。") { EmptyView() }
      }
    } else {
      HStack(spacing: 0) {
        PruneList()
          .frame(width: 336)

        MindPaneDivider()

        Group {
          if let selected = mind.selectedPruneEntry {
            PruneDetailPane(entry: selected)
              .id(selected.id)
              .transition(.asymmetric(insertion: .mist(blur: 4, scale: 0.996), removal: .opacity.animation(Motion.leave)))
          } else {
            VStack(spacing: 8) {
              Image(systemName: "scissors")
                .font(Typeface.ui(20, weight: .light))
                .foregroundStyle(Palette.ink4)
              Text("这一筛选下暂时没有变化记录")
                .font(.system(size: Metrics.ui))
                .foregroundStyle(Palette.ink3)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(Motion.spring(0.28) ?? Motion.leave, value: mind.selectedPruneEntry?.id)
      }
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

    VStack(alignment: .leading, spacing: 8) {
      MindSearchField(
        prompt: "搜变更或事件（⌘F）",
        text: $mind.pruneQuery,
        focusNonce: mind.facet == .prune ? mind.searchFocusNonce : 0,
        onSubmit: { listFocused = true }
      )

      PruneOriginChoice(options: Self.origins, selection: $mind.origin)

      if !mind.alarms.isEmpty {
        Button {
          mind.origin = nil
          mind.pruneQuery = ""
          if let first = mind.alarms.first {
            mind.selectPrune(.event(first))
          }
        } label: {
          HStack(spacing: 8) {
            Image(systemName: "exclamationmark.shield.fill")
              .font(Typeface.ui(11))
              .foregroundStyle(Palette.rose)
            Text(alarmWords(mind.alarms))
              .font(.system(size: Metrics.meta, weight: .medium))
              .foregroundStyle(Palette.roseInk)
              .lineLimit(1)
            Spacer(minLength: 4)
            Text("查看")
              .font(Typeface.ui(10.5, weight: .medium))
              .foregroundStyle(Palette.roseInk)
          }
          .padding(.horizontal, 10)
          .padding(.vertical, 7)
          .background(Palette.roseSoft, in: .rect(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.rose.opacity(0.28), lineWidth: 0.5))
          .contentShape(.rect)
        }
        .buttonStyle(Squish())
      }

      HStack(spacing: 8) {
        let countText = mind.moreChangesets != nil && mind.pruneQuery.isEmpty && mind.origin == nil
          ? "已载入 \(entries.count)+ 条"
          : "\(entries.count) 条变化"
        MindCountLabel(text: countText)
        Spacer(minLength: 4)
        if mind.origin != nil || !mind.pruneQuery.isEmpty {
          Button("重置筛选") {
            withAnimation(Motion.spring(0.24) ?? Motion.leave) {
              mind.origin = nil
              mind.pruneQuery = ""
            }
          }
          .buttonStyle(.plain)
          .font(Typeface.ui(10.5, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
        }
      }
      .padding(.horizontal, 2)

      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 2) {
            if entries.isEmpty {
              Text("这一类里暂时没有匹配的变化。")
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink3)
                .padding(.horizontal, 8)
                .padding(.top, 12)
            } else {
              ForEach(groups, id: \.day) { group in
                HStack(spacing: 6) {
                  Text(group.day)
                    .font(Typeface.label(10.5))
                    .tracking(0.8)
                    .foregroundStyle(Palette.ink4)
                  Rectangle()
                    .fill(Palette.lineSoft)
                    .frame(height: 0.5)
                }
                .padding(.horizontal, 6)
                .padding(.top, group.day == groups.first?.day ? 4 : 12)
                .padding(.bottom, 3)

                ForEach(group.entries) { entry in
                  PruneListRow(entry: entry, selected: activeId == entry.id)
                    .id(entry.id)
                    .onAppear {
                      if entry.id == entries.last?.id { mind.findMoreChangesets() }
                    }
                }
              }
            }
          }
          .modifier(SlipTrack())
          .padding(.bottom, 18)
        }
        .scrollIndicators(.never)
        .onChange(of: activeId) { _, id in
          guard let id else { return }
          withAnimation(Motion.reveal) { proxy.scrollTo(id) }
        }
      }
      .focusable()
      .focused($listFocused)
      .focusEffectDisabled()
      .onKeyPress(.upArrow) { mind.stepPrune(-1); return .handled }
      .onKeyPress(.downArrow) { mind.stepPrune(1); return .handled }
    }
    .padding(.horizontal, 12)
    .padding(.top, 12)
  }
}

/// Compact horizontal SlipTrack filter tailored for 6 origin items in the 336pt column.
private struct PruneOriginChoice: View {
  let options: [ChangesetOrigin?]
  @Binding var selection: ChangesetOrigin?
  @State private var hovered: ChangesetOrigin??

  var body: some View {
    HStack(spacing: 1) {
      ForEach(options, id: \.self) { option in
        let active = option == selection
        let over = hovered == option
        Button { selection = option } label: {
          Text(option?.word ?? "全部")
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(active ? Palette.ink : over ? Palette.ink2 : Palette.ink3)
            .frame(maxWidth: .infinity)
            .frame(height: 22)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .slipMark(active ? option : nil)
        .onHover { hovered = $0 ? option : hovered == option ? nil : hovered }
        .accessibilityAddTraits(active ? .isSelected : [])
      }
    }
    .modifier(SlipTrack(axis: .horizontal))
    .padding(2)
    .background(Palette.well, in: .rect(cornerRadius: 8.5))
    .overlay(RoundedRectangle(cornerRadius: 8.5).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
    .animation(Motion.hoverOut, value: selection)
    .animation(Motion.hoverOut, value: hovered)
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

  private var tileTone: Color {
    if isAlarmingEvent { return Palette.rose }
    if entry.isReverted { return Palette.ink4 }
    if case .event = entry { return Palette.fog }
    return selected ? Palette.wisteriaInk : Palette.ink3
  }

  private var tileGround: Color {
    if isAlarmingEvent { return Palette.roseSoft }
    if selected { return Palette.wisteriaSoft }
    return Palette.surface
  }

  var body: some View {
    Button {
      session.mind.selectPrune(entry)
    } label: {
      HStack(alignment: .top, spacing: 9) {
        MindTile(symbol: entry.symbol, tone: tileTone, ground: tileGround)
          .padding(.top, 1)

        VStack(alignment: .leading, spacing: 2.5) {
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(entry.titleWords)
              .font(.system(size: Metrics.ui, weight: selected || isAlarmingEvent ? .medium : .regular))
              .foregroundStyle(isAlarmingEvent ? Palette.roseInk : entry.isReverted ? Palette.ink4 : Palette.ink)
              .strikethrough(entry.isReverted, color: Palette.ink4.opacity(0.6))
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
      .padding(.horizontal, 9)
      .padding(.vertical, 7.5)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(isAlarmingEvent && !selected ? Palette.roseSoft.opacity(0.45) : .clear, in: .rect(cornerRadius: 7))
      .modifier(Haze(active: !selected, instant: true))
      .slipMark(selected ? entry.id : nil)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}
