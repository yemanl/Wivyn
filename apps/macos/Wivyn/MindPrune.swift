import SwiftUI
import WivynKit

/// 修枝: every change to her mind, newest first, told apart by where it came from (a turn, her sleep, a tool, the
/// owner, an exploration). Each opens onto what it changed and what the checks turned away, and each can be taken
/// back on its own. What the owner must see — her library edited outside Wivyn, an exploration leaving its sandbox —
/// stands in the timeline at the moment it happened.
struct PruneFacet: View {
  @Environment(Session.self) private var session

  private static let origins: [ChangesetOrigin?] = [nil, .turn, .sleep, .tool, .owner, .explore]

  var body: some View {
    @Bindable var mind = session.mind
    let entries = mind.entries
    MindColumn {
      if mind.changesets.isEmpty && mind.events.isEmpty {
        EmptyNote(title: "还没有变化", note: "她每记下、想通或放下一件事，这里就多一行。\n哪一步不对，可以单独把它退回去。") { EmptyView() }
      } else {
        Choice(options: Self.origins, selection: $mind.origin) { Text($0?.word ?? "全部") }
          .padding(.bottom, 16)
        if !mind.alarms.isEmpty && mind.origin == nil {
          Banner(symbol: "exclamationmark.shield", text: alarmWords(mind.alarms), tone: Palette.rose)
            .padding(.bottom, 22)
        }
        if entries.isEmpty {
          Text("这一类还没有变化。").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3).padding(.horizontal, 2)
        }
        ForEach(days(entries), id: \.day) { group in
          MindSection(title: group.day) {
            VStack(alignment: .leading, spacing: 2) {
              ForEach(group.entries) { entry in
                PruneRow(entry: entry).onAppear { if entry.id == entries.last?.id { mind.findMoreChangesets() } }
              }
            }
          }
          .padding(.bottom, -8)
        }
      }
    }
    .animation(Motion.spring(0.3) ?? Motion.leave, value: mind.origin)
  }

  private func days(_ entries: [PruneEntry]) -> [(day: String, entries: [PruneEntry])] {
    var groups: [(day: String, entries: [PruneEntry])] = []
    for entry in entries {
      let day = MindWords.day(entry.at)
      if groups.last?.day == day { groups[groups.count - 1].entries.append(entry) } else { groups.append((day, [entry])) }
    }
    return groups
  }

  private func alarmWords(_ alarms: [VisibilityEvent]) -> String {
    let kinds = Set(alarms.map(\.kind))
    return switch (kinds.contains(.tamper), kinds.contains(.escape)) {
    case (true, true): "她的心智库在 Wivyn 之外被改过，也有探索想越出沙盒。都在下面标出来了。"
    case (true, false): "她的心智库在 Wivyn 之外被改过，下面标出来了。"
    default: "有探索想越出她的沙盒，被拦下了，下面标出来了。"
    }
  }
}

// MARK: Rows

/// One row of the timeline. Closed it is a line; opened it becomes a shallow well, as a run of steps does, and what
/// it changed comes into focus line after line.
private struct PruneRow: View {
  let entry: PruneEntry
  @Environment(Session.self) private var session

  private var open: Bool { session.mind.expanded == entry.id }

  var body: some View {
    switch entry {
    case .event(let event): EventRow(event: event)
    case .change(let change):
      fold(header: header(change.origin.symbol, change.words, nil, change.reverted, session.mind.exploration(of: change)), ids: [change.id], reverted: change.reverted)
        // What an exploration row leads to is in its ops, so they are read before it is opened.
        .onAppear { if change.origin == .explore { session.mind.readDetails([change.id]) } }
    case .night(let phases):
      let reverted = phases.allSatisfy(\.reverted)
      fold(header: header(ChangesetOrigin.sleep.symbol, "睡了一觉", phases.reversed().map(\.words).joined(separator: "；"), reverted, nil),
        ids: phases.map(\.id), reverted: reverted)
    }
  }

  private func fold(header: some View, ids: [MindId], reverted: Bool) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        session.mind.expanded = open ? nil : entry.id
      } label: { header }
        .buttonStyle(.plain)
        .accessibilityValue(open ? "已展开" : "已收起")
      if open {
        ChangeDetail(ids: ids, reverted: reverted)
          .padding(.horizontal, 12).padding(.top, 2).padding(.bottom, 12)
          .transition(.opacity)
      }
    }
    .background(Palette.well.opacity(open ? 1 : 0), in: .rect(cornerRadius: Metrics.traceRadius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.traceRadius).strokeBorder(Palette.line.opacity(open ? 1 : 0), lineWidth: 0.5))
    .clipShape(.rect(cornerRadius: Metrics.traceRadius))
    .padding(.horizontal, -8)
    .animation(open ? Motion.spring(0.34) ?? Motion.leave : Motion.spring(0.24) ?? Motion.leave, value: open)
  }

  private func header(_ symbol: String, _ summary: String, _ note: String?, _ reverted: Bool, _ exploration: Exploration?) -> some View {
    HStack(alignment: .center, spacing: 10) {
      MindTile(symbol: symbol, tone: reverted ? Palette.ink4 : Palette.wisteriaInk)
      VStack(alignment: .leading, spacing: 2) {
        Text(summary)
          .font(.system(size: Metrics.ui))
          .foregroundStyle(reverted ? Palette.ink4 : Palette.ink)
          .strikethrough(reverted, color: Palette.ink4.opacity(0.6))
          .lineLimit(2)
        if let note, !open {
          Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3).lineLimit(1)
            .transition(.mist(blur: 3))
        }
      }
      Spacer(minLength: 12)
      if reverted { Tag(text: "已回滚") }
      if let exploration, !open {
        Button("看这次探索") { session.openExploration(exploration.conversationId) }
          .buttonStyle(.plain)
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
      }
      Text(MindWords.time(entry.at)).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 7)
    .frame(minHeight: Metrics.traceHeader)
    .modifier(Haze(radius: 9, instant: true))
    .contentShape(.rect)
  }
}

/// What one changeset, or one night, changed; what the checks turned away and why; and the way to take it back.
private struct ChangeDetail: View {
  let ids: [MindId]
  let reverted: Bool
  @Environment(Session.self) private var session

  private var night: Bool { ids.count > 1 }

  var body: some View {
    let mind = session.mind
    let phases = ids.reversed().compactMap { id in mind.changesets.first { $0.id == id } }
    let loaded = phases.allSatisfy { mind.details[$0.id] != nil }
    let ops = phases.flatMap { mind.detail(of: $0.id).ops }
    let rejected = phases.flatMap { mind.detail(of: $0.id).rejected }
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 10) {
        if night {
          ForEach(Array(phases.enumerated()), id: \.element.id) { order, phase in
            VStack(alignment: .leading, spacing: 8) {
              Text(phase.words).font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.ink2)
              if mind.details[phase.id] != nil { OpLines(ops: mind.detail(of: phase.id).ops, order: order * 2) }
            }
            .modifier(Arrival(order: order * 2))
          }
        } else if loaded {
          OpLines(ops: ops, order: 0)
        }
      }
      .padding(.top, 6)

      if !rejected.isEmpty {
        RejectedPile(rejected: rejected).padding(.top, 14)
      }

      if let skipped = ids.first.flatMap({ mind.skipped[$0] }) {
        Skipped(skipped: skipped).padding(.top, 14)
      }

      if !reverted, phases.first?.origin != .rewind {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
          Button(night ? "退回这一夜" : "回滚这一步") {
            withAnimation(Motion.spring(0.32) ?? Motion.leave) { mind.revert(ids) }
          }
          .buttonStyle(QuietButton())
          .accessibilityIdentifier("mind.prune.revert")
          if let refused = ids.first.flatMap({ mind.refused[$0] }) {
            Text(refused).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk)
          } else {
            Text(night ? "一夜的睡眠是一起退回的：她会回到睡前的样子。" : "她的心智回到这一步之前；之后已经用上它的改动会留着，并在这里说明。")
              .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        .padding(.leading, -9)
        .padding(.top, 14)
      }
    }
    .onAppear { mind.readDetails(ids) }
  }
}

/// The ops of a changeset that have words in them, then a quiet line for the links and indexes that changed with them.
private struct OpLines: View {
  let ops: [OpView]
  let order: Int

  var body: some View {
    let readable = ops.filter(\.readable)
    ForEach(Array(readable.enumerated()), id: \.offset) { index, op in OpLine(op: op).modifier(Arrival(order: order + index)) }
    if readable.count < ops.count {
      Text(readable.isEmpty ? "只动了她内部的联系和索引，没有能读的字。" : "还有她内部的联系和索引跟着变了。")
        .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
    } else if ops.isEmpty {
      Text("这一步没有留下能读的改动。").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
    }
  }
}

/// One thing a changeset did: in which part of her, what, and the words before and after.
private struct OpLine: View {
  let op: OpView

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text(op.module.word).font(Typeface.label(Metrics.meta)).tracking(1).foregroundStyle(Palette.ink4).frame(width: 30, alignment: .leading)
      VStack(alignment: .leading, spacing: 3) {
        let (before, after) = (op.beforeText, op.afterText)
        Text(op.words).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
        // A change that left the words as they were (a concern let go, say) shows them once.
        if let before, before != after {
          Text(before).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink4)
            .strikethrough(after != nil, color: Palette.ink4.opacity(0.6))
            .lineLimit(3).fixedSize(horizontal: false, vertical: true)
        }
        if let after {
          Text(after).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink2).lineSpacing(2)
            .lineLimit(5).fixedSize(horizontal: false, vertical: true)
        }
      }
    }
    .textSelection(.enabled)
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
          Text(open ? "被校验剔除的提议" : "有提议没过校验，被剔除了")
            .font(.system(size: Metrics.label))
            .foregroundStyle(open ? Palette.ink3 : Palette.ink2)
            .id(open)
            .transition(.asymmetric(insertion: .mist(blur: 4, y: 5), removal: .mist(blur: 4, y: -5)))
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 6)
        .frame(height: 26)
        .modifier(Haze(radius: 7))
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .padding(.horizontal, -6)
      .accessibilityLabel(open ? "收起被剔除的提议" : "展开被剔除的提议")

      if open {
        VStack(alignment: .leading, spacing: 10) {
          ForEach(Array(rejected.enumerated()), id: \.offset) { index, item in
            HStack(alignment: .firstTextBaseline, spacing: 10) {
              Seed(module: item.op.module).matchedGeometryEffect(id: index, in: space)
              VStack(alignment: .leading, spacing: 3) {
                Text(item.op.afterText ?? item.op.beforeText ?? item.op.words).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3)
                Text(item.because).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk).fixedSize(horizontal: false, vertical: true)
              }
            }
            .modifier(Arrival(order: index))
          }
        }
      }
    }
    .animation(Motion.spring(0.34) ?? Motion.leave, value: open)
  }
}

/// A turned-away proposal's tile: the first character of the part of her it was for, in the label serif.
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

/// After a revert, what it could not take back and why, said as plainly as the core said it.
private struct Skipped: View {
  let skipped: [RejectedOpView]

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if skipped.isEmpty {
        Label("都退回去了。", systemImage: "checkmark").font(.system(size: Metrics.label)).foregroundStyle(Palette.moss)
      } else {
        Text("退回了，但这些没能退回：").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2)
        ForEach(Array(skipped.enumerated()), id: \.offset) { index, item in
          VStack(alignment: .leading, spacing: 3) {
            Text(item.op.afterText ?? item.op.beforeText ?? item.op.words).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink2)
            Text(item.because).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3).fixedSize(horizontal: false, vertical: true)
          }
          .modifier(Arrival(order: index))
        }
      }
    }
    .transition(.mist(blur: 5))
  }
}

/// Something the owner must see, at the moment it happened: tampering and escape in rose, the rest quietly.
private struct EventRow: View {
  let event: VisibilityEvent
  @Environment(Session.self) private var session

  var body: some View {
    let alarming = event.kind.alarming
    HStack(alignment: .top, spacing: 10) {
      MindTile(symbol: event.kind.symbol, tone: alarming ? Palette.rose : Palette.fog, ground: alarming ? Palette.roseSoft : Palette.surface)
      VStack(alignment: .leading, spacing: 3) {
        Text(event.kind.word).font(.system(size: Metrics.ui, weight: alarming ? .medium : .regular)).foregroundStyle(alarming ? Palette.roseInk : Palette.ink2)
        if let account = event.account {
          Text(account).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3).lineSpacing(2)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
        }
        if let conversationId = event.conversationId {
          Button("看那段对话") { session.selection = conversationId }
            .buttonStyle(.plain)
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
        }
      }
      Spacer(minLength: 12)
      Text(MindWords.time(event.at)).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 8)
    .background(alarming ? Palette.roseSoft.opacity(0.45) : .clear, in: .rect(cornerRadius: Metrics.traceRadius))
    .padding(.horizontal, -8)
    .accessibilityElement(children: .combine)
  }
}

/// Lines that come into focus one after another as something opens.
private struct Arrival: ViewModifier {
  let order: Int
  @State private var shown = false

  func body(content: Content) -> some View {
    content
      .modifier(Mist(blur: shown ? 0 : 5, scale: shown ? 1 : 0.985, y: shown ? 0 : 3, opacity: shown ? 1 : 0))
      .onAppear {
        withAnimation((Motion.spring(0.32) ?? Motion.leave).delay(Motion.reduce ? 0 : Double(min(order, 8)) * 0.035 * Motion.slow)) { shown = true }
      }
  }
}
