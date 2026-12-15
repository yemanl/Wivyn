import SwiftUI
import WivynKit

/// Right column of 脉络: borderless, high-density open/closed concerns and autonomous explorations
/// sitting directly on pure paper with hairline dividers.
struct ThreadRightDock: View {
  @Environment(Session.self) private var session
  @State private var showClosedConcerns = false
  @State private var explorationFilter: ExplorationFilter = .all

  private enum ExplorationFilter: Hashable, CaseIterable {
    case all, live, incomplete, done
    var title: String {
      switch self {
      case .all: "全部"
      case .live: "进行中"
      case .incomplete: "未完成"
      case .done: "已完成"
      }
    }
  }

  private var shownConcerns: [ConcernView] {
    showClosedConcerns ? session.mind.closedConcerns : session.mind.openConcerns
  }

  private var filteredExplorations: [Exploration] {
    let all = session.mind.explorations
    switch explorationFilter {
    case .all: return all
    case .live: return all.filter { $0.live || $0.status == .live }
    case .incomplete: return all.filter { !$0.live && $0.status == .incomplete }
    case .done: return all.filter { !$0.live && $0.status == .done }
    }
  }

  var body: some View {
    let mind = session.mind
    NativeScrollView(showsIndicators: false, tag: "mind-thread-dock") {
      VStack(alignment: .leading, spacing: 28) {
        // MARK: Concerns
        VStack(alignment: .leading, spacing: 10) {
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text("还惦记着")
              .font(Typeface.label(Metrics.label))
              .tracking(0.8)
              .foregroundStyle(Palette.ink3)
            if !mind.openConcerns.isEmpty {
              MindCountLabel(text: "\(mind.openConcerns.count)")
            }
            Spacer(minLength: 6)
            if !mind.closedConcerns.isEmpty {
              MindQuietTextButton(
                title: showClosedConcerns ? "看惦记着" : "已放下 · \(mind.closedConcerns.count)",
                tone: showClosedConcerns ? Palette.wisteriaInk : Palette.ink4,
                hoverTone: Palette.ink2,
                accessibilityId: "mind.concern.toggleClosed"
              ) {
                withAnimation(Motion.spring(0.24) ?? Motion.leave) { showClosedConcerns.toggle() }
              }
            }
          }

          if shownConcerns.isEmpty {
            Text(showClosedConcerns ? "还没有放下过的心事。" : "眼下没有放不下的事。")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink4)
              .padding(.top, 2)
          } else {
            VStack(spacing: 0) {
              ForEach(Array(shownConcerns.enumerated()), id: \.element.id) { idx, concern in
                ConcernRow(concern: concern, actionable: !showClosedConcerns)
                if idx < shownConcerns.count - 1 {
                  Rectangle().fill(Palette.lineSoft).frame(height: 0.5)
                }
              }
            }
            .animation(Motion.spring(0.28) ?? Motion.leave, value: shownConcerns.map(\.id))
          }

          if let notice = mind.releasedNotice {
            HStack(spacing: 6) {
              Image(systemName: "checkmark")
                .font(Typeface.ui(9.5, weight: .semibold))
                .foregroundStyle(Palette.moss)
              Text(notice)
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink3)
                .lineLimit(1)
              Spacer(minLength: 4)
              Button("去修枝") {
                mind.dismissReleasedNotice()
                mind.facet = .prune
              }
              .buttonStyle(.plain)
              .font(.system(size: Metrics.meta, weight: .medium))
              .foregroundStyle(Palette.wisteriaInk)
              .accessibilityIdentifier("mind.concern.goPrune")
            }
            .padding(.top, 4)
            .transition(.mist(blur: 4, y: 3))
          }
        }

        // MARK: Explorations
        VStack(alignment: .leading, spacing: 10) {
          HStack(alignment: .center, spacing: 6) {
            Text("自己去弄明白的")
              .font(Typeface.label(Metrics.label))
              .tracking(0.8)
              .foregroundStyle(Palette.ink3)
            if !mind.explorations.isEmpty {
              MindCountLabel(text: "\(mind.explorations.count)")
            }
            Spacer(minLength: 6)
            MindIconAction(
              symbol: "slider.horizontal.3",
              helpText: "在 设置 · 通用 中调整探索预算",
              accessibilityId: "mind.exploration.budget"
            ) {
              session.openSettings(.general)
            }
          }

          if mind.explorations.count > 4 {
            let options = ExplorationFilter.allCases.filter { $0 != .live || mind.explorations.contains(where: \.live) }
            MindTextTabs(options: options, selection: $explorationFilter, spacing: 10, label: \.title)
          }

          if let error = mind.explorationError {
            Text(error)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.roseInk)
          }

          if mind.explorations.isEmpty {
            Text("她还没自己出门查过什么。")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink4)
              .padding(.top, 2)
          } else if filteredExplorations.isEmpty {
            Text("这一类里暂时没有探索。")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink4)
              .padding(.top, 2)
          } else {
            VStack(spacing: 0) {
              ForEach(Array(filteredExplorations.enumerated()), id: \.element.id) { idx, exploration in
                ExplorationRow(exploration: exploration)
                if idx < filteredExplorations.count - 1 {
                  Rectangle().fill(Palette.lineSoft).frame(height: 0.5)
                }
              }
            }
          }
        }
      }
      .padding(.top, 20)
      .padding(.bottom, 44)
    }
  }
}

private struct ConcernRow: View {
  let concern: ConcernView
  let actionable: Bool
  @Environment(Session.self) private var session
  @State private var hovered = false

  private var isUrgentHorizon: Bool {
    guard let raw = concern.horizonAt, let date = MindWords.date(raw) else { return false }
    return date.timeIntervalSinceNow <= 48 * 3600
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(concern.summary)
        .font(.system(size: Metrics.ui))
        .foregroundStyle(actionable ? Palette.ink : Palette.ink3)
        .lineSpacing(2.5)
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)

      HStack(alignment: .firstTextBaseline, spacing: 6) {
        HStack(spacing: 4) {
          Text("等" + concern.whenToSurface + "再提")
            .foregroundStyle(Palette.ink4)
            .lineLimit(1)
          if let horizon = concern.horizonAt {
            Text("·")
              .foregroundStyle(Palette.ink4.opacity(0.6))
            Text(MindWords.day(horizon) + "前")
              .foregroundStyle(isUrgentHorizon && actionable ? Palette.roseInk : Palette.wisteriaInk)
              .fixedSize()
          }
          if !actionable || concern.status == .surfaced {
            Text("· " + concern.status.word)
              .foregroundStyle(Palette.fog)
              .fixedSize()
          }
        }
        .font(.system(size: Metrics.meta))

        Spacer(minLength: 6)

        if actionable {
          Button("释怀") {
            WivynSoundEngine.shared.trigger(.quoteTuck)
            withAnimation(Motion.spring(0.28) ?? Motion.leave) {
              session.mind.release(concern)
            }
          }
          .buttonStyle(.plain)
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(hovered ? Palette.wisteriaInk : Palette.ink4)
          .help("告诉她这件事可以放下了")
          .accessibilityIdentifier("mind.concern.release")
        }
      }
    }
    .padding(.vertical, 10)
    .contentShape(.rect)
    .scrollSafeHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .transition(.asymmetric(insertion: .mist(blur: 4), removal: .mist(blur: 5, scale: 0.97, y: -4)))
  }
}

private struct ExplorationRow: View {
  let exploration: Exploration
  @Environment(Session.self) private var session

  private var resuming: Bool { session.mind.resumingExploration == exploration.conversationId }

  var body: some View {
    HStack(spacing: 8) {
      Button { session.openExploration(exploration.conversationId) } label: {
        HStack(spacing: 8) {
          Group {
            if exploration.live {
              Bud()
            } else {
              Image(systemName: ChangesetOrigin.explore.symbol)
                .font(Typeface.ui(10.5, weight: .medium))
                .foregroundStyle(Palette.ink4)
            }
          }
          .frame(width: 14)

          VStack(alignment: .leading, spacing: 1.5) {
            Text(exploration.title)
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink)
              .lineLimit(1)
            HStack(spacing: 5) {
              if exploration.live {
                Text("正在进行")
                  .foregroundStyle(Palette.wisteriaInk)
              } else {
                Text(MindWords.day(exploration.at) + MindWords.time(exploration.at))
                  .foregroundStyle(Palette.ink4)
                if exploration.status == .incomplete {
                  Text("· 未完成")
                    .foregroundStyle(Palette.fog)
                }
              }
            }
            .font(Typeface.ui(10.5))
          }
          Spacer(minLength: 4)
        }
        .padding(.vertical, 7)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("mind.exploration")

      if !exploration.live && exploration.status == .incomplete {
        Button { session.mind.resumeExploration(exploration.conversationId) } label: {
          Text(resuming ? "继续中…" : "继续")
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
        }
        .buttonStyle(.plain)
        .disabled(session.mind.resumingExploration != nil || session.mind.state != .awake)
        .accessibilityIdentifier("mind.exploration.resume")
      }
    }
    .padding(.horizontal, 6)
    .modifier(Haze(radius: 6, instant: true))
    .padding(.horizontal, -6)
  }
}

struct QuietRunRow: View {
  let days: [MindDay]
  let first: Bool
  let last: Bool

  var body: some View {
    let named = days.count == 1
      ? MindWords.day(days[0].date)
      : MindWords.day(days.last!.date) + "到" + MindWords.day(days[0].date)
    HStack(alignment: .top, spacing: 11) {
      VStack(spacing: 0) {
        Rectangle().fill(first ? .clear : Palette.lineSoft).frame(width: 0.5, height: 7)
        ToneKnot(tone: nil)
        Rectangle().fill(last ? .clear : Palette.lineSoft).frame(width: 0.5).frame(maxHeight: .infinity)
      }
      .frame(width: 10)
      HStack(alignment: .firstTextBaseline, spacing: 7) {
        Text(named).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
        Text(days.count == 1 ? "这天很安静" : "这几天很安静").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
      }
      .padding(.vertical, 3)
      .padding(.bottom, last ? 4 : 3)
      Spacer(minLength: 0)
    }
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .combine)
  }
}

/// How a day felt, as a knot on the vine: bright is a wisteria bead, even a small grey one, low a hollow ring in the
/// cool of `fog`. A quiet day is a point.
struct ToneKnot: View {
  let tone: MindDay.Tone?

  var body: some View {
    Group {
      switch tone {
      case .bright: Circle().fill(Palette.wisteria).frame(width: 6.5, height: 6.5)
      case .even: Circle().fill(Palette.ink4).frame(width: 4.5, height: 4.5)
      case .low: Circle().strokeBorder(Palette.fog, lineWidth: 1.15).frame(width: 6.5, height: 6.5)
      case nil: Circle().fill(Palette.line2).frame(width: 3, height: 3)
      }
    }
    .frame(width: 10, height: 10)
  }
}

struct InlineMoodBead: View {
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
              lineWidth: isHighlighted ? 1.1 : 0.65
            )
            .frame(width: isHighlighted ? 12 : 10.5, height: isHighlighted ? 12 : 10.5)
        }
        beadShape
          .scaleEffect(hovered ? 1.35 : 1.0)
      }
      .frame(width: 11, height: 16)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .opacity(dimmed ? 0.22 : 1)
    .onHover { inside in
      hovered = inside
      onHover(inside)
    }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .animation(Motion.spring(0.26) ?? Motion.leave, value: isHighlighted)
    .accessibilityLabel("\(MindWords.day(day.date)) \(day.felt.isEmpty ? "安静" : day.tone.word)")
    .accessibilityIdentifier("mind.thread.bead.\(day.date)")
  }

  @ViewBuilder private var beadShape: some View {
    if day.felt.isEmpty {
      Circle().fill(hovered ? Palette.ink3 : Palette.line2).frame(width: 3, height: 3)
    } else {
      switch day.tone {
      case .bright:
        Circle().fill(Palette.wisteria).frame(width: 5.5, height: 5.5)
      case .even:
        Circle().fill(hovered ? Palette.wisteriaInk : Palette.ink3.opacity(0.7)).frame(width: 4.5, height: 4.5)
      case .low:
        Circle()
          .fill(hovered ? Palette.fog.opacity(0.2) : .clear)
          .overlay(Circle().strokeBorder(Palette.fog, lineWidth: 1.15))
          .frame(width: 5.5, height: 5.5)
      }
    }
  }
}

struct DayJournalRow: View {
  let day: MindDay
  let first: Bool
  let last: Bool
  let expanded: Bool
  let highlighted: Bool
  let onToggle: () -> Void
  @State private var hovered = false

  var body: some View {
    HStack(alignment: .top, spacing: 11) {
      VStack(spacing: 0) {
        Rectangle().fill(first ? .clear : Palette.lineSoft).frame(width: 0.5, height: 8)
        ToneKnot(tone: day.tone)
        Rectangle().fill(last ? .clear : Palette.lineSoft).frame(width: 0.5).frame(maxHeight: .infinity)
      }
      .frame(width: 10)

      VStack(alignment: .leading, spacing: expanded ? 5 : 2) {
        Button(action: onToggle) {
          HStack(alignment: .firstTextBaseline, spacing: 7) {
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
              Text("\(day.felt.count)")
                .font(Typeface.ui(10).monospacedDigit())
                .foregroundStyle(Palette.ink4)
            }
            if hovered || expanded {
              Image(systemName: "chevron.right")
                .font(Typeface.ui(7.5, weight: .semibold))
                .foregroundStyle(hovered ? Palette.wisteriaInk : Palette.ink4.opacity(0.65))
                .rotationEffect(.degrees(expanded ? 90 : 0))
            }
          }
          .padding(.vertical, 2)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("mind.thread.day.\(day.date)")

        if expanded {
          VStack(alignment: .leading, spacing: 4.5) {
            ForEach(Array(day.felt.enumerated()), id: \.offset) { _, line in
              HerWords(text: line)
            }
          }
          .padding(.top, 1)
          .transition(.mist(blur: 3, y: -2))
        }
      }
      .padding(.horizontal, 8)
      .padding(.vertical, expanded ? 5 : 3)
      .background(
        RoundedRectangle(cornerRadius: 7)
          .fill(highlighted ? Palette.wisteriaSoft.opacity(0.6) : hovered && !expanded ? Palette.well.opacity(0.55) : .clear)
      )
      .padding(.leading, -8)
      .padding(.bottom, last ? 4 : (expanded ? 11 : 3))
      .scrollSafeHover { hovered = $0 }
    }
    .fixedSize(horizontal: false, vertical: true)
    .animation(Motion.spring(0.26) ?? Motion.leave, value: expanded)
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
