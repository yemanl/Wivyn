import Foundation
import SwiftUI
import WivynKit

/// A row of the pruning timeline: one changeset, a whole night of sleep, or something the owner must see.
enum PruneEntry: Identifiable, Equatable {
  case change(ChangesetSummary)
  /// The phases of one night, newest first; reverting any of them reverts the night.
  case night([ChangesetSummary])
  case event(VisibilityEvent)

  var id: String {
    switch self {
    case .change(let change): change.id
    case .night(let phases): "night-" + (phases.last?.id ?? "")
    case .event(let event): event.id
    }
  }

  var at: String {
    switch self {
    case .change(let change): change.createdAt
    case .night(let phases): phases.first?.createdAt ?? ""
    case .event(let event): event.at
    }
  }

  var changesetIds: [MindId] {
    switch self {
    case .change(let change): [change.id]
    case .night(let phases): phases.map(\.id)
    case .event: []
    }
  }

  var isReverted: Bool {
    switch self {
    case .change(let change): change.reverted
    case .night(let phases): phases.allSatisfy(\.reverted)
    case .event: false
    }
  }

  var symbol: String {
    switch self {
    case .change(let change): change.origin.symbol
    case .night: ChangesetOrigin.sleep.symbol
    case .event(let event): event.kind.symbol
    }
  }

  var titleWords: String {
    switch self {
    case .change(let change): change.words
    case .night: "睡了一觉"
    case .event(let event): event.kind.word
    }
  }

  var subtitleWords: String? {
    switch self {
    case .change(let change):
      let raw = change.summary.trimmingCharacters(in: .whitespacesAndNewlines)
      return raw.isEmpty || raw == change.words ? nil : raw
    case .night(let phases):
      return phases.reversed().map(\.words).joined(separator: "；")
    case .event(let event):
      return event.account
    }
  }

  func matches(_ query: String) -> Bool {
    let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !q.isEmpty else { return true }
    if titleWords.localizedCaseInsensitiveContains(q) { return true }
    if let sub = subtitleWords, sub.localizedCaseInsensitiveContains(q) { return true }
    switch self {
    case .change(let change):
      return change.origin.word.localizedCaseInsensitiveContains(q) || change.summary.localizedCaseInsensitiveContains(q)
    case .night(let phases):
      return "睡眠".localizedCaseInsensitiveContains(q) || phases.contains { $0.words.localizedCaseInsensitiveContains(q) || $0.summary.localizedCaseInsensitiveContains(q) }
    case .event(let event):
      return event.detail.localizedCaseInsensitiveContains(q)
    }
  }
}

// MARK: 修枝, explorations & sleep

extension MindStore {
  /// The timeline, newest first: consecutive phases of one night fold into it, and visibility events stand at their time.
  var entries: [PruneEntry] {
    var rows: [PruneEntry] = []
    for change in changesets where origin == nil || change.origin == origin {
      if change.origin == .sleep, case .night(let phases)? = rows.last {
        rows[rows.count - 1] = .night(phases + [change])
      } else {
        rows.append(change.origin == .sleep ? .night([change]) : .change(change))
      }
    }
    if origin == nil { rows += events.map(PruneEntry.event) }
    return rows.sorted { $0.at > $1.at }
  }

  var filteredEntries: [PruneEntry] {
    let q = pruneQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !q.isEmpty else { return entries }
    return entries.filter { $0.matches(q) }
  }

  var selectedPruneEntry: PruneEntry? {
    let pool = filteredEntries
    if let id = selectedPruneId, let found = pool.first(where: { $0.id == id }) { return found }
    return pool.first
  }

  func selectPrune(_ entry: PruneEntry?) {
    selectedPruneId = entry?.id
    if let ids = entry?.changesetIds, !ids.isEmpty {
      readDetails(ids)
    }
  }

  func stepPrune(_ by: Int) {
    let pool = filteredEntries
    guard !pool.isEmpty else { return }
    let currentId = selectedPruneEntry?.id
    let index = pool.firstIndex { $0.id == currentId }.map { min(max($0 + by, 0), pool.count - 1) } ?? 0
    selectPrune(pool[index])
  }

  func ensurePruneSelection() {
    let entry = selectedPruneEntry
    selectedPruneId = entry?.id
    if let ids = entry?.changesetIds, !ids.isEmpty {
      readDetails(ids)
    }
  }

  var alarms: [VisibilityEvent] { events.filter(\.kind.alarming) }

  func detail(of id: MindId) -> ChangesetDetail { details[id] ?? ChangesetDetail(ops: [], rejected: []) }

  /// The exploration a changeset of hers moved on, once its ops are read; the sample has one only to show.
  func exploration(of change: ChangesetSummary) -> Exploration? {
    guard change.origin == .explore else { return nil }
    if session.design { return explorations.first }
    guard let id = detail(of: change.id).ops.lazy.compactMap(\.exploration).first else { return nil }
    return explorations.first { $0.conversationId == id }
  }

  /// The core's word that her mind changed: a new changeset, a revert, or something the owner must see.
  func pulseChanged() {
    if watching { readPrune() }
  }

  /// The next page of the timeline, asked for when its last row comes into view.
  func findMoreChangesets() {
    guard !session.design, let cursor = moreChangesets, let core, reads["prune-more"] == nil else { return }
    reads["prune-more"] = Task {
      defer { reads["prune-more"] = nil }
      guard let page = try? await core.call(Modules.Pulse.Changesets.self, .init(cursor: cursor)), cursor == moreChangesets else { return }
      changesets += page.changesets
      moreChangesets = page.next
    }
  }

  /// What the changesets of an opened row changed, read once each: a changeset never changes after it is made.
  func readDetails(_ ids: [MindId]) {
    guard !session.design, let core else { return }
    for id in ids where details[id] == nil && readingDetails.insert(id).inserted {
      Task {
        defer { readingDetails.remove(id) }
        guard let first = try? await core.call(Modules.Pulse.Changeset.self, .init(id: id)) else { return }
        var detail = ChangesetDetail(ops: first.ops, rejected: first.rejected)
        var (ops, rejected) = (first.nextOps, first.nextRejected)
        while let cursor = ops, let page = try? await core.call(Modules.Pulse.Changeset.self, .init(id: id, opsCursor: cursor)) {
          detail.ops += page.ops
          ops = page.nextOps
        }
        while let cursor = rejected, let page = try? await core.call(Modules.Pulse.Changeset.self, .init(id: id, rejectedCursor: cursor)) {
          detail.rejected += page.rejected
          rejected = page.nextRejected
        }
        details[id] = detail
      }
    }
  }

  func readPrune() {
    guard let core else { return }
    read("prune") { [self] in
      async let status = core.call(Modules.Pulse.Status.self, .init())
      async let page = core.call(Modules.Pulse.Changesets.self, .init())
      async let outings = Self.every { cursor in
        let page = try await core.call(Modules.Pulse.Explorations.self, .init(cursor: cursor))
        return (page.explorations, page.next)
      }
      let (now, head, explored) = try await (status, page, outings)
      guard !Task.isCancelled else { return }
      state = now.state
      lastSleepAt = now.lastSleepAt
      events = now.events
      explorations = explored
      if now.state == .sleeping { sleepError = nil }
      if now.state == .exploring { explorationError = nil }
      // Rows already scrolled into stay below the fresh head, so a new change does not throw the owner back to the top.
      if head.next != nil, let last = head.changesets.last, let index = changesets.firstIndex(where: { $0.id == last.id }) {
        changesets = head.changesets + changesets[(index + 1)...]
      } else {
        changesets = head.changesets
        moreChangesets = head.next
      }
      ensurePruneSelection()
    }
  }

  /// Resumes an unfinished exploration on demand, bypassing the idle wait.
  func resumeExploration(_ conversationId: ConversationId) {
    guard resumingExploration == nil else { return }
    explorationError = nil
    guard !session.design else {
      if let index = explorations.firstIndex(where: { $0.conversationId == conversationId }) {
        explorations[index].live = true
        explorations[index].status = .live
      }
      state = .exploring
      return
    }
    guard let core else { return }
    resumingExploration = conversationId
    Task {
      defer { resumingExploration = nil }
      do {
        _ = try await core.call(Modules.Pulse.Explore.self, .init(conversationId: conversationId))
        state = .exploring
        readThread()
        readPrune()
      } catch {
        explorationError = Self.refusal(error)
      }
    }
  }

  /// Lets the owner trigger sleep on demand, bypassing idle and cooldown waits.
  func sleepNow() {
    guard state != .sleeping, !triggeringSleep else { return }
    sleepError = nil
    guard !session.design else {
      state = .sleeping
      return
    }
    guard let core else { return }
    triggeringSleep = true
    Task {
      defer { triggeringSleep = false }
      do {
        _ = try await core.call(Modules.Pulse.Sleep.self, .init())
        state = .sleeping
        readPrune()
      } catch {
        sleepError = Self.refusal(error)
      }
    }
  }

  /// Takes back one changeset, or a whole night when it is one of the night's phases: the core reverts the night
  /// whichever of its phases it is asked of.
  func revert(_ ids: [MindId]) {
    guard !session.design else { return revertSample(ids) }
    guard let core, let first = ids.first else { return }
    refused[first] = nil
    Task {
      do {
        let result = try await core.call(Modules.Pulse.Revert.self, .init(id: first))
        var skipped = result.skipped, next = result.nextSkipped
        while let cursor = next {
          let page = try await core.call(Modules.Pulse.Changeset.self, .init(id: result.changesetId, rejectedCursor: cursor))
          skipped += page.rejected
          next = page.nextRejected
        }
        withAnimation(Motion.spring(0.32) ?? Motion.leave) {
          for id in ids {
            if let index = changesets.firstIndex(where: { $0.id == id }) { changesets[index].reverted = true }
          }
          self.skipped[first] = skipped
        }
        readPrune()
      } catch {
        refused[first] = Self.refusal(error)
      }
    }
  }

  private func revertSample(_ ids: [MindId]) {
    for id in ids {
      guard let index = changesets.firstIndex(where: { $0.id == id }) else { continue }
      changesets[index].reverted = true
    }
    let first = ids.first ?? ""
    let night = ids.count > 1
    skipped[first] = first == "c-sleep-4" || night
      ? [RejectedOpView(op: OpView(module: .emotion, op: "order_concerns", id: "concern-lease", summary: "心事的先后", after: "排到最前：月底前要和房东谈"), reason: "后来你在对话里又提到了房东，这一步已经被之后的回合用上了，留着没动。")]
      : []
    let what = night ? "那一夜的睡眠" : "「\(changesets.first { $0.id == first }?.summary ?? "")」"
    record(.owner, night ? .revertNight : .revert, "你回滚了\(what)", ops: [OpView(module: .pulse, op: "revert", id: first, summary: "回滚", before: what, after: "退回到那之前")])
  }

  /// A change the owner made, put at the head of the timeline as the core would journal it.
  func record(_ origin: ChangesetOrigin, _ kind: ChangesetKind, _ summary: String, ops: [OpView]) {
    let id = "c-owner-\(UUID().uuidString.prefix(8))"
    changesets.insert(ChangesetSummary(id: id, kind: kind, summary: summary, origin: origin, createdAt: Self.now, reverted: false), at: 0)
    details[id] = ChangesetDetail(ops: ops, rejected: [])
    ensurePruneSelection()
  }

  // MARK: 记忆 on sample data

  func reviseSample(_ node: NodeView, title: String, whenToRecall: String, content: String) {
    guard let index = sample.nodes.firstIndex(where: { $0.id == node.id }) else { return }
    var revised = node
    revised.id = node.id + "-r"
    (revised.title, revised.whenToRecall, revised.content, revised.source, revised.createdAt) = (title, whenToRecall, content, .told, Self.now)
    sample.nodes[index].status = .superseded
    sample.nodes[index].supersededBy = revised.id
    sample.nodes.insert(revised, at: index)
    sample.evidence[revised.id] = sample.evidence[node.id]
    sample.edges = sample.edges.map { edge in
      SampleEdge(from: edge.from == node.id ? revised.id : edge.from, to: edge.to == node.id ? revised.id : edge.to, kind: edge.kind)
    }
    record(.owner, .ownerRevise, "你修订了「\(node.title)」", ops: [
      OpView(module: .memory, op: "revise", id: revised.id, summary: "你修订了一条\(node.kind.word)", before: node.title == title ? node.content : node.title, after: node.title == title ? content : title),
    ])
    form = nil
    findSampleNodes()
    select(revised.id)
  }

  func forgetSample(ids: [MindId], titles: [String]) {
    let idSet = Set(ids)
    let index = visibleNodes.firstIndex { idSet.contains($0.id) } ?? 0
    sample.nodes.removeAll { idSet.contains($0.id) }
    sample.edges.removeAll { idSet.contains($0.from) || idSet.contains($0.to) }
    for id in ids { sample.evidence[id] = nil }
    if ids.count == 1, let firstTitle = titles.first, let firstId = ids.first {
      record(.owner, .forget, "你让她忘了「\(firstTitle)」", ops: [
        OpView(module: .memory, op: "forget", id: firstId, summary: "遗忘", before: firstTitle, after: nil),
      ])
    } else if !ids.isEmpty {
      record(.owner, .forget, "你批量清理了 \(ids.count) 条记忆", ops: zip(ids, titles).map { id, title in
        OpView(module: .memory, op: "forget", id: id, summary: "遗忘", before: title, after: nil)
      })
    }
    form = nil
    batchSelection.subtract(idSet)
    findSampleNodes()
    let remaining = visibleNodes
    select(remaining.isEmpty ? nil : remaining[min(index, remaining.count - 1)].id)
  }

  func findSampleNodes() {
    let words = query.trimmingCharacters(in: .whitespaces)
    let allSummaries = sample.nodes.map(summary(of:))
    recordScopes(from: allSummaries)
    nodes = sample.nodes
      .filter { kind == nil || $0.kind == kind }
      .filter { scope == nil || $0.scope == scope }
      .filter { words.isEmpty || [$0.title, $0.whenToRecall, $0.content].contains { $0.localizedCaseInsensitiveContains(words) } }
      .sorted { ($0.status == .active ? 0 : 1, $1.createdAt) < ($1.status == .active ? 0 : 1, $0.createdAt) }
      .map(summary(of:))
    let pool = visibleNodes
    if let selected, !pool.contains(where: { $0.id == selected }) {
      select(pool.first?.id)
    } else if selected == nil {
      select(pool.first?.id)
    }
  }

  func sampleDetail(for id: MindId) -> NodeDetail? {
    guard let node = sample.nodes.first(where: { $0.id == id }) else { return nil }
    let links = sample.edges.compactMap { edge -> NodeDetail.Link? in
      let outgoing = edge.from == id
      guard outgoing || edge.to == id, let other = sample.nodes.first(where: { $0.id == (outgoing ? edge.to : edge.from) }) else { return nil }
      let summary = summary(of: other)
      return NodeDetail.Link(edge: EdgeView(from: edge.from, to: edge.to, kind: edge.kind, other: summary), other: summary, outgoing: outgoing)
    }
    return NodeDetail(node: node, links: links, evidence: sample.evidence[id] ?? [])
  }
}
