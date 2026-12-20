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

/// What the mind page shows and the owner's hand on it: her days & concerns (脉络), who she is (自画像),
/// what she remembers (记忆), and how her mind came to be as it is, step by step (修枝).
@MainActor @Observable
final class MindStore {
  enum Facet: String, CaseIterable, Identifiable {
    case thread, portrait, memory, prune
    var id: Self { self }
    var title: String {
      switch self {
      case .thread: "脉络"
      case .portrait: "自画像"
      case .memory: "记忆"
      case .prune: "修枝"
      }
    }

    var symbol: String {
      switch self {
      case .thread: "leaf"
      case .portrait: "person.text.rectangle"
      case .memory: "books.vertical"
      case .prune: "scissors"
      }
    }
  }

  /// A form over the page: changing a node, or the confirmation forgetting asks for.
  enum Form: Equatable {
    case revise(NodeView)
    case forget(NodeSummary)
    case forgetBatch([NodeSummary])
  }

  @ObservationIgnored unowned let session: Session
  var facet = Facet(rawValue: UserDefaults.standard.string(forKey: "facet") ?? "") ?? .thread
  /// Incremented by ⌘F to focus the active facet's search field.
  var searchFocusNonce = 0

  // 脉络 & 自画像
  var days: [MindDay] = []
  var concerns: [ConcernView] = []
  var portrait: Portrait?
  var explorations: [Exploration] = []
  var releasedNotice: String?

  // 记忆
  var query = "" { didSet { if query != oldValue { clearBatchSelection(); findNodes() } } }
  var kind: NodeKind? { didSet { if kind != oldValue { clearBatchSelection(); findNodes() } } }
  var scope: String? { didSet { if scope != oldValue { clearBatchSelection(); findNodes() } } }
  var activeOnly = true { didSet { if activeOnly != oldValue { reconcileSelectionAfterFilter() } } }
  var nodes: [NodeSummary] = []
  /// Where the next page of the list starts, while there is one.
  var moreNodes: MindCursor?
  var selected: MindId?
  var detail: NodeDetail?
  /// The nodes left behind by following links, so the way back is one click.
  var trail: [NodeSummary] = []
  var discoveredScopes: Set<String> = []
  var batchMode = false {
    didSet {
      if !batchMode {
        batchSelection.removeAll()
        batchAnchor = nil
      }
    }
  }
  var batchSelection: Set<MindId> = []
  var batchAnchor: MindId?
  var batchForgetting = false

  // 修枝 & 状态
  var origin: ChangesetOrigin? { didSet { if origin != oldValue { ensurePruneSelection() } } }
  var pruneQuery = "" { didSet { if pruneQuery != oldValue { ensurePruneSelection() } } }
  var changesets: [ChangesetSummary] = []
  var moreChangesets: MindCursor?
  var details: [MindId: ChangesetDetail] = [:]
  var selectedPruneId: String?
  /// What a revert could not take back, by the changeset it was asked of.
  var skipped: [MindId: [RejectedOpView]] = [:]
  /// Why the core would not take a changeset back, by the changeset it was asked of.
  var refused: [MindId: String] = [:]
  var state = MindState.awake
  var lastSleepAt: String?
  var events: [VisibilityEvent] = []
  var triggeringSleep = false
  var sleepError: String?
  var resumingExploration: ConversationId?
  var explorationError: String?

  var form: Form? { didSet { formError = nil } }
  /// Why the core refused what the form asked, in the owner's words.
  var formError: String?
  var loaded = false
  @ObservationIgnored var sample = MindSample()
  @ObservationIgnored var finding: Task<Void, Never>?
  @ObservationIgnored var opening: Task<Void, Never>?
  @ObservationIgnored var revisingLookup: Task<Void, Never>?
  @ObservationIgnored var releasedNoticeTask: Task<Void, Never>?
  @ObservationIgnored var reads: [String: Task<Void, Never>] = [:]
  @ObservationIgnored var readingDetails: Set<MindId> = []

  init(session: Session) { self.session = session }

  var hasAnything: Bool {
    days.contains { !$0.felt.isEmpty }
      || !concerns.isEmpty
      || !explorations.isEmpty
      || !nodes.isEmpty
      || !changesets.isEmpty
      || !(portrait?.narrative.isEmpty ?? true)
  }

  var hasPortrait: Bool {
    guard let portrait else { return false }
    return !portrait.narrative.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || !portrait.relationship.summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || portrait.dispositions.contains { $0.status == .held }
  }

  /// Unfinished concerns: what she still carries.
  var openConcerns: [ConcernView] { concerns.filter { [.open, .surfaced].contains($0.status) } }

  /// Concerns already released, resolved, or resting.
  var closedConcerns: [ConcernView] { concerns.filter { ![.open, .surfaced].contains($0.status) } }

  /// Nodes currently visible after applying the active-only toggle.
  var visibleNodes: [NodeSummary] {
    activeOnly ? nodes.filter { $0.status == .active } : nodes
  }

  /// True when the current fetched list has non-active nodes hidden by `activeOnly`.
  var hasHiddenInactiveNodes: Bool {
    activeOnly && nodes.contains { $0.status != .active }
  }

  var hasMemoryFilters: Bool {
    !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || kind != nil || scope != nil
  }

  /// Known real project scopes for memory filtering (excluding transient exploration sandboxes).
  var knownScopes: [String] {
    var set = Set(session.projects.map(\.cwd))
    for item in discoveredScopes where !MindWords.isSandboxScope(item) {
      set.insert(item)
    }
    return set.sorted {
      MindWords.scopeLabel($0).localizedStandardCompare(MindWords.scopeLabel($1)) == .orderedAscending
    }
  }

  func focusSearch() {
    searchFocusNonce &+= 1
  }

  var core: Core? { session.core }
  /// Whether the core's word that something changed is worth reading again for: while the mind page
  /// or the personal conversation's right companion sidebar / in-context drill-in is in view.
  var watching: Bool {
    loaded && !session.design
      && (session.place == .mind
          || (session.isViewingPersonalConversation && (session.wivynRightSidebarOpen || session.wivynMindDrillIn)))
  }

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
    if let first = visibleNodes.first ?? nodes.first, UserDefaults.standard.string(forKey: "node") != "none" {
      select(UserDefaults.standard.string(forKey: "node") ?? first.id)
    }
    ensurePruneSelection()
  }

  // MARK: 脉络

  /// The owner's word that she can let a concern go.
  func release(_ concern: ConcernView) {
    guard let index = concerns.firstIndex(where: { $0.id == concern.id }) else { return }
    concerns[index].status = .released
    showReleasedNotice("已告诉她可以放下「\(Self.clipTitle(concern.summary, limit: 18))」")
    guard !session.design else {
      return record(.owner, .releaseConcern, "你让她放下了「\(concern.summary)」", ops: [
        OpView(module: .emotion, op: "release", id: concern.id, summary: "放下的心事", before: concern.status.word, after: "放下了"),
      ])
    }
    guard let core else { return }
    Task {
      _ = try? await core.call(Modules.Emotion.Release.self, .init(id: concern.id))
      readThread()
    }
  }

  func dismissReleasedNotice() {
    releasedNoticeTask?.cancel()
    releasedNoticeTask = nil
    releasedNotice = nil
  }

  private func showReleasedNotice(_ text: String) {
    releasedNoticeTask?.cancel()
    releasedNotice = text
    releasedNoticeTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(4.5))
      guard !Task.isCancelled else { return }
      withAnimation(Motion.leave) { self?.releasedNotice = nil }
    }
  }

  private static func clipTitle(_ raw: String, limit: Int) -> String {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.count <= limit { return trimmed }
    return String(trimmed.prefix(limit - 1)) + "…"
  }

  /// The core's word that her feelings or her picture of herself changed.
  func threadChanged() {
    if watching { readThread() }
  }

  func readThread() {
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

  func jumpBack(to index: Int) {
    guard trail.indices.contains(index) else { return }
    let target = trail[index]
    trail = Array(trail.prefix(index))
    open(target.id)
  }

  /// Moves the selection through the visible list, for the arrow keys.
  func step(_ by: Int) {
    let list = visibleNodes
    guard !list.isEmpty else { return }
    let index = list.firstIndex { $0.id == selected }.map { min(max($0 + by, 0), list.count - 1) } ?? 0
    select(list[index].id)
  }

  func clearMemoryFilters() {
    query = ""
    kind = nil
    scope = nil
    activeOnly = true
  }

  func toggleBatchItem(_ id: MindId, range: Bool) {
    let list = visibleNodes
    if range, let anchor = batchAnchor,
      let from = list.firstIndex(where: { $0.id == anchor }),
      let to = list.firstIndex(where: { $0.id == id })
    {
      let lower = min(from, to), upper = max(from, to)
      for item in list[lower...upper] {
        batchSelection.insert(item.id)
      }
      batchAnchor = id
      return
    }
    if batchSelection.contains(id) {
      batchSelection.remove(id)
    } else {
      batchSelection.insert(id)
    }
    batchAnchor = id
  }

  func selectAllVisibleForBatch() {
    batchSelection = Set(visibleNodes.map(\.id))
  }

  func clearBatchSelection() {
    batchSelection.removeAll()
    batchAnchor = nil
  }

  func requestRevise(_ node: NodeView) {
    form = .revise(node)
  }

  func requestRevise(_ target: NodeSummary) {
    guard target.kind != .episode, target.status == .active else { return }
    if let current = detail?.node, current.id == target.id {
      form = .revise(current)
      return
    }
    if session.design {
      if let full = sampleDetail(for: target.id)?.node {
        form = .revise(full)
      }
      return
    }
    guard let core else { return }
    revisingLookup?.cancel()
    revisingLookup = Task {
      guard let read = try? await core.call(Modules.Memory.Node.self, .init(id: target.id)),
        !Task.isCancelled else { return }
      form = .revise(read.node)
    }
  }

  func requestForget(_ node: NodeView) {
    form = .forget(summary(of: node))
  }

  func requestForget(_ target: NodeSummary) {
    form = .forget(target)
  }

  func requestForgetBatch() {
    let targets = visibleNodes.filter { batchSelection.contains($0.id) }
    guard !targets.isEmpty else { return }
    form = .forgetBatch(targets)
  }

  /// The next page of the list, asked for when its last row comes into view.
  func findMoreNodes() {
    guard !session.design, let cursor = moreNodes, let core, finding == nil else { return }
    let (query, kind, scope) = (self.query, self.kind, self.scope)
    finding = Task {
      defer { finding = nil }
      guard let page = try? await core.call(Modules.Memory.Nodes.self, .init(query: Self.words(query), kind: kind, scope: scope, cursor: cursor)),
        query == self.query, kind == self.kind, scope == self.scope else { return }
      recordScopes(from: page.nodes)
      nodes += page.nodes
      moreNodes = page.next
    }
  }

  func revise(_ node: NodeView, title: String, whenToRecall: String, content: String) {
    guard !session.design else { return reviseSample(node, title: title, whenToRecall: whenToRecall, content: content) }
    guard let core else { return }
    Task {
      do {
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

  func forget(_ target: NodeSummary) {
    guard !session.design else { return forgetSample(ids: [target.id], titles: [target.title]) }
    guard let core else { return }
    let visible = visibleNodes
    let index = visible.firstIndex { $0.id == target.id } ?? 0
    Task {
      do {
        _ = try await core.call(Modules.Memory.Forget.self, .init(id: target.id))
        form = nil
        trail = []
        batchSelection.remove(target.id)
        nodes.removeAll { $0.id == target.id }
        let remaining = visibleNodes
        refresh(selecting: remaining.isEmpty ? nil : remaining[min(index, remaining.count - 1)].id)
      } catch {
        formError = Self.refusal(error)
      }
    }
  }

  func forgetBatch(_ targets: [NodeSummary]) {
    guard !targets.isEmpty, !batchForgetting else { return }
    if session.design {
      forgetSample(ids: targets.map(\.id), titles: targets.map(\.title))
      batchMode = false
      return
    }
    guard let core else { return }
    batchForgetting = true
    Task {
      defer { batchForgetting = false }
      var forgotten: Set<MindId> = []
      var firstError: Error?
      for item in targets {
        do {
          _ = try await core.call(Modules.Memory.Forget.self, .init(id: item.id))
          forgotten.insert(item.id)
        } catch {
          if firstError == nil { firstError = error }
        }
      }
      if !forgotten.isEmpty {
        nodes.removeAll { forgotten.contains($0.id) }
        batchSelection.subtract(forgotten)
        trail = []
      }
      if let firstError {
        formError = Self.refusal(firstError)
      } else {
        form = nil
        batchMode = false
        refresh(selecting: visibleNodes.first?.id)
      }
    }
  }

  /// The core's word that her memory changed: the list and the open node are read again.
  func memoryChanged() {
    if watching { refresh(selecting: selected) }
  }

  func refresh(selecting id: MindId?) {
    selected = id
    findNodes()
  }

  private func reconcileSelectionAfterFilter() {
    let list = visibleNodes
    if let selected, list.contains(where: { $0.id == selected }) { return }
    open(list.first?.id)
  }

  func recordScopes(from items: [NodeSummary]) {
    for item in items {
      if let s = item.scope, !s.isEmpty, !MindWords.isSandboxScope(s) {
        discoveredScopes.insert(s)
      }
    }
  }

  func findNodes() {
    guard !session.design else { return findSampleNodes() }
    guard let core else { return }
    finding?.cancel()
    let (query, kind, scope) = (self.query, self.kind, self.scope)
    finding = Task {
      if Self.words(query) != nil { try? await Task.sleep(for: .milliseconds(180)) }
      guard !Task.isCancelled else { return }
      let page = try? await core.call(Modules.Memory.Nodes.self, .init(query: Self.words(query), kind: kind, scope: scope))
      guard !Task.isCancelled else { return }
      finding = nil
      guard let page else { return }
      recordScopes(from: page.nodes)
      nodes = page.nodes
      moreNodes = page.next
      let fallback = visibleNodes.first?.id ?? nodes.first?.id
      open(selected ?? fallback, fallback: fallback)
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
        if (error as? CoreError)?.code == "unknown_node", let fallback, fallback != id { return open(fallback) }
        selected = nil
        detail = nil
      }
    }
  }

  static func words(_ query: String) -> String? {
    let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
    return words.isEmpty ? nil : String(words.prefix(200))
  }

  static func refusal(_ error: Error) -> String {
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

  private static let threadDays = 30

  static func every<Item>(_ page: (MindCursor?) async throws -> ([Item], MindCursor?)) async throws -> [Item] {
    var items: [Item] = [], cursor: MindCursor?
    repeat {
      let (more, next) = try await page(cursor)
      items += more
      cursor = next
    } while cursor != nil
    return items
  }

  func read(_ key: String, _ work: @escaping @MainActor () async throws -> Void) {
    reads[key]?.cancel()
    reads[key] = Task {
      try? await Task.sleep(for: .milliseconds(120))
      guard !Task.isCancelled else { return }
      try? await work()
    }
  }

  func summary(of node: NodeView) -> NodeSummary {
    NodeSummary(id: node.id, kind: node.kind, title: node.title, whenToRecall: node.whenToRecall, scope: node.scope, status: NodeSummary.Status(rawValue: node.status.rawValue) ?? .active,
      source: node.source, rewound: node.rewound, createdAt: node.createdAt)
  }

  static var now: String { ISO8601DateFormatter().string(from: .now) }
}
