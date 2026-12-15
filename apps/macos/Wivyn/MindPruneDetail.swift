import SwiftUI
import WivynKit

// MARK: Right Pane — Borderless Change Ledger

struct PruneDetailPane: View {
  let entry: PruneEntry
  @Environment(Session.self) private var session

  var body: some View {
    switch entry {
    case .event(let event):
      EventDetailPane(event: event)
    case .change(let change):
      ChangesetDetailPane(
        ids: [change.id],
        title: change.words,
        meta: "\(change.origin.word) · \(MindWords.day(change.createdAt))\(MindWords.time(change.createdAt))",
        reverted: change.reverted,
        canRevert: !change.reverted && change.origin != .rewind,
        exploration: session.mind.exploration(of: change)
      )
    case .night(let phases):
      let reverted = phases.allSatisfy(\.reverted)
      let at = phases.first?.createdAt ?? ""
      ChangesetDetailPane(
        ids: phases.map(\.id),
        title: "睡了一觉",
        meta: "睡眠 · \(MindWords.day(at))\(MindWords.time(at)) · \(phases.count) 阶段",
        reverted: reverted,
        canRevert: !reverted,
        exploration: nil
      )
    }
  }
}

private struct EventDetailPane: View {
  let event: VisibilityEvent
  @Environment(Session.self) private var session

  var body: some View {
    let alarming = event.kind.alarming
    NativeScrollView(showsIndicators: false, tag: "mind-prune-detail") {
      VStack(alignment: .leading, spacing: 14) {
        HStack(spacing: 6) {
          Image(systemName: event.kind.symbol)
            .font(Typeface.ui(10.5, weight: .medium))
            .foregroundStyle(alarming ? Palette.rose : Palette.fog)
          Text(MindWords.day(event.at) + MindWords.time(event.at))
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink4)
        }

        Text(event.kind.word)
          .font(Typeface.greeting(19))
          .foregroundStyle(alarming ? Palette.roseInk : Palette.ink)

        if let account = event.account {
          Text(account)
            .font(.system(size: Metrics.body))
            .lineSpacing(Metrics.bodyLeading)
            .foregroundStyle(Palette.inkBody)
            .textSelection(.enabled)
            .padding(.top, 2)
        }

        if let conversationId = event.conversationId {
          MindQuietTextButton(
            title: "回到那段对话 ↗",
            tone: Palette.wisteriaInk,
            hoverTone: Palette.wisteriaHover
          ) {
            session.selection = conversationId
          }
          .padding(.leading, -6)
          .padding(.top, 4)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.top, 20)
      .padding(.bottom, 48)
    }
  }
}

private struct ChangesetDetailPane: View {
  let ids: [MindId]
  let title: String
  let meta: String
  let reverted: Bool
  let canRevert: Bool
  let exploration: Exploration?

  @Environment(Session.self) private var session

  private var isNight: Bool { ids.count > 1 }

  var body: some View {
    let mind = session.mind
    let phases = ids.reversed().compactMap { id in mind.changesets.first { $0.id == id } }
    let loaded = phases.allSatisfy { mind.details[$0.id] != nil }
    let ops = phases.flatMap { mind.detail(of: $0.id).ops }
    let rejected = phases.flatMap { mind.detail(of: $0.id).rejected }

    VStack(alignment: .leading, spacing: 0) {
      // Weightless pinned utility line (matches Memory's NodePane rhythm)
      HStack(alignment: .center, spacing: 8) {
        Text(meta)
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.ink4)
          .lineLimit(1)

        if reverted {
          Text("· 已回滚")
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink4)
        }

        Spacer(minLength: 8)

        if let exploration {
          MindQuietTextButton(
            title: "看这次探索 ↗",
            tone: Palette.wisteriaInk,
            hoverTone: Palette.wisteriaHover
          ) {
            session.openExploration(exploration.conversationId)
          }
        }

        if canRevert {
          MindQuietTextButton(
            title: isNight ? "退回这一夜" : "回滚这一步",
            symbol: "arrow.uturn.backward",
            tone: Palette.ink3,
            hoverTone: Palette.roseInk,
            accessibilityId: "mind.prune.revert"
          ) {
            WivynSoundEngine.shared.trigger(.quoteTuck)
            withAnimation(Motion.spring(0.30) ?? Motion.leave) { mind.revert(ids) }
          }
          .help(isNight
            ? "一夜的睡眠是一起退回的：退回后她会回到睡前的样子"
            : "回滚这一步会把她的心智退回到此之前；之后已经依赖它的记录会自动保留")
        }
      }
      .padding(.top, 18)
      .padding(.bottom, 12)

      NativeScrollView(showsIndicators: false, tag: "mind-prune-detail") {
        VStack(alignment: .leading, spacing: 18) {
          Text(title)
            .font(Typeface.greeting(19))
            .tracking(0.4)
            .foregroundStyle(reverted ? Palette.ink3 : Palette.ink)
            .strikethrough(reverted, color: Palette.ink4.opacity(0.6))
            .fixedSize(horizontal: false, vertical: true)

          if let refused = ids.first.flatMap({ mind.refused[$0] }) {
            Banner(symbol: "exclamationmark.triangle", text: refused, tone: Palette.rose)
          }

          if let skipped = ids.first.flatMap({ mind.skipped[$0] }) {
            SkippedNotice(skipped: skipped)
          }

          if !loaded {
            HStack(spacing: 8) {
              Spinner(size: 11)
              Text("正在读取变动…")
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink4)
            }
          } else if isNight {
            VStack(alignment: .leading, spacing: 20) {
              ForEach(Array(phases.enumerated()), id: \.element.id) { order, phase in
                VStack(alignment: .leading, spacing: 6) {
                  HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(phase.words)
                      .font(Typeface.label(Metrics.meta))
                      .foregroundStyle(Palette.ink3)
                    Text(MindWords.time(phase.createdAt))
                      .font(Typeface.ui(10.5))
                      .foregroundStyle(Palette.ink4)
                  }
                  OpDiffList(ops: mind.detail(of: phase.id).ops)
                }
                .modifier(Arrival(order: order))
              }
            }
          } else {
            OpDiffList(ops: ops)
          }

          if !rejected.isEmpty {
            RejectedPile(rejected: rejected)
              .padding(.top, 2)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 4)
        .padding(.bottom, 48)
      }
    }
    .onAppear {
      mind.readDetails(ids)
    }
  }
}

/// Borderless, scannable ledger of before/after operations separated by hairlines.
private struct OpDiffList: View {
  let ops: [OpView]

  var body: some View {
    let readable = ops.filter(\.readable)
    let hiddenCount = ops.count - readable.count

    VStack(alignment: .leading, spacing: 0) {
      if !readable.isEmpty {
        ForEach(Array(readable.enumerated()), id: \.offset) { index, op in
          OpDiffRow(op: op)
            .modifier(Arrival(order: index))
          if index < readable.count - 1 {
            Rectangle().fill(Palette.lineSoft).frame(height: 0.5)
          }
        }
      }

      if hiddenCount > 0 {
        Text(readable.isEmpty ? "只动了内部联系与索引，没有可读文字。" : "另有 \(hiddenCount) 处内部联系与索引随同更新")
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.ink4)
          .padding(.top, readable.isEmpty ? 0 : 10)
      } else if ops.isEmpty {
        Text("这一步没有留下可读的文字变动。")
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.ink4)
      }
    }
  }
}

private struct OpDiffRow: View {
  let op: OpView

  var body: some View {
    let before = op.beforeText
    let after = op.afterText
    let isAdd = before == nil && after != nil
    let isRemove = before != nil && after == nil

    HStack(alignment: .top, spacing: 10) {
      VStack(alignment: .leading, spacing: 3.5) {
        if let before, before != after {
          HStack(alignment: .firstTextBaseline, spacing: 7) {
            Text("−")
              .font(Typeface.mono(11, weight: .semibold))
              .foregroundStyle(Palette.roseInk.opacity(0.8))
              .frame(width: 10, alignment: .center)
            Text(before)
              .font(.system(size: Metrics.ui))
              .foregroundStyle(isRemove ? Palette.ink2 : Palette.ink3)
              .strikethrough(after != nil, color: Palette.ink4.opacity(0.6))
              .lineSpacing(2.5)
              .fixedSize(horizontal: false, vertical: true)
              .textSelection(.enabled)
          }
        }

        if let after {
          HStack(alignment: .firstTextBaseline, spacing: 7) {
            Text(isAdd ? "+" : "→")
              .font(Typeface.mono(11, weight: .semibold))
              .foregroundStyle(isAdd ? Palette.moss : Palette.wisteriaInk)
              .frame(width: 10, alignment: .center)
            Text(after)
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink)
              .lineSpacing(3)
              .fixedSize(horizontal: false, vertical: true)
              .textSelection(.enabled)
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      Text("\(op.module.word) · \(op.words)")
        .font(Typeface.ui(10.5))
        .foregroundStyle(Palette.ink4)
        .lineLimit(1)
        .padding(.top, 1.5)
    }
    .padding(.vertical, 9)
  }
}

/// What the checks turned away: quiet stacked tiles that fan out into hairline rows on click.
private struct RejectedPile: View {
  let rejected: [RejectedOpView]
  @State private var open = false
  @Namespace private var space

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Rectangle().fill(Palette.lineSoft).frame(height: 0.5).padding(.bottom, 4)

      Button { open.toggle() } label: {
        HStack(spacing: 7) {
          if !open {
            HStack(spacing: -4) {
              ForEach(Array(rejected.enumerated()), id: \.offset) { index, item in
                Seed(module: item.op.module).matchedGeometryEffect(id: index, in: space).zIndex(-Double(index))
              }
            }
          }
          Text(open ? "被校验剔除的提议 · \(rejected.count)" : "\(rejected.count) 条提议未过校验")
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(open ? Palette.ink3 : Palette.roseInk)
            .id(open)
            .transition(.asymmetric(insertion: .mist(blur: 3, y: 3), removal: .mist(blur: 3, y: -3)))
          Spacer(minLength: 0)
          Image(systemName: "chevron.right")
            .font(Typeface.ui(8, weight: .semibold))
            .foregroundStyle(Palette.ink4)
            .rotationEffect(.degrees(open ? 90 : 0))
        }
        .padding(.vertical, 4)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(open ? "收起被剔除的提议" : "展开被剔除的提议")
      .accessibilityIdentifier("mind.prune.rejected")

      if open {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(Array(rejected.enumerated()), id: \.offset) { index, item in
            HStack(alignment: .firstTextBaseline, spacing: 9) {
              Seed(module: item.op.module).matchedGeometryEffect(id: index, in: space)
              VStack(alignment: .leading, spacing: 2.5) {
                Text(item.op.afterText ?? item.op.beforeText ?? item.op.words)
                  .font(.system(size: Metrics.ui))
                  .foregroundStyle(Palette.ink2)
                Text(item.because)
                  .font(.system(size: Metrics.meta))
                  .foregroundStyle(Palette.roseInk)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
            .padding(.vertical, 8)
            .modifier(Arrival(order: index))

            if index < rejected.count - 1 {
              Rectangle().fill(Palette.lineSoft).frame(height: 0.5)
            }
          }
        }
      }
    }
    .animation(Motion.spring(0.32) ?? Motion.leave, value: open)
  }
}

private struct Seed: View {
  let module: MindModule

  var body: some View {
    Text(String(module.word.prefix(1)))
      .font(Typeface.label(9.5))
      .foregroundStyle(Palette.roseInk)
      .frame(width: 15, height: 15)
      .background(Palette.roseSoft.opacity(0.65), in: .rect(cornerRadius: 4))
  }
}

private struct SkippedNotice: View {
  let skipped: [RejectedOpView]

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if skipped.isEmpty {
        Label("这一步已全部退回。", systemImage: "checkmark")
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.moss)
      } else {
        Text("已退回，但以下几项因后续依赖留着没动：")
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.ink3)
        ForEach(Array(skipped.enumerated()), id: \.offset) { index, item in
          VStack(alignment: .leading, spacing: 2) {
            Text(item.op.afterText ?? item.op.beforeText ?? item.op.words)
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink2)
            Text(item.because)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink4)
              .fixedSize(horizontal: false, vertical: true)
          }
          .padding(.vertical, 4)
          .modifier(Arrival(order: index))
        }
      }
    }
    .padding(.vertical, 6)
    .transition(.mist(blur: 4))
  }
}

private struct Arrival: ViewModifier {
  let order: Int
  @State private var shown = false

  func body(content: Content) -> some View {
    content
      .modifier(Mist(blur: shown ? 0 : 3, scale: shown ? 1 : 0.99, y: shown ? 0 : 2, opacity: shown ? 1 : 0))
      .onAppear {
        withAnimation((Motion.spring(0.28) ?? Motion.leave).delay(Motion.reduce ? 0 : Double(min(order, 8)) * 0.025 * Motion.slow)) { shown = true }
      }
  }
}
