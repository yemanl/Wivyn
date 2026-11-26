import SwiftUI
import WivynKit

/// Right dock of 脉络: always-reachable open/closed concerns and filterable autonomous explorations.
struct ThreadRightDock: View {
  @Environment(Session.self) private var session
  @State private var concernTab: ConcernTab = .open
  @State private var explorationFilter: ExplorationFilter = .all

  private enum ConcernTab: Hashable {
    case open, closed
    var title: String {
      switch self {
      case .open: "惦记着"
      case .closed: "已放下"
      }
    }
  }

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
    concernTab == .open ? session.mind.openConcerns : session.mind.closedConcerns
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
    ScrollView {
      VStack(alignment: .leading, spacing: 24) {
        VStack(alignment: .leading, spacing: 10) {
          HStack(alignment: .center, spacing: 8) {
            Text("还惦记着")
              .font(Typeface.label(Metrics.label))
              .tracking(1)
              .foregroundStyle(Palette.ink2)
            if !mind.openConcerns.isEmpty {
              MindCountLabel(text: "\(mind.openConcerns.count)")
            }
            Spacer(minLength: 8)
            if !mind.closedConcerns.isEmpty {
              Choice(options: [ConcernTab.open, .closed], selection: $concernTab) {
                Text($0.title)
              }
            }
          }

          if shownConcerns.isEmpty {
            Text(concernTab == .open ? "眼下没有放不下的事。" : "还没有放下过的心事。")
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink3)
              .padding(.vertical, 10)
              .padding(.horizontal, 12)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(Palette.well.opacity(0.6), in: .rect(cornerRadius: 9))
          } else {
            VStack(spacing: 8) {
              ForEach(shownConcerns, id: \.id) { concern in
                ConcernCard(concern: concern, actionable: concernTab == .open)
              }
            }
            .animation(Motion.spring(0.32) ?? Motion.leave, value: shownConcerns.map(\.id))
          }

          if let notice = mind.releasedNotice {
            HStack(spacing: 8) {
              Image(systemName: "checkmark.circle.fill")
                .font(Typeface.ui(11))
                .foregroundStyle(Palette.moss)
              Text(notice)
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink2)
                .lineLimit(1)
              Spacer(minLength: 4)
              Button("去修枝") {
                mind.dismissReleasedNotice()
                mind.facet = .prune
              }
              .buttonStyle(.plain)
              .font(.system(size: Metrics.meta, weight: .medium))
              .foregroundStyle(Palette.wisteriaInk)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(Palette.wisteriaSoft.opacity(0.55), in: .rect(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.wisteria.opacity(0.22), lineWidth: 0.5))
            .transition(.mist(blur: 4, y: 4))
          }
        }

        Rectangle().fill(Palette.lineSoft).frame(height: 0.5)

        VStack(alignment: .leading, spacing: 10) {
          HStack(alignment: .center, spacing: 8) {
            Text("她自己去弄明白的")
              .font(Typeface.label(Metrics.label))
              .tracking(1)
              .foregroundStyle(Palette.ink2)
            if !mind.explorations.isEmpty {
              MindCountLabel(text: "\(mind.explorations.count)")
            }
            Spacer(minLength: 6)
            Button { session.openSettings(.general) } label: {
              HStack(spacing: 4) {
                Image(systemName: "slider.horizontal.3")
                  .font(Typeface.ui(9.5, weight: .medium))
                Text("预算")
                  .font(.system(size: Metrics.meta))
              }
              .foregroundStyle(Palette.ink4)
            }
            .buttonStyle(.plain)
            .help("她能花多少 Token 去探索，在 设置 · 通用 里调")
          }

          if mind.explorations.count > 3 {
            HStack(spacing: 4) {
              ForEach(ExplorationFilter.allCases, id: \.self) { option in
                if option != .live || mind.explorations.contains(where: \.live) {
                  MindFilterChip(title: option.title, active: explorationFilter == option) {
                    withAnimation(Motion.spring(0.26) ?? Motion.leave) { explorationFilter = option }
                  }
                }
              }
            }
          }

          if let error = mind.explorationError {
            Text(error)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.roseInk)
          }

          if mind.explorations.isEmpty {
            Text("她还没自己出门查过什么。闲下来有琢磨不透的事，会自己去弄明白再记在这里。")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
              .lineSpacing(3)
              .padding(.vertical, 10)
              .padding(.horizontal, 12)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(Palette.well.opacity(0.6), in: .rect(cornerRadius: 9))
          } else if filteredExplorations.isEmpty {
            Text("这一类里暂时没有探索。")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
              .padding(.vertical, 8)
          } else {
            Card {
              ForEach(filteredExplorations) { exploration in
                ExplorationRow(exploration: exploration)
              }
            }
          }
        }
      }
      .padding(.horizontal, 18)
      .padding(.top, 14)
      .padding(.bottom, 32)
    }
    .scrollIndicators(.never)
    .background(Palette.paper.opacity(0.35))
  }
}

private struct ConcernCard: View {
  let concern: ConcernView
  let actionable: Bool
  @Environment(Session.self) private var session
  @State private var hovered = false

  private var isUrgentHorizon: Bool {
    guard let raw = concern.horizonAt, let date = MindWords.date(raw) else { return false }
    return date.timeIntervalSinceNow <= 48 * 3600
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(concern.summary)
        .font(.system(size: Metrics.ui))
        .foregroundStyle(actionable ? Palette.ink : Palette.ink3)
        .lineSpacing(3)
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)

      HStack(alignment: .center, spacing: 6) {
        VStack(alignment: .leading, spacing: 4) {
          Text("等" + concern.whenToSurface + "再提")
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink3)
            .fixedSize(horizontal: false, vertical: true)

          HStack(spacing: 5) {
            if let horizon = concern.horizonAt {
              Tag(
                text: MindWords.day(horizon) + "之前",
                tone: isUrgentHorizon && actionable ? Palette.roseInk : Palette.wisteriaInk,
                ground: isUrgentHorizon && actionable ? Palette.roseSoft : Palette.wisteriaSoft
              )
            }
            if !actionable || concern.status == .surfaced {
              Tag(text: concern.status.word, tone: Palette.fog)
            }
          }
        }

        Spacer(minLength: 6)

        if actionable {
          Button("已释怀") {
            WivynSoundEngine.shared.trigger(.quoteTuck)
            withAnimation(Motion.spring(0.32) ?? Motion.leave) {
              session.mind.release(concern)
            }
          }
          .buttonStyle(QuietButton())
          .opacity(hovered ? 1 : 0.72)
          .help("告诉她这件事可以放下了")
        }
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(actionable ? Palette.surface : Palette.well.opacity(0.65), in: .rect(cornerRadius: 10))
    .overlay(
      RoundedRectangle(cornerRadius: 10)
        .strokeBorder(hovered && actionable ? Palette.line2 : Palette.line, lineWidth: 0.5)
    )
    .contentShape(.rect)
    .scrollSafeHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .transition(.asymmetric(insertion: .mist(blur: 5), removal: .mist(blur: 6, scale: 0.96, y: -6)))
  }
}

private struct ExplorationRow: View {
  let exploration: Exploration
  @Environment(Session.self) private var session

  private var resuming: Bool { session.mind.resumingExploration == exploration.conversationId }

  var body: some View {
    HStack(spacing: 9) {
      Button { session.openExploration(exploration.conversationId) } label: {
        HStack(spacing: 9) {
          MindTile(symbol: ChangesetOrigin.explore.symbol, ground: exploration.live ? Palette.wisteriaSoft : Palette.surface)
          VStack(alignment: .leading, spacing: 2) {
            Text(exploration.title)
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink)
              .lineLimit(1)
            HStack(spacing: 6) {
              if exploration.live {
                HStack(spacing: 4) { Bud(); Text("正在进行") }
                  .font(Typeface.ui(10.5))
                  .foregroundStyle(Palette.wisteriaInk)
              } else {
                Text(MindWords.day(exploration.at) + MindWords.time(exploration.at))
                  .font(Typeface.ui(10.5))
                  .foregroundStyle(Palette.ink4)
                if exploration.status == .incomplete {
                  Text("· 未完成")
                    .font(Typeface.ui(10.5))
                    .foregroundStyle(Palette.fog)
                }
              }
            }
          }
          Spacer(minLength: 4)
        }
        .frame(maxHeight: .infinity)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)

      if !exploration.live && exploration.status == .incomplete {
        Button { session.mind.resumeExploration(exploration.conversationId) } label: {
          Text(resuming ? "继续中…" : "继续")
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
            .padding(.horizontal, 8)
            .frame(height: 22)
            .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 6))
            .contentShape(.rect)
        }
        .buttonStyle(Squish(small: true))
        .disabled(session.mind.resumingExploration != nil || session.mind.state != .awake)
        .accessibilityIdentifier("mind.exploration.resume")
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 7)
    .frame(minHeight: 46)
    .modifier(Haze(radius: 0, instant: true))
    .accessibilityIdentifier("mind.exploration")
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
    HStack(alignment: .top, spacing: 12) {
      VStack(spacing: 0) {
        Rectangle().fill(first ? .clear : Palette.line2).frame(width: 0.5, height: 9)
        ToneKnot(tone: nil)
        Rectangle().fill(last ? .clear : Palette.line2).frame(width: 0.5).frame(maxHeight: .infinity)
      }
      .frame(width: 10)
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text(named).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
        Text(days.count == 1 ? "这天很安静" : "这几天很安静").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
      }
      .padding(.vertical, 5)
      .padding(.bottom, last ? 4 : 6)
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
      case .bright: Circle().fill(Palette.wisteria).frame(width: 7, height: 7)
      case .even: Circle().fill(Palette.ink4).frame(width: 5, height: 5)
      case .low: Circle().strokeBorder(Palette.fog, lineWidth: 1.2).frame(width: 7, height: 7)
      case nil: Circle().fill(Palette.line2).frame(width: 3, height: 3)
      }
    }
    .frame(width: 10, height: 10)
  }
}
