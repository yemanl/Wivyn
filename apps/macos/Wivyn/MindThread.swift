import SwiftUI
import WivynKit

/// 脉络: how her days have felt, in her own sentences; what she still carries; who she has come to think she is; and
/// the things she went off to understand by herself.
struct ThreadFacet: View {
  @Environment(Session.self) private var session

  var body: some View {
    let mind = session.mind
    MindColumn {
      if !mind.hasAnything {
        EmptyNote(title: "这里还是空的", note: "她和你说过话、睡过一觉以后，这里会记下她每天的心境、惦记的事，\n和她慢慢写出来的自己。") { EmptyView() }
      } else {
        MindSection(title: "这些天") { DayVine(days: mind.days) }
        MindSection(title: "还惦记着") { Concerns() }
        MindSection(title: "她眼里的自己") { PortraitView(portrait: mind.portrait) }
        if !mind.explorations.isEmpty {
          MindSection(title: "她自己去弄明白的") { Explorations() }
        }
      }
    }
  }
}

// MARK: Days

/// The days on a vine, newest first: each a knot coloured by how the day felt, its name, and her sentences from it.
/// Runs of quiet days are one knot. A week shows; the rest are a press away.
private struct DayVine: View {
  let days: [MindDay]
  @State private var all = false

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

  private var knots: [Knot] {
    var knots: [Knot] = []
    for day in all ? days : Array(days.prefix(7)) {
      if day.felt.isEmpty, case .quiet(let run)? = knots.last {
        knots[knots.count - 1] = .quiet(run + [day])
      } else {
        knots.append(day.felt.isEmpty ? .quiet([day]) : .day(day))
      }
    }
    return knots
  }

  var body: some View {
    let knots = knots
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(knots.enumerated()), id: \.element.id) { index, knot in
        row(knot, first: index == 0, last: index == knots.count - 1 && (all || days.count <= 7))
          .transition(.mist(blur: 5, y: -4))
      }
      if !all && days.count > 7 {
        Button("再往前看") { all = true }
          .buttonStyle(QuietButton())
          .padding(.leading, 18)
          .padding(.top, 2)
      }
    }
    .animation(Motion.reveal ?? Motion.leave, value: all)
  }

  private func row(_ knot: Knot, first: Bool, last: Bool) -> some View {
    HStack(alignment: .top, spacing: 12) {
      VStack(spacing: 0) {
        Rectangle().fill(first ? .clear : Palette.line2).frame(width: 0.5, height: 7)
        ToneKnot(tone: tone(knot))
        Rectangle().fill(last ? .clear : Palette.line2).frame(width: 0.5).frame(maxHeight: .infinity)
      }
      .frame(width: 10)
      VStack(alignment: .leading, spacing: 5) {
        switch knot {
        case .day(let day):
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(MindWords.day(day.date)).font(.system(size: Metrics.ui, weight: .medium)).foregroundStyle(Palette.ink)
            Text(day.tone.word).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
          }
          ForEach(Array(day.felt.enumerated()), id: \.offset) { _, line in HerWords(text: line) }
        case .quiet(let days):
          let named = days.count == 1 ? MindWords.day(days[0].date) : MindWords.day(days.last!.date) + "到" + MindWords.day(days[0].date)
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(named).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3)
            Text(days.count == 1 ? "这天很安静" : "这几天很安静").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
          }
        }
      }
      .padding(.bottom, last ? 4 : 18)
      Spacer(minLength: 0)
    }
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .combine)
  }

  private func tone(_ knot: Knot) -> MindDay.Tone? {
    if case .day(let day) = knot { day.tone } else { nil }
  }
}

/// How a day felt, as a knot on the vine: bright is a wisteria bead, even a small grey one, low a hollow ring in the
/// cool of `fog`. A quiet day is a point.
private struct ToneKnot: View {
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

// MARK: Concerns

/// What she still carries: each with when she means to bring it up and, if it has one, by when. The owner can tell
/// her it may be let go.
private struct Concerns: View {
  @Environment(Session.self) private var session

  var body: some View {
    let concerns = session.mind.openConcerns
    Group {
      if concerns.isEmpty {
        Text("眼下没有放不下的事。").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3).padding(.horizontal, 2)
      } else {
        Card {
          ForEach(concerns, id: \.id) { concern in ConcernRow(concern: concern) }
        }
      }
    }
    .animation(Motion.spring(0.32) ?? Motion.leave, value: concerns.map(\.id))
  }
}

private struct ConcernRow: View {
  let concern: ConcernView
  @Environment(Session.self) private var session
  @State private var hovered = false

  var body: some View {
    HStack(alignment: .top, spacing: 14) {
      VStack(alignment: .leading, spacing: 5) {
        Text(concern.summary).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink).lineSpacing(3)
          .fixedSize(horizontal: false, vertical: true)
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text("等" + concern.whenToSurface + "再提").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
            .fixedSize(horizontal: false, vertical: true)
          if let horizon = concern.horizonAt { Tag(text: MindWords.day(horizon) + "之前") }
          if concern.status == .surfaced { Tag(text: concern.status.word, tone: Palette.fog) }
        }
      }
      Spacer(minLength: 8)
      Button("已释怀") { withAnimation(Motion.spring(0.32) ?? Motion.leave) { session.mind.release(concern) } }
        .buttonStyle(QuietButton())
        .opacity(hovered ? 1 : 0.55)
        .help("告诉她这件事可以放下了")
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 11)
    .contentShape(.rect)
    .scrollSafeHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .transition(.asymmetric(insertion: .mist(blur: 5), removal: .mist(blur: 6, scale: 0.98)))
  }
}

// MARK: Portrait

/// Who she says she is, what she says the two of them are, and the leanings that have grown out of what happened to
/// her. Rebuilt in her sleep, never typed in by anyone.
private struct PortraitView: View {
  let portrait: Portrait?

  var body: some View {
    let narrative = portrait?.narrative ?? ""
    let relationship = portrait?.relationship.summary ?? ""
    let held = portrait?.dispositions.filter { $0.status == .held } ?? []
    VStack(alignment: .leading, spacing: 22) {
      if narrative.isEmpty {
        Text("她才来不久，还说不出自己是什么样的。等她睡过几觉，这里会慢慢有字。")
          .font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3).lineSpacing(3).padding(.horizontal, 2)
      } else {
        HerWords(text: narrative, tone: Palette.inkBody).padding(.horizontal, 2)
      }
      if !relationship.isEmpty {
        VStack(alignment: .leading, spacing: 7) {
          Text("我们之间").font(Typeface.label(Metrics.meta)).tracking(1).foregroundStyle(Palette.ink4)
          HerWords(text: relationship)
        }
        .padding(.horizontal, 2)
      }
      if !held.isEmpty {
        VStack(alignment: .leading, spacing: 9) {
          Text("慢慢长出来的").font(Typeface.label(Metrics.meta)).tracking(1).foregroundStyle(Palette.ink4)
          Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 14, verticalSpacing: 7) {
            ForEach(DispositionView.Kind.allCases, id: \.self) { kind in
              let lines = held.filter { $0.kind == kind }
              if !lines.isEmpty {
                GridRow {
                  Text(kind.word).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
                  VStack(alignment: .leading, spacing: 5) {
                    ForEach(lines, id: \.id) { line in
                      Text(line.statement).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true)
                    }
                  }
                }
              }
            }
          }
        }
        .padding(.horizontal, 2)
      }
    }
  }
}

// MARK: Explorations

/// Her own explorations: conversations she opened to understand something, kept here rather than among the owner's.
private struct Explorations: View {
  @Environment(Session.self) private var session

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Card {
        ForEach(session.mind.explorations) { exploration in ExplorationRow(exploration: exploration) }
      }
      if let error = session.mind.explorationError {
        Text(error)
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.roseInk)
          .padding(.horizontal, 2)
      }
      Button { session.openSettings(.general) } label: {
        Text("她能花多少 Token 去探索，在 设置 · 通用 里调")
          .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
      }
      .buttonStyle(.plain)
      .padding(.horizontal, 2)
    }
  }
}

private struct ExplorationRow: View {
  let exploration: Exploration
  @Environment(Session.self) private var session

  private var resuming: Bool { session.mind.resumingExploration == exploration.conversationId }

  var body: some View {
    HStack(spacing: 10) {
      Button { session.openExploration(exploration.conversationId) } label: {
        HStack(spacing: 10) {
          MindTile(symbol: ChangesetOrigin.explore.symbol, ground: exploration.live ? Palette.wisteriaSoft : Palette.surface)
          Text(exploration.title).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink).lineLimit(1)
          Spacer(minLength: 8)
        }
        .frame(maxHeight: .infinity)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      if exploration.live {
        HStack(spacing: 5) { Bud(); Text("正在进行") }
          .font(.system(size: Metrics.meta)).foregroundStyle(Palette.wisteriaInk)
      } else {
        if exploration.status == .incomplete {
          Text("未完成")
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink4)
          Button { session.mind.resumeExploration(exploration.conversationId) } label: {
            Text(resuming ? "正在继续…" : "继续探索")
              .font(.system(size: Metrics.meta, weight: .medium))
              .foregroundStyle(Palette.wisteriaInk)
              .padding(.horizontal, 8)
              .frame(height: 22)
              .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 6))
              .contentShape(.rect)
          }
          .buttonStyle(Squish())
          .disabled(session.mind.resumingExploration != nil || session.mind.state != .awake)
          .accessibilityIdentifier("mind.exploration.resume")
        }
        Text(MindWords.day(exploration.at) + MindWords.time(exploration.at))
          .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
      }
    }
    .padding(.horizontal, 12)
    .frame(height: 40)
    .modifier(Haze(radius: 0, instant: true))
    .accessibilityIdentifier("mind.exploration")
  }
}
