import SwiftUI
import WivynKit

// MARK: Right Inspection & Revert Studio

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
        symbol: change.origin.symbol,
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
        symbol: ChangesetOrigin.sleep.symbol,
        title: "睡了一觉",
        meta: "睡眠整理 · \(MindWords.day(at))\(MindWords.time(at)) · \(phases.count) 个阶段",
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
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        HStack(alignment: .center, spacing: 12) {
          MindTile(
            symbol: event.kind.symbol,
            tone: alarming ? Palette.rose : Palette.fog,
            ground: alarming ? Palette.roseSoft : Palette.surface
          )
          VStack(alignment: .leading, spacing: 3) {
            Text(event.kind.word)
              .font(Typeface.greeting(18))
              .foregroundStyle(alarming ? Palette.roseInk : Palette.ink)
            Text(MindWords.day(event.at) + MindWords.time(event.at))
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink4)
          }
          Spacer(minLength: 8)
        }

        if let account = event.account {
          Text(account)
            .font(.system(size: Metrics.body))
            .lineSpacing(Metrics.bodyLeading)
            .foregroundStyle(Palette.inkBody)
            .textSelection(.enabled)
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(alarming ? Palette.roseSoft.opacity(0.55) : Palette.well, in: .rect(cornerRadius: 10))
            .overlay(
              RoundedRectangle(cornerRadius: 10)
                .strokeBorder(alarming ? Palette.rose.opacity(0.32) : Palette.lineSoft, lineWidth: 0.5)
            )
        }

        if let conversationId = event.conversationId {
          Button {
            session.selection = conversationId
          } label: {
            HStack(spacing: 6) {
              Image(systemName: "bubble.left.and.bubble.right")
                .font(Typeface.ui(10.5, weight: .medium))
              Text("回到那段对话")
            }
          }
          .buttonStyle(QuietButton())
        }
      }
      .frame(maxWidth: 580, alignment: .leading)
      .padding(.horizontal, 28)
      .padding(.top, 24)
      .padding(.bottom, 40)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .scrollIndicators(.never)
  }
}

private struct ChangesetDetailPane: View {
  let ids: [MindId]
  let symbol: String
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

    VStack(spacing: 0) {
      HStack(alignment: .center, spacing: 11) {
        MindTile(
          symbol: symbol,
          tone: reverted ? Palette.ink4 : Palette.wisteriaInk,
          ground: reverted ? Palette.well : Palette.wisteriaSoft
        )
        VStack(alignment: .leading, spacing: 2.5) {
          HStack(spacing: 8) {
            Text(title)
              .font(Typeface.greeting(17))
              .foregroundStyle(reverted ? Palette.ink3 : Palette.ink)
              .strikethrough(reverted, color: Palette.ink4.opacity(0.6))
              .lineLimit(2)
            if reverted { Tag(text: "已回滚") }
          }
          Text(meta)
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink4)
        }
        Spacer(minLength: 10)

        if let exploration {
          Button("看这次探索") { session.openExploration(exploration.conversationId) }
            .buttonStyle(QuietButton())
        }

        if canRevert {
          Button {
            WivynSoundEngine.shared.trigger(.quoteTuck)
            withAnimation(Motion.spring(0.32) ?? Motion.leave) { mind.revert(ids) }
          } label: {
            HStack(spacing: 5) {
              Image(systemName: "arrow.uturn.backward")
                .font(Typeface.ui(9.5, weight: .semibold))
              Text(isNight ? "退回这一夜" : "回滚这一步")
            }
          }
          .buttonStyle(QuietButton())
          .accessibilityIdentifier("mind.prune.revert")
          .help(isNight ? "一夜的睡眠是一起退回的：她会回到睡前的样子" : "她的心智回到这一步之前；之后已经用上它的改动会留着并在此说明")
        }
      }
      .padding(.horizontal, 28)
      .padding(.vertical, 13)
      .background(Palette.paper.opacity(0.85))

      Rectangle().fill(Palette.lineSoft).frame(height: 0.5)

      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          if let refused = ids.first.flatMap({ mind.refused[$0] }) {
            Banner(symbol: "exclamationmark.triangle", text: refused, tone: Palette.rose)
          }

          if let skipped = ids.first.flatMap({ mind.skipped[$0] }) {
            SkippedBox(skipped: skipped)
          }

          if !loaded {
            HStack(spacing: 8) {
              Spinner(size: 12)
              Text("正在展开这一步的变动细节…")
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink3)
            }
            .padding(.top, 8)
          } else if isNight {
            VStack(alignment: .leading, spacing: 16) {
              ForEach(Array(phases.enumerated()), id: \.element.id) { order, phase in
                VStack(alignment: .leading, spacing: 8) {
                  HStack(spacing: 6) {
                    Text(phase.words)
                      .font(Typeface.label(Metrics.label))
                      .foregroundStyle(Palette.ink2)
                    Text(MindWords.time(phase.createdAt))
                      .font(.system(size: Metrics.meta))
                      .foregroundStyle(Palette.ink4)
                  }
                  OpDiffList(ops: mind.detail(of: phase.id).ops)
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.surface, in: .rect(cornerRadius: 11))
                .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
                .modifier(Arrival(order: order))
              }
            }
          } else {
            OpDiffList(ops: ops)
          }

          if !rejected.isEmpty {
            RejectedPile(rejected: rejected)
              .padding(.top, 4)
          }

          if canRevert {
            Text(isNight
              ? "一夜的睡眠是一起退回的：退回后她会回到睡前的样子。"
              : "回滚这一步会把她的心智退回到此之前；之后已经依赖它的记录会自动保留，并在上方列出原因。")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink4)
              .lineSpacing(3)
              .padding(.top, 4)
          }
        }
        .frame(maxWidth: 600, alignment: .leading)
        .padding(.horizontal, 28)
        .padding(.top, 20)
        .padding(.bottom, 44)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .scrollIndicators(.never)
    }
    .onAppear {
      mind.readDetails(ids)
    }
  }
}

/// Visual before/after operation cards: crisp module badge, human summary, and restrained diff typography.
private struct OpDiffList: View {
  let ops: [OpView]

  var body: some View {
    let readable = ops.filter(\.readable)
    let hiddenCount = ops.count - readable.count

    VStack(alignment: .leading, spacing: 8) {
      if !readable.isEmpty {
        ForEach(Array(readable.enumerated()), id: \.offset) { index, op in
          OpDiffCard(op: op)
            .modifier(Arrival(order: index))
        }
      }

      if hiddenCount > 0 {
        Text(readable.isEmpty ? "只动了她内部的联系与索引，没有可直接阅读的文字。" : "另有 \(hiddenCount) 处内部联系与索引随同更新。")
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.ink4)
          .padding(.horizontal, 2)
      } else if ops.isEmpty {
        Text("这一步没有留下可读的文字变动。")
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.ink3)
      }
    }
  }
}

private struct OpDiffCard: View {
  let op: OpView

  var body: some View {
    let before = op.beforeText
    let after = op.afterText
    let isAdd = before == nil && after != nil
    let isRemove = before != nil && after == nil

    VStack(alignment: .leading, spacing: 7) {
      HStack(spacing: 7) {
        Text(op.module.word)
          .font(Typeface.label(10))
          .tracking(0.8)
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 4.5))

        Text(op.words)
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.ink2)

        Spacer(minLength: 4)

        if isAdd {
          Text("新增").font(Typeface.ui(10)).foregroundStyle(Palette.moss)
        } else if isRemove {
          Text("移除").font(Typeface.ui(10)).foregroundStyle(Palette.roseInk)
        } else {
          Text("调整").font(Typeface.ui(10)).foregroundStyle(Palette.ink4)
        }
      }

      if let before, before != after {
        HStack(alignment: .top, spacing: 7) {
          Text("−")
            .font(Typeface.mono(11, weight: .semibold))
            .foregroundStyle(Palette.roseInk.opacity(0.75))
            .frame(width: 10)
          Text(before)
            .font(.system(size: Metrics.ui))
            .foregroundStyle(Palette.ink3)
            .strikethrough(after != nil, color: Palette.ink4.opacity(0.6))
            .lineSpacing(2.5)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
        }
      }

      if let after {
        HStack(alignment: .top, spacing: 7) {
          Text(before == nil ? "+" : "→")
            .font(Typeface.mono(11, weight: .semibold))
            .foregroundStyle(before == nil ? Palette.moss : Palette.wisteriaInk)
            .frame(width: 10)
          Text(after)
            .font(.system(size: Metrics.ui))
            .foregroundStyle(Palette.ink)
            .lineSpacing(3)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
        }
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.well, in: .rect(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
  }
}

/// What the checks turned away. Closed, a small pile of tiles, one for each, marked with the part of her it was
/// for; opened, each tile goes to the head of its own row and the reason stands beside it.
private struct RejectedPile: View {
  let rejected: [RejectedOpView]
  @State private var open = false
  @Namespace private var space

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Button { open.toggle() } label: {
        HStack(spacing: 8) {
          if !open {
            HStack(spacing: -4) {
              ForEach(Array(rejected.enumerated()), id: \.offset) { index, item in
                Seed(module: item.op.module).matchedGeometryEffect(id: index, in: space).zIndex(-Double(index))
              }
            }
          }
          Text(open ? "被校验剔除的提议（\(rejected.count)）" : "有 \(rejected.count) 条提议没过校验，被剔除了")
            .font(.system(size: Metrics.label, weight: .medium))
            .foregroundStyle(open ? Palette.ink3 : Palette.ink2)
            .id(open)
            .transition(.asymmetric(insertion: .mist(blur: 4, y: 5), removal: .mist(blur: 4, y: -5)))
          Spacer(minLength: 0)
          Image(systemName: "chevron.right")
            .font(Typeface.ui(8.5, weight: .semibold))
            .foregroundStyle(Palette.ink4)
            .rotationEffect(.degrees(open ? 90 : 0))
        }
        .padding(.horizontal, 10)
        .frame(height: 30)
        .background(Palette.roseSoft.opacity(0.42), in: .rect(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.rose.opacity(0.22), lineWidth: 0.5))
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(open ? "收起被剔除的提议" : "展开被剔除的提议")

      if open {
        VStack(alignment: .leading, spacing: 8) {
          ForEach(Array(rejected.enumerated()), id: \.offset) { index, item in
            HStack(alignment: .firstTextBaseline, spacing: 10) {
              Seed(module: item.op.module).matchedGeometryEffect(id: index, in: space)
              VStack(alignment: .leading, spacing: 3) {
                Text(item.op.afterText ?? item.op.beforeText ?? item.op.words)
                  .font(.system(size: Metrics.ui))
                  .foregroundStyle(Palette.ink2)
                Text(item.because)
                  .font(.system(size: Metrics.meta))
                  .foregroundStyle(Palette.roseInk)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.surface, in: .rect(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
            .modifier(Arrival(order: index))
          }
        }
      }
    }
    .animation(Motion.spring(0.34) ?? Motion.leave, value: open)
  }
}

private struct Seed: View {
  let module: MindModule

  var body: some View {
    Text(String(module.word.prefix(1)))
      .font(Typeface.label(9.5))
      .foregroundStyle(Palette.roseInk)
      .frame(width: 16, height: 16)
      .background(Palette.surface, in: .rect(cornerRadius: 4.5))
      .overlay(RoundedRectangle(cornerRadius: 4.5).strokeBorder(Palette.rose.opacity(0.45), lineWidth: 0.5))
  }
}

private struct SkippedBox: View {
  let skipped: [RejectedOpView]

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if skipped.isEmpty {
        Label("这一步已全部退回。", systemImage: "checkmark.circle.fill")
          .font(.system(size: Metrics.label, weight: .medium))
          .foregroundStyle(Palette.moss)
      } else {
        Text("已退回，但以下几项因后续依赖留着没动：")
          .font(.system(size: Metrics.label, weight: .medium))
          .foregroundStyle(Palette.ink2)
        ForEach(Array(skipped.enumerated()), id: \.offset) { index, item in
          VStack(alignment: .leading, spacing: 3) {
            Text(item.op.afterText ?? item.op.beforeText ?? item.op.words)
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink2)
            Text(item.because)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
              .fixedSize(horizontal: false, vertical: true)
          }
          .modifier(Arrival(order: index))
        }
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.well, in: .rect(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
    .transition(.mist(blur: 5))
  }
}

private struct Arrival: ViewModifier {
  let order: Int
  @State private var shown = false

  func body(content: Content) -> some View {
    content
      .modifier(Mist(blur: shown ? 0 : 4, scale: shown ? 1 : 0.988, y: shown ? 0 : 3, opacity: shown ? 1 : 0))
      .onAppear {
        withAnimation((Motion.spring(0.30) ?? Motion.leave).delay(Motion.reduce ? 0 : Double(min(order, 8)) * 0.03 * Motion.slow)) { shown = true }
      }
  }
}
