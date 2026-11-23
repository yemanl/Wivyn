import Foundation
import Observation
import SwiftUI
import WivynKit

typealias MindDay = Modules.Emotion.Thread.Output.Day
typealias Portrait = Modules.SelfValue.Portrait.Output
typealias MindState = Modules.Pulse.Status.Output.State

/// One of her own explorations: a conversation she opened herself, looked at from the mind page and never listed in
/// the sidebar.
typealias Exploration = Modules.Pulse.Explorations.Output.Exploration
extension Exploration: @retroactive Identifiable {
  public var id: ConversationId { conversationId }
}

/// A node with what hangs off it: the nodes tied to it, and the words it was taken from.
struct NodeDetail: Equatable {
  struct Link: Hashable {
    let edge: EdgeView
    /// The node at the other end.
    let other: NodeSummary
    let outgoing: Bool
  }

  var node: NodeView
  var links: [Link]
  var evidence: [EvidenceView]
}

struct ChangesetDetail: Equatable {
  var ops: [OpView]
  var rejected: [RejectedOpView]
}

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
}

/// What the mind page shows and the owner's hand on it: her days and what she carries (脉络), what she remembers
/// (记忆), and how her mind came to be as it is, step by step (修枝).
@MainActor @Observable
final class MindStore {
  enum Facet: String, CaseIterable, Identifiable {
    case thread, memory, prune
    var id: Self { self }
    var title: String {
      switch self {
      case .thread: "脉络"
      case .memory: "记忆"
      case .prune: "修枝"
      }
    }
  }

  /// A form over the page: changing a node, or the one confirmation forgetting asks for.
  enum Form: Equatable {
    case revise(NodeView)
    case forget(NodeView)
  }

  @ObservationIgnored private unowned let session: Session
  var facet = Facet(rawValue: UserDefaults.standard.string(forKey: "facet") ?? "") ?? .thread

  // 脉络
  private(set) var days: [MindDay] = []
  private(set) var concerns: [ConcernView] = []
  private(set) var portrait: Portrait?
  private(set) var explorations: [Exploration] = []

  // 记忆
  var query = "" { didSet { if query != oldValue { findNodes() } } }
  var kind: NodeKind? { didSet { if kind != oldValue { findNodes() } } }
  private(set) var nodes: [NodeSummary] = []
  /// Where the next page of the list starts, while there is one.
  private(set) var moreNodes: MindCursor?
  private(set) var selected: MindId?
  private(set) var detail: NodeDetail?
  /// The nodes left behind by following links, so the way back is one step.
  private(set) var trail: [NodeSummary] = []

  // 修枝
  var origin: ChangesetOrigin?
  private(set) var changesets: [ChangesetSummary] = []
  private(set) var moreChangesets: MindCursor?
  private(set) var details: [MindId: ChangesetDetail] = [:]
  var expanded: String?
  /// What a revert could not take back, by the changeset it was asked of.
  private(set) var skipped: [MindId: [RejectedOpView]] = [:]
  /// Why the core would not take a changeset back, by the changeset it was asked of.
  private(set) var refused: [MindId: String] = [:]
  private(set) var state = MindState.awake
  private(set) var lastSleepAt: String?
  private(set) var events: [VisibilityEvent] = []
  private(set) var triggeringSleep = false
  private(set) var sleepError: String?
  private(set) var resumingExploration: ConversationId?
  private(set) var explorationError: String?

  var form: Form? { didSet { formError = nil } }
  /// Why the core refused what the form asked, in the owner's words.
  private(set) var formError: String?
  private(set) var loaded = false
  @ObservationIgnored private var sample = MindSample()
  @ObservationIgnored private var finding: Task<Void, Never>?
  @ObservationIgnored private var opening: Task<Void, Never>?
  @ObservationIgnored private var reads: [String: Task<Void, Never>] = [:]
  @ObservationIgnored private var readingDetails: Set<MindId> = []

  init(session: Session) { self.session = session }

  var hasAnything: Bool { days.contains { !$0.felt.isEmpty } || !nodes.isEmpty || !changesets.isEmpty || !(portrait?.narrative.isEmpty ?? true) }

  /// Unfinished concerns: what she still carries.
  var openConcerns: [ConcernView] { concerns.filter { [.open, .surfaced].contains($0.status) } }

  private var core: Core? { session.core }
  /// Whether the core's word that something changed is worth reading again for: only while the page is in view, as it
  /// reads everything afresh whenever it is opened.
  private var watching: Bool { loaded && !session.design && session.place == .mind }

  func load() {
    guard session.design else {
      loaded = true
      findNodes()
      readThread()
      readPrune()
      return
    }
    guard !loaded else { return }
    loaded = true
    sample = DesignFixtures.mind
    days = sample.days.reversed()
    concerns = sample.concerns
    portrait = sample.portrait
    explorations = sample.explorations
    changesets = sample.changesets
    details = sample.details
    state = sample.state
    lastSleepAt = sample.lastSleepAt
    events = sample.events
    findNodes()
    if let first = nodes.first, UserDefaults.standard.string(forKey: "node") != "none" {
      select(UserDefaults.standard.string(forKey: "node") ?? first.id)
    }
  }

  // MARK: 脉络

  /// The owner's word that she can let a concern go.
  func release(_ concern: ConcernView) {
    guard let index = concerns.firstIndex(where: { $0.id == concern.id }) else { return }
    concerns[index].status = .released
    guard !session.design else {
      return record(.owner, .releaseConcern, "你让她放下了「\(concern.summary)」", ops: [
        OpView(module: .emotion, op: "release", id: concern.id, summary: "放下的心事", before: concern.status.word, after: "放下了"),
      ])
    }
    guard let core else { return }
    // Gone from the list at once; reading her concerns again brings it back if the core would not let it go.
    Task {
      _ = try? await core.call(Modules.Emotion.Release.self, .init(id: concern.id))
      readThread()
    }
  }

  /// The core's word that her feelings or her picture of herself changed.
  func threadChanged() {
    if watching { readThread() }
  }

  private func readThread() {
    guard let core else { return }
    read("thread") { [self] in
      async let thread = core.call(Modules.Emotion.Thread.self, .init(days: Self.threadDays))
      async let concerns = Self.every { cursor in
        let page = try await core.call(Modules.Emotion.Concerns.self, .init(cursor: cursor))
        return (page.concerns, page.next)
      }
      var portrait = try await core.call(Modules.SelfValue.Portrait.self, .init())
      while let cursor = portrait.next {
        let page = try await core.call(Modules.SelfValue.Portrait.self, .init(cursor: cursor))
        portrait.dispositions += page.dispositions
        portrait.next = page.next
      }
      let (read, carried) = try await (thread, concerns)
      guard !Task.isCancelled else { return }
      // Her days begin with the first one she felt anything in; the quiet before it was before her.
      days = Array(read.days.drop(while: { $0.felt.isEmpty }).reversed())
      self.concerns = carried
      self.portrait = portrait
    }
  }

  // MARK: 记忆

  func select(_ id: MindId?, following: Bool = false) {
    if following, let current = detail?.node { trail.append(summary(of: current)) }
    if !following { trail = [] }
    open(id)
  }

  func back() {
    guard let last = trail.popLast() else { return }
    open(last.id)
  }

  /// Moves the selection through the list, for the arrow keys.
  func step(_ by: Int) {
    guard !nodes.isEmpty else { return }
    let index = nodes.firstIndex { $0.id == selected }.map { min(max($0 + by, 0), nodes.count - 1) } ?? 0
    select(nodes[index].id)
  }

  /// The next page of the list, asked for when its last row comes into view.
  func findMoreNodes() {
    guard !session.design, let cursor = moreNodes, let core, finding == nil else { return }
    let (query, kind) = (self.query, self.kind)
    finding = Task {
      defer { finding = nil }
      guard let page = try? await core.call(Modules.Memory.Nodes.self, .init(query: Self.words(query), kind: kind, cursor: cursor)),
        query == self.query, kind == self.kind else { return }
      nodes += page.nodes
      moreNodes = page.next
    }
  }

  func revise(_ node: NodeView, title: String, whenToRecall: String, content: String) {
    guard !session.design else { return reviseSample(node, title: title, whenToRecall: whenToRecall, content: content) }
    guard let core else { return }
    Task {
      do {
        // Only what changed goes to the core, so the journal says what the owner actually did.
        let revised = try await core.call(Modules.Memory.Revise.self, .init(id: node.id, title: title == node.title ? nil : title,
          content: content == node.content ? nil : content, whenToRecall: whenToRecall == node.whenToRecall ? nil : whenToRecall))
        form = nil
        trail = []
        refresh(selecting: revised.nodeId)
      } catch {
        formError = Self.refusal(error)
      }
    }
  }

  func forget(_ node: NodeView) {
    guard !session.design else { return forgetSample(node) }
    guard let core else { return }
    let index = nodes.firstIndex { $0.id == node.id } ?? 0
    Task {
      do {
        _ = try await core.call(Modules.Memory.Forget.self, .init(id: node.id))
        form = nil
        trail = []
        nodes.removeAll { $0.id == node.id }
        refresh(selecting: nodes.isEmpty ? nil : nodes[min(index, nodes.count - 1)].id)
      } catch {
        formError = Self.refusal(error)
      }
    }
  }

  /// The core's word that her memory changed: the list and the open node are read again.
  func memoryChanged() {
    if watching { refresh(selecting: selected) }
  }

  private func refresh(selecting id: MindId?) {
    selected = id
    findNodes()
  }

  private func findNodes() {
    guard !session.design else { return findSampleNodes() }
    guard let core else { return }
    finding?.cancel()
    let (query, kind) = (self.query, self.kind)
    finding = Task {
      // Typing settles before the search goes out; changing the kind or coming back is answered at once.
      if Self.words(query) != nil { try? await Task.sleep(for: .milliseconds(180)) }
      guard !Task.isCancelled else { return }
      let page = try? await core.call(Modules.Memory.Nodes.self, .init(query: Self.words(query), kind: kind))
      guard !Task.isCancelled else { return }
      finding = nil
      guard let page else { return }
      nodes = page.nodes
      moreNodes = page.next
      // The open node stays open while it still exists, also when a search leaves it out of the list.
      open(selected ?? nodes.first?.id, fallback: nodes.first?.id)
    }
  }

  private func open(_ id: MindId?, fallback: MindId? = nil) {
    guard !session.design else {
      selected = id
      detail = id.flatMap(sampleDetail(for:))
      return
    }
    opening?.cancel()
    selected = id
    guard let id, let core else {
      detail = nil
      return
    }
    opening = Task {
      do {
        let read = try await core.call(Modules.Memory.Node.self, .init(id: id))
        guard !Task.isCancelled else { return }
        detail = NodeDetail(node: read.node, links: read.edges.map { NodeDetail.Link(edge: $0, other: $0.other, outgoing: $0.from == id) }, evidence: read.evidence)
      } catch {
        guard !Task.isCancelled else { return }
        // Forgotten while open, or gone some other way: the page moves on rather than showing what is not there.
        if (error as? CoreError)?.code == "unknown_node", let fallback, fallback != id { return open(fallback) }
        selected = nil
        detail = nil
      }
    }
  }

  private static func words(_ query: String) -> String? {
    let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
    return words.isEmpty ? nil : String(words.prefix(200))
  }

  private static func refusal(_ error: Error) -> String {
    switch (error as? CoreError)?.code {
    case "episode_immutable": "经历是发生过的事，不能改写。"
    case "inactive_node": "这一条已经改写过了，改新的一版吧。"
    case "unknown_node": "她已经不记得这一条了。"
    case "unknown_changeset": "这一步已经不在了。"
    case "sleep_busy": "还有对话在进行，等说完再睡。"
    case "exploration_busy": "现在正忙着，等手头的事结束再继续探索。"
    case "exploration_daily_budget": "今天的探索预算用完了，明天再继续，或调高每天上限。"
    case "exploration_not_resumable": "这次探索已经结束了。"
    case "exploration_model_unavailable": "还没有可用的模型，先在设置里配好模型。"
    default: "没能做成，过一会儿再试。"
    }
  }

  /// How many days back 脉络 reads her moods.
  private static let threadDays = 30

  /// Every page of a listing the page shows whole.
  private static func every<Item>(_ page: (MindCursor?) async throws -> ([Item], MindCursor?)) async throws -> [Item] {
    var items: [Item] = [], cursor: MindCursor?
    repeat {
      let (more, next) = try await page(cursor)
      items += more
      cursor = next
    } while cursor != nil
    return items
  }

  /// Runs a read after a breath, in place of one of the same kind still waiting: the core's events come in bursts (a
  /// night of sleep commits phase after phase), and one read answers them all.
  private func read(_ key: String, _ work: @escaping @MainActor () async throws -> Void) {
    reads[key]?.cancel()
    reads[key] = Task {
      try? await Task.sleep(for: .milliseconds(120))
      guard !Task.isCancelled else { return }
      try? await work()
    }
  }

  private func summary(of node: NodeView) -> NodeSummary {
    NodeSummary(id: node.id, kind: node.kind, title: node.title, whenToRecall: node.whenToRecall, scope: node.scope, status: NodeSummary.Status(rawValue: node.status.rawValue) ?? .active,
      source: node.source, rewound: node.rewound, createdAt: node.createdAt)
  }

  // MARK: 记忆 on sample data

  private func reviseSample(_ node: NodeView, title: String, whenToRecall: String, content: String) {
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

  private func forgetSample(_ node: NodeView) {
    sample.nodes.removeAll { $0.id == node.id }
    sample.edges.removeAll { $0.from == node.id || $0.to == node.id }
    sample.evidence[node.id] = nil
    record(.owner, .forget, "你让她忘了「\(node.title)」", ops: [
      OpView(module: .memory, op: "forget", id: node.id, summary: "遗忘", before: node.title, after: nil),
    ])
    form = nil
    let index = nodes.firstIndex { $0.id == node.id } ?? 0
    findSampleNodes()
    select(nodes.isEmpty ? nil : nodes[min(index, nodes.count - 1)].id)
  }

  private func findSampleNodes() {
    let words = query.trimmingCharacters(in: .whitespaces)
    nodes = sample.nodes
      .filter { kind == nil || $0.kind == kind }
      .filter { words.isEmpty || [$0.title, $0.whenToRecall, $0.content].contains { $0.localizedCaseInsensitiveContains(words) } }
      .sorted { ($0.status == .active ? 0 : 1, $1.createdAt) < ($1.status == .active ? 0 : 1, $0.createdAt) }
      .map(summary(of:))
    if let selected, !nodes.contains(where: { $0.id == selected }) { select(nodes.first?.id) }
  }

  private func sampleDetail(for id: MindId) -> NodeDetail? {
    guard let node = sample.nodes.first(where: { $0.id == id }) else { return nil }
    let links = sample.edges.compactMap { edge -> NodeDetail.Link? in
      let outgoing = edge.from == id
      guard outgoing || edge.to == id, let other = sample.nodes.first(where: { $0.id == (outgoing ? edge.to : edge.from) }) else { return nil }
      let summary = summary(of: other)
      return NodeDetail.Link(edge: EdgeView(from: edge.from, to: edge.to, kind: edge.kind, other: summary), other: summary, outgoing: outgoing)
    }
    return NodeDetail(node: node, links: links, evidence: sample.evidence[id] ?? [])
  }

  // MARK: 修枝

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

  private func readPrune() {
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
    // The sample has a revert that could not take everything back: what came after it built on it.
    skipped[first] = first == "c-sleep-4" || night
      ? [RejectedOpView(op: OpView(module: .emotion, op: "order_concerns", id: "concern-lease", summary: "心事的先后", after: "排到最前：月底前要和房东谈"), reason: "后来你在对话里又提到了房东，这一步已经被之后的回合用上了，留着没动。")]
      : []
    let what = night ? "那一夜的睡眠" : "「\(changesets.first { $0.id == first }?.summary ?? "")」"
    record(.owner, night ? .revertNight : .revert, "你回滚了\(what)", ops: [OpView(module: .pulse, op: "revert", id: first, summary: "回滚", before: what, after: "退回到那之前")])
  }

  /// A change the owner made, put at the head of the timeline as the core would journal it.
  private func record(_ origin: ChangesetOrigin, _ kind: ChangesetKind, _ summary: String, ops: [OpView]) {
    let id = "c-owner-\(UUID().uuidString.prefix(8))"
    changesets.insert(ChangesetSummary(id: id, kind: kind, summary: summary, origin: origin, createdAt: Self.now, reverted: false), at: 0)
    details[id] = ChangesetDetail(ops: ops, rejected: [])
  }

  private static var now: String { ISO8601DateFormatter().string(from: .now) }
}
