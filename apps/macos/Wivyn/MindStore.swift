import Foundation
import Observation
import WivynKit

typealias MindDay = Modules.Emotion.Thread.Output.Day
typealias Portrait = Modules.SelfValue.Portrait.Output
typealias MindState = Modules.Pulse.Status.Output.State

/// One of her own explorations: a conversation she opened herself, looked at from the mind page and never listed in
/// the sidebar.
struct Exploration: Hashable, Identifiable {
  let conversationId: ConversationId
  let title: String
  let at: String
  var live = false
  var id: ConversationId { conversationId }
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
  private(set) var selected: MindId?
  private(set) var detail: NodeDetail?
  /// The nodes left behind by following links, so the way back is one step.
  private(set) var trail: [NodeSummary] = []

  // 修枝
  var origin: ChangesetOrigin?
  private(set) var changesets: [ChangesetSummary] = []
  private(set) var details: [MindId: ChangesetDetail] = [:]
  var expanded: String?
  /// What a revert could not take back, by the changeset it was asked of.
  private(set) var skipped: [MindId: [RejectedOpView]] = [:]
  private(set) var state = MindState.awake
  private(set) var lastSleepAt: String?
  private(set) var events: [VisibilityEvent] = []

  var form: Form?
  private(set) var loaded = false
  @ObservationIgnored private var sample = MindSample()

  init(session: Session) { self.session = session }

  var hasAnything: Bool { !days.isEmpty || !nodes.isEmpty || !changesets.isEmpty || !(portrait?.narrative.isEmpty ?? true) }

  /// Unfinished concerns: what she still carries.
  var openConcerns: [ConcernView] { concerns.filter { [.open, .surfaced].contains($0.status) } }

  func load() {
    guard !loaded else { return }
    loaded = true
    if session.design {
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
  }

  // MARK: 脉络

  /// The owner's word that she can let a concern go.
  func release(_ concern: ConcernView) {
    guard let index = concerns.firstIndex(where: { $0.id == concern.id }) else { return }
    concerns[index].status = .released
    record(.owner, "你让她放下了「\(concern.summary)」", ops: [
      OpView(module: .emotion, op: "release", id: concern.id, summary: "放下的心事", before: concern.status.word, after: "放下了"),
    ])
  }

  // MARK: 记忆

  func select(_ id: MindId?, following: Bool = false) {
    if following, let current = detail?.node { trail.append(summary(of: current)) }
    if !following { trail = [] }
    selected = id
    detail = id.flatMap(detail(for:))
  }

  func back() {
    guard let last = trail.popLast() else { return }
    selected = last.id
    detail = detail(for: last.id)
  }

  /// Moves the selection through the list, for the arrow keys.
  func step(_ by: Int) {
    guard !nodes.isEmpty else { return }
    let index = nodes.firstIndex { $0.id == selected }.map { min(max($0 + by, 0), nodes.count - 1) } ?? 0
    select(nodes[index].id)
  }

  func revise(_ node: NodeView, title: String, whenToRecall: String, content: String) {
    guard let index = sample.nodes.firstIndex(where: { $0.id == node.id }) else { return }
    var revised = node
    revised.id = node.id + "-r"
    (revised.title, revised.whenToRecall, revised.content, revised.source, revised.createdAt) = (title, whenToRecall, content, .told, Self.now)
    sample.nodes[index].status = .superseded
    sample.nodes[index].supersededBy = revised.id
    sample.nodes.insert(revised, at: index)
    sample.evidence[revised.id] = sample.evidence[node.id]
    sample.edges = sample.edges.map { edge in
      EdgeView(from: edge.from == node.id ? revised.id : edge.from, to: edge.to == node.id ? revised.id : edge.to, kind: edge.kind)
    }
    record(.owner, "你修订了「\(node.title)」", ops: [
      OpView(module: .memory, op: "revise", id: revised.id, summary: "你修订了一条\(node.kind.word)", before: node.title == title ? node.content : node.title, after: node.title == title ? content : title),
    ])
    form = nil
    findNodes()
    select(revised.id)
  }

  func forget(_ node: NodeView) {
    sample.nodes.removeAll { $0.id == node.id }
    sample.edges.removeAll { $0.from == node.id || $0.to == node.id }
    sample.evidence[node.id] = nil
    record(.owner, "你让她忘了「\(node.title)」", ops: [
      OpView(module: .memory, op: "forget", id: node.id, summary: "遗忘", before: node.title, after: nil),
    ])
    form = nil
    let index = nodes.firstIndex { $0.id == node.id } ?? 0
    findNodes()
    select(nodes.isEmpty ? nil : nodes[min(index, nodes.count - 1)].id)
  }

  private func findNodes() {
    let words = query.trimmingCharacters(in: .whitespaces)
    nodes = sample.nodes
      .filter { kind == nil || $0.kind == kind }
      .filter { words.isEmpty || [$0.title, $0.whenToRecall, $0.content].contains { $0.localizedCaseInsensitiveContains(words) } }
      .sorted { ($0.status == .active ? 0 : 1, $1.createdAt) < ($1.status == .active ? 0 : 1, $0.createdAt) }
      .map(summary(of:))
    if let selected, !nodes.contains(where: { $0.id == selected }) { select(nodes.first?.id) }
  }

  private func detail(for id: MindId) -> NodeDetail? {
    guard let node = sample.nodes.first(where: { $0.id == id }) else { return nil }
    let links = sample.edges.compactMap { edge -> NodeDetail.Link? in
      let outgoing = edge.from == id
      guard outgoing || edge.to == id, let other = sample.nodes.first(where: { $0.id == (outgoing ? edge.to : edge.from) }) else { return nil }
      return NodeDetail.Link(edge: edge, other: summary(of: other), outgoing: outgoing)
    }
    return NodeDetail(node: node, links: links, evidence: sample.evidence[id] ?? [])
  }

  private func summary(of node: NodeView) -> NodeSummary {
    NodeSummary(id: node.id, kind: node.kind, title: node.title, whenToRecall: node.whenToRecall, scope: node.scope, status: NodeSummary.Status(rawValue: node.status.rawValue) ?? .active,
      source: node.source, rewound: node.rewound, createdAt: node.createdAt)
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

  /// Takes back one changeset, or a whole night when it is one of the night's phases.
  func revert(_ ids: [MindId]) {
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
    record(.owner, "你回滚了\(what)", ops: [OpView(module: .pulse, op: "revert", id: first, summary: "回滚", before: what, after: "退回到那之前")])
  }

  /// A change the owner made, put at the head of the timeline as the core would journal it.
  private func record(_ origin: ChangesetOrigin, _ summary: String, ops: [OpView]) {
    let id = "c-owner-\(UUID().uuidString.prefix(8))"
    changesets.insert(ChangesetSummary(id: id, summary: summary, origin: origin, createdAt: Self.now, reverted: false), at: 0)
    details[id] = ChangesetDetail(ops: ops, rejected: [])
  }

  private static var now: String { ISO8601DateFormatter().string(from: .now) }
}
