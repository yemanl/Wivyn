import Foundation

/// Guards async Core replies and background streams against stale connections or conversation switches.
public struct SessionGenerationFence: Equatable, Sendable {
  public struct Token: Equatable, Sendable {
    public let connection: Int
    public let selection: Int
    public let conversationId: ConversationId?

    public init(connection: Int, selection: Int, conversationId: ConversationId?) {
      self.connection = connection
      self.selection = selection
      self.conversationId = conversationId
    }
  }

  public private(set) var connection = 0
  public private(set) var selection = 0
  public private(set) var conversationId: ConversationId?

  public init() {}

  @discardableResult
  public mutating func advanceConnection() -> Int {
    connection += 1
    selection += 1
    return connection
  }

  @discardableResult
  public mutating func select(_ id: ConversationId?) -> Token {
    selection += 1
    conversationId = id
    return token()
  }

  @discardableResult
  public mutating func advanceSelection() -> Token {
    selection += 1
    return token()
  }

  public func token() -> Token {
    Token(connection: connection, selection: selection, conversationId: conversationId)
  }

  public func acceptsConnection(_ generation: Int) -> Bool {
    connection == generation
  }

  public func accepts(_ token: Token) -> Bool {
    connection == token.connection && selection == token.selection && conversationId == token.conversationId
  }
}

/// Serializes `Core` child process startup, shutdown and restart so two `Core` processes never contend for the same
/// `data/engine.lock` directory across rapid repeated restarts.
@MainActor
public final class CoreSupervisor {
  private let makeCommand: @MainActor () async -> Core.Command
  public private(set) var current: Core?
  private var closing: [Core] = []

  public init(command: @escaping @MainActor () -> Core.Command) {
    self.makeCommand = { command() }
  }

  public init(asyncCommand: @escaping @MainActor () async -> Core.Command) {
    self.makeCommand = asyncCommand
  }

  /// Closes any previous `Core` instances completely before spawning and returning a fresh `Core` for `generation`.
  /// Returns `nil` if `isCurrent(generation)` becomes false while waiting for older processes to exit.
  public func openNext(
    generation: Int,
    gracePeriod: Duration = .seconds(3),
    isCurrent: @MainActor (Int) -> Bool
  ) async throws -> Core? {
    if let active = current {
      current = nil
      if !closing.contains(where: { $0 === active }) {
        closing.append(active)
      }
    }
    await drainClosing(gracePeriod: gracePeriod)
    guard !Task.isCancelled, isCurrent(generation) else { return nil }
    let command = await makeCommand()
    guard !Task.isCancelled, isCurrent(generation) else { return nil }
    let spawned = try Core(command)
    current = spawned
    return spawned
  }

  /// Detaches the active `Core` immediately so subsequent `openNext` calls wait for its exit before spawning.
  @discardableResult
  public func detachCurrent() -> Core? {
    guard let active = current else { return nil }
    current = nil
    if !closing.contains(where: { $0 === active }) {
      closing.append(active)
    }
    return active
  }

  /// Marks `target` (or `current` when nil) as closing and waits for all closing `Core` processes to terminate.
  public func close(_ target: Core? = nil, gracePeriod: Duration = .seconds(3)) async {
    if let target {
      if current === target { current = nil }
      if !closing.contains(where: { $0 === target }) {
        closing.append(target)
      }
    } else if let active = current {
      current = nil
      if !closing.contains(where: { $0 === active }) {
        closing.append(active)
      }
    }
    await drainClosing(gracePeriod: gracePeriod)
  }

  private func drainClosing(gracePeriod: Duration) async {
    while let next = closing.first {
      _ = await next.close(gracePeriod: gracePeriod)
      closing.removeAll { $0 === next }
    }
  }
}

/// Validates one attached `activity` stream by conversation, stream identity, snapshot generation and monotonic `seq`.
public struct ActivityStreamTracker: Equatable, Sendable {
  public enum PollOutcome: Equatable, Sendable {
    case unchanged
    case updated(ActivityProjection)
    case resyncRequired
  }

  public let conversationId: ConversationId
  public let streamId: String
  public private(set) var snapshotGeneration: String?
  public private(set) var lastSeq = 0
  public private(set) var projection: ActivityProjection?

  public init(conversationId: ConversationId, streamId: String) {
    self.conversationId = conversationId
    self.streamId = streamId
  }

  public mutating func apply(_ events: [ActivityEvent]) -> PollOutcome {
    guard !events.isEmpty else { return .unchanged }
    var changed = false
    for event in events {
      guard event.conversationId == conversationId, event.streamId == streamId else { continue }
      switch event {
      case .snapshot(let snapshot):
        guard lastSeq == 0 else {
          projection = nil
          return .resyncRequired
        }
        lastSeq = 1
        snapshotGeneration = snapshot.snapshotGeneration
        projection = snapshot.projection
        changed = true
      case .update(let update):
        guard lastSeq >= 1, update.snapshotGeneration == snapshotGeneration, update.seq == lastSeq + 1 else {
          projection = nil
          return .resyncRequired
        }
        lastSeq = update.seq
        projection = update.projection
        changed = true
      case .resyncRequired:
        projection = nil
        return .resyncRequired
      }
    }
    guard changed, let projection else { return .unchanged }
    return .updated(projection)
  }
}

/// An owner message shown immediately on send before the core snapshot confirms admission.
public struct OptimisticOwnerMessage: Equatable, Sendable {
  public let requestId: String
  public let text: String
  public let images: Int?
  public let imagePaths: [String]?
  public let files: [String]?

  public init(
    requestId: String,
    text: String,
    images: Int? = nil,
    imagePaths: [String]? = nil,
    files: [String]? = nil
  ) {
    self.requestId = requestId
    self.text = text
    self.images = images
    self.imagePaths = imagePaths
    self.files = files
  }
}

/// Merges authoritative `conversations.snapshot` pages with bounded live `activity` projections without duplicating
/// committed messages, dropping previously paginated older pages, or retaining stale provisional text.
public struct TranscriptState: Equatable, Sendable {
  public private(set) var turns: [Turn] = []
  public private(set) var snapshotItems: [TranscriptItem] = []
  public private(set) var before: Int?
  public private(set) var isLoadingOlder = false
  public private(set) var progress: Snapshot.Progress?
  public private(set) var activity: ActivityProjection?
  public private(set) var optimisticOwnerMessage: OptimisticOwnerMessage?

  public init() {}

  public var hasMoreHistory: Bool { before != nil }

  public mutating func apply(snapshot: Snapshot) {
    turns = snapshot.turns
    if let firstIncoming = snapshot.items.first {
      let olderPrefix = snapshotItems.filter { !$0.live && $0.seq < firstIncoming.seq }
      if let lastOlder = olderPrefix.last, lastOlder.seq + 1 == firstIncoming.seq {
        snapshotItems = olderPrefix + snapshot.items
      } else {
        snapshotItems = snapshot.items
        before = snapshot.page.before
        isLoadingOlder = false
      }
    } else {
      snapshotItems = []
      before = snapshot.page.before
      isLoadingOlder = false
    }
    progress = snapshot.progress
    if let opt = optimisticOwnerMessage,
       snapshot.turns.contains(where: { $0.requestId == opt.requestId })
       || snapshot.items.contains(where: { $0.requestId == opt.requestId })
    {
      optimisticOwnerMessage = nil
    }
    if !snapshot.turns.contains(where: { $0.status == .pending }) {
      activity = nil
    } else {
      activity?.provisional = nil
    }
  }

  public mutating func beginLoadingOlder() -> Int? {
    guard !isLoadingOlder, let cursor = before else { return nil }
    isLoadingOlder = true
    return cursor
  }

  public mutating func cancelLoadingOlder() {
    isLoadingOlder = false
  }

  @discardableResult
  public mutating func applyOlderPage(_ older: Snapshot, requestedBefore: Int) -> Bool {
    guard isLoadingOlder, requestedBefore == before else {
      isLoadingOlder = false
      return false
    }
    isLoadingOlder = false
    if older.turns.count >= turns.count {
      turns = older.turns
    }
    let firstExistingSeq = snapshotItems.first?.seq ?? requestedBefore
    let prepend = older.items.filter { !$0.live && $0.seq < firstExistingSeq }
    if let lastPrepend = prepend.last, let firstExisting = snapshotItems.first, lastPrepend.seq + 1 != firstExisting.seq {
      return false
    }
    snapshotItems = prepend + snapshotItems
    before = older.page.before
    return !prepend.isEmpty || older.page.before != requestedBefore
  }

  public mutating func apply(activity projection: ActivityProjection) {
    let hasPendingInSnapshot = turns.contains { $0.status == .pending }
    let hasUnsettledPendingInActivity = projection.requests.contains { request in
      guard case .pending(let pending) = request else { return false }
      return turns.first { $0.requestId == pending.requestId }.map { $0.status == .pending } ?? true
    }
    guard hasPendingInSnapshot || hasUnsettledPendingInActivity else {
      activity = nil
      return
    }
    activity = projection
  }

  public mutating func clearActivity() {
    activity = nil
  }

  public mutating func setOptimisticOwnerMessage(_ message: OptimisticOwnerMessage?) {
    optimisticOwnerMessage = message
  }

  public var isWorking: Bool {
    turns.contains { $0.status == .pending } || progress?.state == .working
  }

  public var items: [TranscriptItem] {
    var merged = itemsWithUnplacedTailTurns()
    if let opt = optimisticOwnerMessage,
       !turns.contains(where: { $0.requestId == opt.requestId }),
       !merged.contains(where: { $0.requestId == opt.requestId })
    {
      let nextSeq = (merged.last?.seq ?? -1) + 1
      merged.append(.message(.init(
        seq: nextSeq,
        requestId: opt.requestId,
        live: false,
        role: .owner,
        text: opt.text,
        images: opt.images,
        imagePaths: opt.imagePaths,
        files: opt.files
      )))
    }
    guard let activity, [.running, .tools, .retrying].contains(activity.status),
      let provisional = activity.provisional, !provisional.text.isEmpty,
      !provisional.truncated, !provisional.text.contains("[redacted]"),
      let requestId = activePendingRequestId(for: activity)
    else { return merged }

    let hasSettledOutput = merged.contains { item in
      guard item.requestId == requestId, !item.live else { return false }
      switch item {
      case .message(let message): return message.role == .wivyn
      case .partial, .error: return true
      case .reasoning, .tool: return false
      }
    }
    guard !hasSettledOutput else { return merged }

    if let liveIndex = merged.lastIndex(where: { item in
      if case .message(let message) = item {
        return message.role == .wivyn && message.live && message.requestId == requestId
      }
      return false
    }), case .message(let last) = merged[liveIndex] {
      if provisional.text.count > last.text.count, provisional.text.hasPrefix(last.text) {
        var updated = last
        updated.text = provisional.text
        merged[liveIndex] = .message(updated)
      }
      return merged
    }

    let nextSeq = (merged.last?.seq ?? -1) + 1
    let liveItem: TranscriptItem = .message(.init(seq: nextSeq, requestId: requestId, live: true, role: .wivyn, text: provisional.text))
    if let anchorIndex = merged.lastIndex(where: { $0.requestId == requestId }) {
      merged.insert(liveItem, at: anchorIndex + 1)
    } else {
      merged.append(liveItem)
    }
    return merged
  }

  /// Admitted tail turns whose `pi.user` entry has not been placed into `entries` yet (or that were cancelled/failed
  /// while queued) still belong in the visible transcript without touching older turns before `before`.
  private func itemsWithUnplacedTailTurns() -> [TranscriptItem] {
    guard !turns.isEmpty else { return snapshotItems }
    let visibleRequestIds = Set(snapshotItems.compactMap(\.requestId))
    let tailTurns: [Turn]
    if turns.contains(where: { $0.placed != nil }) {
      let minIndex: Int
      if before == nil {
        minIndex = 0
      } else if let firstVisible = snapshotItems.compactMap(\.requestId).first,
        let firstIndex = turns.firstIndex(where: { $0.requestId == firstVisible })
      {
        minIndex = firstIndex
      } else {
        minIndex = turns.count
      }
      tailTurns = turns.enumerated().compactMap { index, turn in
        guard turn.placed == false, !visibleRequestIds.contains(turn.requestId) else { return nil }
        guard turn.status == .pending || index >= minIndex else { return nil }
        return turn
      }
    } else if let lastPlacedRequestId = snapshotItems.reversed().compactMap(\.requestId).first,
      let lastPlacedIndex = turns.lastIndex(where: { $0.requestId == lastPlacedRequestId })
    {
      tailTurns = turns[(lastPlacedIndex + 1)...].filter { !visibleRequestIds.contains($0.requestId) }
    } else if snapshotItems.isEmpty, before == nil {
      tailTurns = turns
    } else {
      return snapshotItems
    }
    guard !tailTurns.isEmpty else { return snapshotItems }
    var result = snapshotItems
    var nextSeq = (result.last?.seq ?? -1) + 1
    for turn in tailTurns {
      result.append(.message(.init(
        seq: nextSeq,
        requestId: turn.requestId,
        live: false,
        role: .owner,
        text: turn.message,
        images: turn.images,
        files: turn.files,
        source: turn.source
      )))
      nextSeq += 1
      if turn.status == .failed {
        result.append(.error(.init(seq: nextSeq, requestId: turn.requestId, live: false)))
        nextSeq += 1
      }
    }
    return result
  }

  private func activePendingRequestId(for projection: ActivityProjection) -> String? {
    if let active = projection.activeRequestId {
      if let known = turns.first(where: { $0.requestId == active }), known.status != .pending {
        return nil
      }
      return active
    }
    let pendingTurns = turns.filter { $0.status == .pending }
    if pendingTurns.count == 1 {
      return pendingTurns[0].requestId
    }
    if pendingTurns.count > 1 {
      return nil
    }
    let pendingRequests = projection.requests.compactMap { request -> String? in
      guard case .pending(let pending) = request else { return nil }
      if let known = turns.first(where: { $0.requestId == pending.requestId }), known.status != .pending {
        return nil
      }
      return pending.requestId
    }
    return pendingRequests.count == 1 ? pendingRequests[0] : nil
  }
}

/// An actionable prompt shown on the composer when a submission or turn operation needs owner attention.
public struct ComposerNotice: Equatable, Sendable {
  public enum Action: Equatable, Sendable {
    case configureModel
    case unarchive
    case retrySend
    case restartCore

    public var label: String {
      switch self {
      case .configureModel: "配置模型"
      case .unarchive: "取消归档"
      case .retrySend: "重试发送"
      case .restartCore: "重新启动"
      }
    }
  }

  public var message: String
  public var action: Action?

  public init(message: String, action: Action? = nil) {
    self.message = message
    self.action = action
  }
}

/// One captured submission attempt pinned to a stable `requestId` until durable admission or definitive refusal.
public struct PendingSubmission: Equatable, Sendable {
  public let requestId: String
  public let conversationId: ConversationId
  public let rawText: String
  public let attachmentIds: [UUID]
  public let submission: Submission
  public let clearsDraft: Bool
  public let sourceFailedRequestId: String?
  public let sourcePlanCallId: String?

  public init(
    requestId: String = UUID().uuidString.lowercased(),
    conversationId: ConversationId,
    rawText: String,
    attachmentIds: [UUID] = [],
    submission: Submission,
    clearsDraft: Bool = true,
    sourceFailedRequestId: String? = nil,
    sourcePlanCallId: String? = nil
  ) {
    self.requestId = requestId
    self.conversationId = conversationId
    self.rawText = rawText
    self.attachmentIds = attachmentIds
    self.submission = submission
    self.clearsDraft = clearsDraft
    self.sourceFailedRequestId = sourceFailedRequestId
    self.sourcePlanCallId = sourcePlanCallId
  }
}

/// Active `ask_owner` tool waiting for the owner's answer on the open conversation.
public struct WaitingAsk: Equatable, Sendable {
  public let callId: String
  public let question: Question

  public init(callId: String, question: Question) {
    self.callId = callId
    self.question = question
  }

  /// Extracts the active waiting `ask_owner` call from transcript items, excluding any call already confirmed locally
  /// while awaiting the next `conversations.snapshot` refresh.
  public static func current(
    in items: [TranscriptItem],
    confirmedAnswers: [String: String] = [:]
  ) -> WaitingAsk? {
    for item in items.reversed() {
      guard case .tool(let tool) = item else { continue }
      let step = Step(tool)
      guard step.kind == .ask else { continue }
      if step.state == .waiting, step.question.answer == nil, confirmedAnswers[tool.callId] == nil {
        return WaitingAsk(callId: tool.callId, question: step.question)
      }
    }
    return nil
  }
}

/// Tracks `ask.answer` and `plan.set` / `PlanCard` execution interactions per conversation so card state always derives
/// from Core records plus explicit in-flight / recovery state rather than view-local `@State`.
public struct ConversationInteractionState: Equatable, Sendable {
  public static let maxAnswerCharacters = 4_000
  public static let planExecutionMessage = "按计划执行"

  public struct CardError: Equatable, Sendable {
    public let callId: String
    public let message: String

    public init(callId: String, message: String) {
      self.callId = callId
      self.message = message
    }
  }

  public struct PlanExecutionAttempt: Equatable, Sendable {
    public let callId: String
    public let requestId: String

    public init(callId: String, requestId: String) {
      self.callId = callId
      self.requestId = requestId
    }
  }

  public private(set) var answeringCallId: String?
  public private(set) var confirmedAnswers: [String: String] = [:]
  public var askError: CardError?

  public var isUpdatingPlan = false
  public private(set) var startingPlanCallId: String?
  public private(set) var pendingPlanExecution: PlanExecutionAttempt?
  public private(set) var startedPlanCallIds: Set<String> = []
  public var planError: CardError?

  public init() {}

  public mutating func beginAnswer(
    callId: String,
    rawAnswer: String,
    question: Question
  ) -> String? {
    guard answeringCallId == nil else { return nil }
    let trimmed = rawAnswer.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    if trimmed.count > Self.maxAnswerCharacters {
      askError = CardError(
        callId: callId,
        message: "回答最多 \(Self.maxAnswerCharacters) 个字符（当前 \(trimmed.count) 字），请缩短后再试。"
      )
      return nil
    }
    if !question.allowsText {
      let allowed = question.options.map { $0.label.trimmingCharacters(in: .whitespacesAndNewlines) }
      if !allowed.contains(trimmed) {
        askError = CardError(callId: callId, message: "这个问题只能从给出的选项里选一个回答。")
        return nil
      }
    }
    answeringCallId = callId
    if askError?.callId == callId { askError = nil }
    return trimmed
  }

  public mutating func confirmAnswer(callId: String, answer: String) {
    if answeringCallId == callId { answeringCallId = nil }
    if askError?.callId == callId { askError = nil }
    confirmedAnswers[callId] = answer
  }

  @discardableResult
  public mutating func failAnswer(callId: String, code: String) -> (message: String, shouldRefreshSnapshot: Bool) {
    if answeringCallId == callId { answeringCallId = nil }
    let outcome: (message: String, shouldRefreshSnapshot: Bool) = switch code {
    case "answer_conflict":
      ("这个问题已经有别的回答，正在同步最新记录。", true)
    case "unknown_ask":
      ("这个问题已经结束或暂未恢复就绪，已同步最新状态。", true)
    case "invalid_answer":
      ("回答不符合这个问题的选项要求，请从选项中选择。", false)
    case "core_exited", "runtime_unavailable":
      ("核心连接中断，回答尚未确认；恢复连接后可继续回答。", false)
    default:
      ("回答未完成（\(code)），请重试。", true)
    }
    askError = CardError(callId: callId, message: outcome.message)
    return outcome
  }

  public mutating func beginPlanExecution(callId: String) -> PlanExecutionAttempt? {
    guard !isUpdatingPlan, startingPlanCallId == nil else { return nil }
    let attempt: PlanExecutionAttempt
    if let existing = pendingPlanExecution, existing.callId == callId {
      attempt = existing
    } else {
      attempt = PlanExecutionAttempt(callId: callId, requestId: UUID().uuidString.lowercased())
      pendingPlanExecution = attempt
    }
    startingPlanCallId = callId
    if planError?.callId == callId { planError = nil }
    return attempt
  }

  public mutating func confirmPlanExecution(callId: String) {
    if startingPlanCallId == callId { startingPlanCallId = nil }
    if pendingPlanExecution?.callId == callId { pendingPlanExecution = nil }
    if planError?.callId == callId { planError = nil }
    startedPlanCallIds.insert(callId)
  }

  public mutating func failPlanExecution(callId: String, message: String) {
    if startingPlanCallId == callId { startingPlanCallId = nil }
    planError = CardError(callId: callId, message: message)
  }

  public mutating func reconcile(items: [TranscriptItem], turns: [Turn], plan: PlanState?) {
    for item in items {
      guard case .tool(let tool) = item else { continue }
      let step = Step(tool)
      if step.kind == .ask {
        if step.question.answer != nil {
          confirmedAnswers.removeValue(forKey: tool.callId)
          if askError?.callId == tool.callId { askError = nil }
        } else if step.state != .waiting, answeringCallId != tool.callId {
          if askError?.callId == tool.callId { askError = nil }
        }
      }
    }

    if let pending = pendingPlanExecution {
      let admittedIds = Set(turns.map(\.requestId))
      if admittedIds.contains(pending.requestId) {
        confirmPlanExecution(callId: pending.callId)
      } else if let plan, plan.on, plan.ready != nil, plan.ready != pending.callId {
        // A newer `plan_ready` superseded this pending plan execution.
        pendingPlanExecution = nil
        if planError?.callId == pending.callId { planError = nil }
      } else if Self.hasSubsequentTurnAfterPlan(callId: pending.callId, in: items, turns: turns) {
        // Another owner turn was sent after this `plan_ready`, so it is no longer waiting to start.
        pendingPlanExecution = nil
        if planError?.callId == pending.callId { planError = nil }
      }
    }
  }

  /// Whether `PlanCard` for `callId` should offer `"开始执行"`.
  /// True when Core marks `plan.on && plan.ready == callId`, or when `plan.set(on: false)` succeeded for `callId`
  /// and its pinned execution submission has not been admitted yet.
  public func isPlanActionable(callId: String, plan: PlanState?) -> Bool {
    if let plan, plan.on, plan.ready == callId { return true }
    if pendingPlanExecution?.callId == callId { return true }
    return false
  }

  /// Whether a settled `PlanCard` was started (as opposed to superseded by a revised plan), derived from Core transcript
  /// items across switches/restarts plus any just-confirmed local admission.
  public func wasPlanStarted(callId: String, items: [TranscriptItem]) -> Bool {
    if startedPlanCallIds.contains(callId) { return true }
    guard let planIndex = items.firstIndex(where: {
      if case .tool(let tool) = $0 { return tool.callId == callId && StepKind(tool: tool.name) == .plan }
      return false
    }) else { return false }
    for item in items[(planIndex + 1)...] {
      if case .tool(let tool) = item, StepKind(tool: tool.name) == .plan {
        return false
      }
      if case .message(let message) = item, message.role == .owner, message.source == nil {
        return message.text.trimmingCharacters(in: .whitespacesAndNewlines) == Self.planExecutionMessage
      }
    }
    return false
  }

  private static func hasSubsequentTurnAfterPlan(
    callId: String,
    in items: [TranscriptItem],
    turns: [Turn]
  ) -> Bool {
    guard let planIndex = items.firstIndex(where: {
      if case .tool(let tool) = $0 { return tool.callId == callId && StepKind(tool: tool.name) == .plan }
      return false
    }) else { return false }
    let planRequestId = items[planIndex].requestId
    let nonOwnerRequestIds = Set(turns.filter { $0.source != nil }.map(\.requestId))
    return items[(planIndex + 1)...].contains { item in
      if case .message(let msg) = item, msg.role == .owner {
        return msg.source == nil
      }
      if let req = item.requestId, req != planRequestId {
        return !nonOwnerRequestIds.contains(req)
      }
      return false
    }
  }
}

/// Tracks draft ownership, in-flight submission deduplication, lost-ACK idempotent retries, and active failure reruns
/// for one conversation.
public struct ConversationSubmissionState: Equatable, Sendable {
  public static let maxMessageCharacters = 4_000

  public var draftText = ""
  public private(set) var inFlight: PendingSubmission?
  public private(set) var unconfirmed: PendingSubmission?
  public private(set) var unconfirmedRetries: [String: PendingSubmission] = [:]
  public private(set) var unconfirmedPlanExecution: PendingSubmission?
  public var cancellingRequestId: String?
  public var notice: ComposerNotice?

  public init() {}

  public var isSubmitting: Bool { inFlight != nil }

  public mutating func setDraftText(_ text: String) {
    draftText = text
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if let unconfirmed, unconfirmed.submission.message != trimmed {
      self.unconfirmed = nil
      if unconfirmedPlanExecution == nil, notice?.action == .retrySend { notice = nil }
    }
  }

  public mutating func invalidateUnconfirmedAttachmentDraftIfNeeded(currentAttachmentIds: [UUID]) {
    if let unconfirmed, unconfirmed.attachmentIds != currentAttachmentIds {
      self.unconfirmed = nil
      if unconfirmedPlanExecution == nil, notice?.action == .retrySend { notice = nil }
    }
  }

  public mutating func resumeUnconfirmedSendIfMatching(
    conversationId: ConversationId,
    attachmentIds: [UUID] = []
  ) -> PendingSubmission? {
    guard inFlight == nil else { return nil }
    let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed.count <= Self.maxMessageCharacters,
      let unconfirmed,
      unconfirmed.conversationId == conversationId,
      unconfirmed.submission.message == trimmed,
      unconfirmed.attachmentIds == attachmentIds
    else { return nil }
    let attempt = PendingSubmission(
      requestId: unconfirmed.requestId,
      conversationId: conversationId,
      rawText: draftText,
      attachmentIds: attachmentIds,
      submission: unconfirmed.submission,
      clearsDraft: true
    )
    inFlight = attempt
    notice = nil
    return attempt
  }

  public mutating func beginSend(
    conversationId: ConversationId,
    attachmentIds: [UUID] = [],
    images: [MessageImage] = [],
    files: [String] = []
  ) -> PendingSubmission? {
    guard inFlight == nil else { return nil }
    let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty || !images.isEmpty || !files.isEmpty else { return nil }
    if trimmed.count > Self.maxMessageCharacters {
      notice = ComposerNotice(message: "单条消息最多 4,000 个字符（当前 \(trimmed.count) 字），请缩短后发送。")
      return nil
    }
    if let reused = resumeUnconfirmedSendIfMatching(conversationId: conversationId, attachmentIds: attachmentIds) {
      return reused
    }
    let requestId = UUID().uuidString.lowercased()
    let attempt = PendingSubmission(
      requestId: requestId,
      conversationId: conversationId,
      rawText: draftText,
      attachmentIds: attachmentIds,
      submission: Submission(
        requestId: requestId,
        conversationId: conversationId,
        message: trimmed,
        images: images.isEmpty ? nil : images,
        files: files.isEmpty ? nil : files
      ),
      clearsDraft: true
    )
    inFlight = attempt
    notice = nil
    return attempt
  }

  public mutating func beginRetryFailedTurn(
    conversationId: ConversationId,
    failedRequestId: String,
    message: String,
    imagesCount: Int? = nil,
    files: [String]? = nil
  ) -> PendingSubmission? {
    guard inFlight == nil else { return nil }
    let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
    let normalizedFiles = (files?.isEmpty == false) ? files : nil
    guard !trimmed.isEmpty || normalizedFiles != nil else {
      if (imagesCount ?? 0) > 0 {
        notice = ComposerNotice(message: "这条仅图片消息无法直接自动重发，请重新添加图片发送。")
      }
      return nil
    }
    let attempt: PendingSubmission
    if let existing = unconfirmedRetries[failedRequestId], existing.conversationId == conversationId {
      attempt = existing
    } else {
      var requestId = UUID().uuidString.lowercased()
      while requestId == failedRequestId { requestId = UUID().uuidString.lowercased() }
      attempt = PendingSubmission(
        requestId: requestId,
        conversationId: conversationId,
        rawText: message,
        submission: Submission(
          requestId: requestId,
          conversationId: conversationId,
          message: trimmed,
          files: normalizedFiles
        ),
        clearsDraft: false,
        sourceFailedRequestId: failedRequestId
      )
    }
    inFlight = attempt
    notice = nil
    return attempt
  }

  public mutating func beginPlanExecution(
    conversationId: ConversationId,
    callId: String,
    requestId: String,
    message: String = ConversationInteractionState.planExecutionMessage
  ) -> PendingSubmission? {
    guard inFlight == nil else { return nil }
    let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    let attempt = PendingSubmission(
      requestId: requestId,
      conversationId: conversationId,
      rawText: trimmed,
      submission: Submission(requestId: requestId, conversationId: conversationId, message: trimmed),
      clearsDraft: false,
      sourcePlanCallId: callId
    )
    inFlight = attempt
    notice = nil
    return attempt
  }

  @discardableResult
  public mutating func confirmAdmission(_ attempt: PendingSubmission) -> Set<UUID> {
    if inFlight?.requestId == attempt.requestId { inFlight = nil }
    if unconfirmed?.requestId == attempt.requestId { unconfirmed = nil }
    if unconfirmedPlanExecution?.requestId == attempt.requestId { unconfirmedPlanExecution = nil }
    if let failedId = attempt.sourceFailedRequestId, unconfirmedRetries[failedId]?.requestId == attempt.requestId {
      unconfirmedRetries.removeValue(forKey: failedId)
    }
    notice = nil
    if attempt.clearsDraft, draftText == attempt.rawText {
      draftText = ""
    }
    return attempt.clearsDraft ? Set(attempt.attachmentIds) : []
  }

  public mutating func refuse(_ attempt: PendingSubmission, code: String, readiness: AgentReadiness?) {
    if inFlight?.requestId == attempt.requestId { inFlight = nil }
    if unconfirmed?.requestId == attempt.requestId { unconfirmed = nil }
    if unconfirmedPlanExecution?.requestId == attempt.requestId { unconfirmedPlanExecution = nil }
    if let failedId = attempt.sourceFailedRequestId, unconfirmedRetries[failedId]?.requestId == attempt.requestId {
      unconfirmedRetries.removeValue(forKey: failedId)
    }
    notice = Self.notice(for: code, readiness: readiness)
  }

  public mutating func markUncertain(_ attempt: PendingSubmission, coreLost: Bool) {
    if inFlight?.requestId == attempt.requestId { inFlight = nil }
    if let failedId = attempt.sourceFailedRequestId {
      unconfirmedRetries[failedId] = attempt
    } else if attempt.sourcePlanCallId != nil {
      unconfirmedPlanExecution = attempt
    } else {
      unconfirmed = attempt
    }
    if attempt.sourcePlanCallId != nil {
      notice = coreLost
        ? ComposerNotice(message: "核心连接中断，计划尚未确认启动；重新启动后点“开始执行”会用原请求安全重试。", action: .restartCore)
        : ComposerNotice(message: "没收到核心回执；再点“开始执行”或“重试发送”会用同一请求安全重试，不会重复执行。", action: .retrySend)
    } else {
      notice = coreLost
        ? ComposerNotice(message: "核心连接中断，草稿已保留；重新启动后点发送会用原请求安全重试。", action: .restartCore)
        : ComposerNotice(message: "没收到核心回执，草稿已保留；点发送会用同一请求安全重试，不会重复执行。", action: .retrySend)
    }
  }

  @discardableResult
  public mutating func reconcile(turns: [Turn], coreConnected: Bool = true) -> Set<UUID> {
    let admitted = Set(turns.map(\.requestId))
    var clearedAttachments: Set<UUID> = []
    if let unconfirmed {
      if admitted.contains(unconfirmed.requestId) {
        clearedAttachments.formUnion(confirmAdmission(unconfirmed))
      } else if coreConnected, notice?.action == .restartCore {
        notice = ComposerNotice(message: "核心已恢复，上次发送尚未入库；点发送会用原请求安全重试。", action: .retrySend)
      }
    }
    if let planAttempt = unconfirmedPlanExecution {
      if admitted.contains(planAttempt.requestId) {
        clearedAttachments.formUnion(confirmAdmission(planAttempt))
      } else if coreConnected, notice?.action == .restartCore {
        notice = ComposerNotice(message: "核心已恢复，计划尚未启动；点“开始执行”或“重试发送”会用原请求安全重试。", action: .retrySend)
      }
    }
    for (_, retry) in unconfirmedRetries where admitted.contains(retry.requestId) {
      clearedAttachments.formUnion(confirmAdmission(retry))
    }
    if let cancelling = cancellingRequestId, turns.first(where: { $0.requestId == cancelling })?.status != .pending {
      cancellingRequestId = nil
    }
    return clearedAttachments
  }

  public static func isUncertainSubmitError(_ code: String) -> Bool {
    ["core_exited", "runtime_unavailable", "invalid_reply", "module_failed", "reply_too_large"].contains(code)
  }

  public static func notice(for code: String, readiness: AgentReadiness?) -> ComposerNotice {
    switch code {
    case "agent_not_configured":
      if readiness == .misconfigured {
        return ComposerNotice(message: "模型设置不完整或暂不可用，请检查模型配置。", action: .configureModel)
      }
      return ComposerNotice(message: "还没有配置模型，先添加服务商和模型就能开始聊。", action: .configureModel)
    case "conversation_archived":
      return ComposerNotice(message: "这段对话已归档，取消归档后才能继续发送。", action: .unarchive)
    case "images_not_supported":
      return ComposerNotice(message: "当前模型看不了图片，请切换支持图片的模型或移除图片。", action: .configureModel)
    case "unknown_conversation":
      return ComposerNotice(message: "找不到这段对话，请新建或切换对话后再试。")
    case "conversation_busy":
      return ComposerNotice(message: "当前对话仍在忙碌，请稍候再试。")
    default:
      return ComposerNotice(message: "发送未完成（\(code)），草稿已保留。")
    }
  }
}
