import SwiftUI
import WivynKit

/// The reading column and the composer under it.
struct ConversationView: View {
  let conversation: Conversation
  @Environment(Session.self) private var session
  /// The turn the evidence led to, kept for its marker; `glowing` is the brief light on it.
  @State private var focused: String?
  @State private var glowing = false
  @State private var bookmarkedFocusBlockId: String?
  @State private var flightCoordinator = FlightCoordinator()
  @State private var scrollEdgeModel = ScrollEdgeModel()
  @State private var selectionPill: (id: UUID, text: String, rect: CGRect)?
  @State private var atmosphere = AtmospherePreferences.shared
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Namespace private var composerSpace

  private var busy: Bool {
    conversation.turns.contains { $0.status == .pending } || session.isSubmitting(session.selection)
  }

  /// One of her explorations: hers, so it is read, not continued, rewound or forked.
  private var readOnly: Bool { session.exploring != nil && session.exploring == session.selection }

  var body: some View {
    let rawBlocks = TranscriptBlock.group(
      conversation.items,
      turns: conversation.turns,
      confirmedAnswers: session.confirmedAnswers(for: session.selection)
    )
    // While SendFlight v3 is in the air (~0.48s), hold back any brand-new trailing TraceView / response
    // blocks belonging to this just-sent turn so ScrollView (bottom-anchored) never shifts upward mid-flight
    // and misaligns the landing target. Once the orb blooms and hands off cleanly, they glide in below it.
    let inFlightRequestId = flightCoordinator.activeRequestId
      ?? flightCoordinator.active?.requestId
      ?? session.justSentRequestId
    let flightHoldingTrailing: Bool = {
      guard !reduceMotion, let reqId = inFlightRequestId,
            flightCoordinator.activeFlightOverlayId != nil || session.justSentRequestId != nil,
            let ownerIdx = rawBlocks.lastIndex(where: {
              if case .owner(let m) = $0 { return m.requestId == reqId }
              return false
            })
      else { return false }
      return ownerIdx < rawBlocks.count - 1
    }()
    let blocks: [TranscriptBlock] = {
      guard flightHoldingTrailing, let reqId = inFlightRequestId,
            let ownerIdx = rawBlocks.lastIndex(where: {
              if case .owner(let m) = $0 { return m.requestId == reqId }
              return false
            })
      else { return rawBlocks }
      return Array(rawBlocks.prefix(ownerIdx + 1))
    }()
    let settledTurnIds = Set(conversation.turns.filter { $0.status != .pending }.map(\.requestId))
    let fallbackStartDate = session.selected.flatMap { EditorialTime.parseISO($0.createdAt) }
    let firstTurnId = blocks.first?.turnRequestId
    let turnDates: [String: Date] = conversation.turns.reduce(into: [:]) { acc, turn in
      if let iso = turn.createdAt, let parsed = EditorialTime.parseISO(iso) {
        acc[turn.requestId] = parsed
      }
    }
    let activeBookmarks = atmosphere.editorialEnabled ? session.bookmarks.bookmarks(for: session.selection) : []
    let lastBlockForTurn: [String: String] = blocks.reduce(into: [:]) { acc, block in
      if let reqId = block.turnRequestId, settledTurnIds.contains(reqId) {
        acc[reqId] = block.id
      }
    }
    VStack(spacing: 0) {
      if conversation.items.isEmpty && !readOnly {
        if conversation.loaded {
          StartPage(
            conversation: conversation,
            composerSpace: composerSpace,
            onComposerFrame: { flightCoordinator.composerFrame = $0 }
          )
          .transition(.opacity)
        } else {
          Spacer()
        }
      } else {
        ScrollViewReader { reader in
          ScrollView {
            VStack(spacing: 0) {
              VStack(alignment: .leading, spacing: 0) {
                if conversation.hasMoreHistory || conversation.isLoadingOlder {
                  OlderHistoryHeader(loading: conversation.isLoadingOlder) {
                    let anchorId = blocks.first?.id
                    Task { @MainActor in
                      let loaded = await session.loadOlderHistory()
                      guard loaded, let anchorId else { return }
                      withTransaction(Transaction(animation: nil)) {
                        reader.scrollTo(anchorId, anchor: .top)
                      }
                      await Task.yield()
                      withTransaction(Transaction(animation: nil)) {
                        reader.scrollTo(anchorId, anchor: .top)
                      }
                    }
                  }
                  .padding(.bottom, 16)
                  .id("older-history-header")
                }
                ForEach(Array(blocks.enumerated()), id: \.element.id) { index, block in
                  let previous = index > 0 ? blocks[index - 1] : nil
                  let next = index + 1 < blocks.count ? blocks[index + 1] : nil
                  let dividerHeader: EditorialTime.SectionHeader? = {
                    guard atmosphere.editorialEnabled,
                          let reqId = block.turnRequestId,
                          reqId != previous?.turnRequestId
                    else { return nil }
                    let currentDate = turnDates[reqId] ?? (reqId == firstTurnId ? fallbackStartDate : nil)
                    guard let currentDate else { return nil }
                    let prevDate = blocks[..<index].reversed().lazy.compactMap { $0.turnRequestId.flatMap { turnDates[$0] ?? ($0 == firstTurnId ? fallbackStartDate : nil) } }.first
                    return EditorialTime.divider(from: prevDate, to: currentDate)
                  }()
                  let hasTurnChanges: Bool = {
                    guard let reqId = block.turnRequestId,
                          lastBlockForTurn[reqId] == block.id,
                          let summary = conversation.turnChanges[reqId]
                    else { return false }
                    return !summary.files.isEmpty
                  }()
                  let prevHadTurnChanges: Bool = {
                    guard let prev = previous,
                          let reqId = prev.turnRequestId,
                          lastBlockForTurn[reqId] == prev.id,
                          let summary = conversation.turnChanges[reqId]
                    else { return false }
                    return !summary.files.isEmpty
                  }()
                  let joinedFromPrevious: Bool = {
                    guard dividerHeader == nil, !prevHadTurnChanges, case .wivyn = block, case .wivyn = previous else { return false }
                    return true
                  }()
                  let joinedToNext: Bool = {
                    guard !hasTurnChanges, case .wivyn = block, case .wivyn = next else { return false }
                    if atmosphere.editorialEnabled, let nextReqId = next?.turnRequestId, nextReqId != block.turnRequestId {
                      let nextDate = turnDates[nextReqId]
                      let curDate = block.turnRequestId.flatMap { turnDates[$0] ?? ($0 == firstTurnId ? fallbackStartDate : nil) }
                      if let nextDate, EditorialTime.divider(from: curDate, to: nextDate) != nil {
                        return false
                      }
                    }
                    return true
                  }()
                  VStack(alignment: .leading, spacing: 8) {
                    if let dividerHeader {
                      EditorialTimeDivider(header: dividerHeader)
                    }
                    blockView(block, joinedFromPrevious: joinedFromPrevious, joinedToNext: joinedToNext)
                    if let reqId = block.turnRequestId,
                       lastBlockForTurn[reqId] == block.id,
                       let summary = conversation.turnChanges[reqId],
                       !summary.files.isEmpty
                    {
                      TurnChangesNote(
                        summary: summary,
                        canRewind: !busy && !readOnly,
                        onRewind: { session.openRewind(requestId: reqId) }
                      )
                    }
                  }
                  .padding(.top, dividerHeader != nil ? 6 : Self.blockSpacing(before: block, after: previous))
                  .background {
                    if glowing, let focused, block.turnRequestId == focused {
                      RoundedRectangle(cornerRadius: Metrics.radius + 4).fill(Palette.wisteriaSoft.opacity(0.6)).padding(-10)
                        .transition(.mist(blur: 8, scale: 0.98))
                    }
                  }
                  .overlay(alignment: .topLeading) {
                    if let focused, block.id == Self.firstBlock(of: focused, in: blocks)?.id {
                      // A clear Text, because an empty view never reaches the accessibility tree.
                      Text(" ").font(Typeface.ui(1)).foregroundStyle(.clear).accessibilityLabel("从记忆回到的这一轮")
                    }
                  }
                  .id(block.id)
                  .transition(.opacity.combined(with: .offset(y: 6)))
                }
              }
              .animation(reduceMotion ? nil : Motion.responseSpring(response: 0.30, dampingFraction: 0.88), value: flightHoldingTrailing)
              .frame(maxWidth: Metrics.column)
              .padding(.horizontal, 32)
              .padding(.top, 28)
              .padding(.bottom, 24)
              .frame(maxWidth: .infinity)
              Color.clear
                .frame(height: 1)
                .id("transcript-bottom")
            }
          }
          .defaultScrollAnchor(.top, for: .alignment)
          .defaultScrollAnchor(.bottom, for: .initialOffset)
          .defaultScrollAnchor(.bottom, for: .sizeChanges)
          .id(session.selection)
          .transition(.opacity)
          .animation(Motion.fade(0.15), value: session.selection)
          .onScrollGeometryChange(for: ScrollEdgeMetrics.self) { geo in
            let topDistance = max(0, geo.contentOffset.y + geo.contentInsets.top)
            let maxOffset = max(0, geo.contentSize.height + geo.contentInsets.top + geo.contentInsets.bottom - geo.containerSize.height)
            let bottomDistance = max(0, maxOffset - topDistance)
            return ScrollEdgeMetrics.evaluate(distanceFromTop: topDistance, distanceFromBottom: bottomDistance)
          } action: { _, metrics in
            scrollEdgeModel.update(metrics)
          }
          .onScrollPhaseChange { _, newPhase in
            if newPhase != .idle, selectionPill != nil {
              selectionPill = nil
            }
          }
          .overlay { ScrollEdgeShadowOverlay(model: scrollEdgeModel) }
          .overlay(alignment: .topTrailing) {
            if !activeBookmarks.isEmpty {
              BookmarkIndexPill(
                bookmarks: activeBookmarks,
                onJump: { item in
                  WivynSoundEngine.shared.trigger(.quoteTuck)
                  withAnimation(Motion.spring(0.36) ?? Motion.leave) {
                    reader.scrollTo(item.blockId, anchor: .center)
                    bookmarkedFocusBlockId = item.blockId
                  }
                  DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                    if bookmarkedFocusBlockId == item.blockId {
                      withAnimation(Motion.fade(0.45)) { bookmarkedFocusBlockId = nil }
                    }
                  }
                },
                onRemove: { item in
                  session.bookmarks.remove(conversationId: item.conversationId, blockId: item.blockId)
                  WivynSoundEngine.shared.trigger(.pulseTap)
                }
              )
              .padding(.top, 12)
              .padding(.trailing, 14)
              .transition(.mist(blur: 4, scale: 0.92))
            }
          }
          .onScrollGeometryChange(for: Int.self) { Int($0.visibleRect.height) } action: { _, _ in
            guard flightCoordinator.isFlying else { return }
            reader.scrollTo("transcript-bottom", anchor: .bottom)
          }
          .task(id: flightCoordinator.activeRequestId ?? session.justSentRequestId) {
            guard (flightCoordinator.activeRequestId ?? session.justSentRequestId) != nil else { return }
            await Task.yield()
            if reduceMotion {
              reader.scrollTo("transcript-bottom", anchor: .bottom)
            } else {
              withAnimation(Motion.spring(0.32, bounce: 0.04) ?? Motion.leave) {
                reader.scrollTo("transcript-bottom", anchor: .bottom)
              }
            }
          }
          .task(id: session.focus?.requestId) {
            guard let requestId = session.focus?.requestId else { return }
            await land(on: requestId, reader: reader)
          }
        }
        if readOnly {
          ExplorationNote().frame(maxWidth: Metrics.column).padding(.horizontal, 32).padding(.bottom, 16)
        } else {
          Composer(conversation: conversation, todos: docked, placeholder: composerPlaceholder)
            .matchedGeometryEffect(id: "composer", in: composerSpace)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("conversation")) } action: { frame in
              if frame.width > 0, frame.height > 0 { flightCoordinator.composerFrame = frame }
            }
            .frame(maxWidth: Metrics.column + Composer.bleed * 2).padding(.horizontal, 32 - Composer.bleed).padding(.bottom, 16)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .coordinateSpace(name: "conversation")
    .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("conversation")) } action: { rect in
      if rect.width > 0, rect.height > 0 { flightCoordinator.conversationBounds = rect }
    }
    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { rect in
      if rect.width > 0, rect.height > 0 { flightCoordinator.conversationGlobalFrame = rect }
    }
    .environment(\.flightCoordinator, flightCoordinator)
    .overlay(alignment: .topLeading) {
      SendFlightOverlay(coordinator: flightCoordinator) { message in
        OwnerTextBubble(text: message.text, drawSurface: false)
      }
    }
    .overlay(alignment: .topLeading) {
      QuoteFlightOverlay(coordinator: flightCoordinator)
    }
    .overlay(alignment: .topLeading) {
      if let pill = selectionPill, flightCoordinator.conversationBounds.width > 0 {
        SelectionActionPill(
          text: pill.text,
          anchorRect: pill.rect,
          containerSize: flightCoordinator.conversationBounds.size,
          onQuote: { origin in
            let text = pill.text
            let rect = pill.rect
            selectionPill = nil
            quoteWithFlight(text, originRect: rect, originCenter: origin)
          },
          onDismiss: {
            withAnimation(Motion.fade(0.12)) {
              selectionPill = nil
            }
          }
        )
        .id(pill.id)
      }
    }
    .onChange(of: session.selection) { oldSelection, newSelection in
      focused = nil
      glowing = false
      selectionPill = nil
      scrollEdgeModel.reset()
      // Sending the first message from a blank draft promotes `selection` from `nil` to the newly created ID;
      // preserve the just-launched SendFlight instead of cancelling it mid-takeoff.
      let promotedFromDraft = oldSelection == nil && newSelection != nil
        && (session.justSentRequestId != nil || flightCoordinator.activeRequestId != nil)
      if !promotedFromDraft {
        flightCoordinator.cancel()
      }
    }
    .onDisappear {
      selectionPill = nil
      flightCoordinator.cancel()
    }
    .onReceive(NotificationCenter.default.publisher(for: .wivynSelectionChanged)) { notification in
      guard !readOnly,
            let payload = notification.userInfo?["payload"] as? SelectionPopoverPayload,
            let localRect = flightCoordinator.conversationRect(fromScreenRect: payload.screenRect) else {
        if selectionPill != nil {
          withAnimation(Motion.fade(0.12)) { selectionPill = nil }
        }
        return
      }
      selectionPill = (id: UUID(), text: payload.text, rect: localRect)
    }
    .onReceive(NotificationCenter.default.publisher(for: .wivynQuoteSelection)) { notification in
      guard let text = notification.userInfo?["text"] as? String else { return }
      var originRect: CGRect?
      var origin: CGPoint?
      if let rectValue = notification.userInfo?["screenRect"] as? NSValue,
         let localRect = flightCoordinator.conversationRect(fromScreenRect: rectValue.rectValue) {
        originRect = localRect
        origin = CGPoint(x: localRect.midX, y: localRect.midY)
      }
      quoteWithFlight(text, originRect: originRect, originCenter: origin)
    }
    .sheet(session.rewindSheet != nil, close: { session.closeRewind() }) { RewindSheet() }
  }

  /// Turn-aware vertical rhythm: generous air before a new owner turn, tight grouping between trace and reply.
  private static func blockSpacing(before current: TranscriptBlock, after previous: TranscriptBlock?) -> CGFloat {
    guard let previous else { return 0 }
    if case .owner = current { return 22 }
    switch (previous, current) {
    case (.owner, _): return 13
    case (.wivyn, .wivyn): return 4
    case (.trace, .wivyn), (.wivyn, .trace), (.trace, .trace): return 8
    default: return 11
    }
  }

  private static func firstBlock(of requestId: String, in blocks: [TranscriptBlock]) -> TranscriptBlock? {
    blocks.first { $0.turnRequestId == requestId }
  }

  /// The transcript as the session holds it now, which older pages loaded since this view was made have joined.
  private var loadedBlocks: [TranscriptBlock] {
    TranscriptBlock.group(session.conversation.items, turns: session.conversation.turns, confirmedAnswers: session.confirmedAnswers(for: session.selection))
  }

  /// Loads older pages until the turn is there, scrolls it to the middle and lights it briefly, the way things come
  /// into focus in the app. A turn that never turns up leaves the conversation where it opened.
  private func land(on requestId: String, reader: ScrollViewProxy) async {
    var target = Self.firstBlock(of: requestId, in: loadedBlocks)
    while target == nil, session.conversation.hasMoreHistory {
      guard await session.loadOlderHistory() else { break }
      target = Self.firstBlock(of: requestId, in: loadedBlocks)
    }
    guard let target, !Task.isCancelled else { return }
    focused = requestId
    await Task.yield()
    withTransaction(Transaction(animation: nil)) { reader.scrollTo(target.id, anchor: .center) }
    await Task.yield()
    withTransaction(Transaction(animation: nil)) { reader.scrollTo(target.id, anchor: .center) }
    withAnimation(Motion.reveal ?? Motion.enter) { glowing = true }
    try? await Task.sleep(for: .seconds(1.6))
    withAnimation(Motion.leave) { glowing = false }
  }

  @ViewBuilder
  private func blockView(
    _ block: TranscriptBlock,
    joinedFromPrevious: Bool = false,
    joinedToNext: Bool = false
  ) -> some View {
    switch block {
    case .owner(let message):
      let canFlyText = !reduceMotion && !message.text.isEmpty
      let isJustSent = message.requestId != nil && message.requestId == session.justSentRequestId
      let isFlying = flightCoordinator.isFlying(message.requestId)
      OwnerMessage(
        message: message,
        canRewind: !busy && !readOnly && message.requestId != nil,
        trackFlight: canFlyText && (isJustSent || isFlying),
        hiddenForFlight: canFlyText && (isJustSent || isFlying),
        onBubbleFrame: { rect in
          handleOwnerBubbleFrame(message: message, targetFrame: rect)
        },
        onRewind: {
          if let reqId = message.requestId {
            session.openRewind(requestId: reqId)
          }
        },
        onFork: {
          if let reqId = message.requestId {
            session.forkConversation(from: reqId)
          }
        },
        onQuote: {
          if !message.text.isEmpty {
            quoteWithFlight(message.text)
          }
        }
      )
      .task(id: isJustSent) {
        if isJustSent, !canFlyText, let reqId = message.requestId {
          _ = session.consumeJustSent(reqId)
        }
      }
    case .wivyn(let message):
      let segments = WivynBubbleSplitter.split(message.text, live: message.live)
      let cleanPlain = WivynBubbleSplitter.plainText(message.text)
      TranscriptBookmarkRow(
        conversationId: session.selection,
        blockId: block.id,
        messageText: cleanPlain,
        live: message.live,
        highlighted: bookmarkedFocusBlockId == block.id
      ) {
        VStack(alignment: .leading, spacing: 8) {
          if !segments.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
              ForEach(Array(segments.enumerated()), id: \.offset) { segIndex, segment in
                let joinedTop = segIndex > 0 || joinedFromPrevious
                let joinedBottom = segIndex < segments.count - 1 || joinedToNext
                let segmentLive = message.live && segIndex == segments.count - 1
                WivynMessageBubble(
                  text: segment,
                  live: segmentLive,
                  joinedTop: joinedTop,
                  joinedBottom: joinedBottom
                )
                .contextMenu {
                  Button("引用到输入框", systemImage: "text.quote") {
                    quoteWithFlight(segment)
                  }
                  if atmosphere.editorialEnabled, !message.live, let convId = session.selection {
                    let isPinned = session.bookmarks.bookmark(conversationId: convId, blockId: block.id) != nil
                    Button(isPinned ? "取下紫藤书签" : "夹一枚紫藤书签", systemImage: isPinned ? "bookmark.slash" : "bookmark") {
                      let added = session.bookmarks.toggle(conversationId: convId, blockId: block.id, text: cleanPlain)
                      WivynSoundEngine.shared.trigger(added ? .quoteTuck : .pulseTap)
                    }
                  }
                  if !busy, !readOnly, let reqId = message.requestId {
                    Button("从此处分叉对话", systemImage: "arrow.triangle.branch") {
                      session.forkConversation(from: reqId)
                    }
                  }
                }
                .transition(.opacity.combined(with: .offset(y: 4)))
              }
            }
          }
          if !message.live {
            LinkPreviewStrip(text: cleanPlain, alignment: .leading, maxWidth: 480)
          }
        }
      }
    case .trace(_, let steps, let turnThinking): TraceView(steps: steps, turnThinking: turnThinking).equatable()
    case .ask(let tool): AskCard(step: Step(tool))
    case .plan(let tool):
      PlanCard(
        step: Step(tool),
        ready: session.isPlanActionable(callId: tool.callId),
        busy: busy || readOnly
      )
    case .failed(_, let requestId):
      FailureNote(canRetry: !busy && !readOnly) { session.retryFailedTurn(requestId) }
    case .stopped: StoppedNote(readOnly: readOnly)
    }
  }
  private func quoteWithFlight(_ text: String, originRect: CGRect? = nil, originCenter: CGPoint? = nil) {
    let hasQuotes = !session.quotes(for: session.selection).isEmpty
    flightCoordinator.launchQuote(
      text: text,
      originRect: originRect,
      originCenter: originCenter,
      composerHasQuotes: hasQuotes
    ) {
      withAnimation(Motion.responseSpring(response: 0.24, dampingFraction: 0.88)) {
        session.addQuote(text)
      }
    }
  }

  private func handleOwnerBubbleFrame(message: TranscriptItem.Message, targetFrame: CGRect) {
    guard let reqId = message.requestId else { return }
    guard !flightCoordinator.isFlying(reqId) else { return }
    guard session.consumeJustSent(reqId) else { return }
    guard !reduceMotion, targetFrame.width > 0, targetFrame.height > 0 else { return }

    flightCoordinator.launch(
      requestId: reqId,
      message: message,
      targetFrame: targetFrame
    )
  }
}

private extension ConversationView {
  /// The task list while there is work left (or while a running turn finishes its final completed step). A plan that
  /// waits for the owner already lists its steps. Never pops a stale completed bar up mid-SendFlight or at the start
  /// of a brand-new turn before any new work begins, keeping the scroll anchor rock-solid during landing.
  var docked: [Todo] {
    let hasOpenPlan = conversation.plan?.on == true && conversation.plan?.ready != nil
    guard !hasOpenPlan, !conversation.todos.isEmpty else { return [] }
    let hasIncomplete = conversation.todos.contains { $0.status != .completed }
    if hasIncomplete { return conversation.todos }
    let inFlight = flightCoordinator.activeFlightOverlayId != nil || session.justSentRequestId != nil
    guard !inFlight else { return [] }
    let pendingTurn = conversation.turns.last(where: { $0.status == .pending })
    guard let pendingTurn else { return [] }
    // Only keep a 100%-completed todo bar visible if the current pending turn actually touched tools/work,
    // not when a brand-new owner message just started a fresh turn after a previous completed checklist.
    let currentTurnHasWork = conversation.items.contains { item in
      guard item.requestId == pendingTurn.requestId else { return false }
      switch item {
      case .tool, .reasoning, .partial: return true
      case .message(let m): return m.role == .wivyn
      case .error: return false
      }
    }
    return currentTurnHasWork ? conversation.todos : []
  }

  /// Placeholder reflecting whether Wivyn waits on `ask_owner` and whether free-text answers are allowed.
  var composerPlaceholder: String {
    guard let waiting = session.waitingAsk else { return "和 Wivyn 说点什么…" }
    guard waiting.question.allowsText else { return "请从上面的选项里选一个回答…" }
    return waiting.question.options.isEmpty ? "直接输入你的回答…" : "回答 Wivyn，或者选一个…"
  }
}

private extension TranscriptBlock {
  var turnRequestId: String? {
    switch self {
    case .owner(let msg), .wivyn(let msg): msg.requestId
    case .trace(_, let steps, _):
      steps.lazy.compactMap { item -> String? in
        switch item {
        case .tool(let t): t.requestId
        case .reasoning(let r): r.requestId
        case .message(let m): m.requestId
        case .error(let e): e.requestId
        case .partial(let p): p.requestId
        }
      }.first
    case .ask(let tool), .plan(let tool): tool.requestId
    case .failed(_, let reqId): reqId
    case .stopped: nil
    }
  }
}

/// The owner's text bubble surface, shared between the transcript row and the in-flight send overlay.
private struct OwnerTextBubble: View {
  let text: String
  var drawSurface: Bool = true

  var body: some View {
    Text(text)
      .font(.system(size: Metrics.body))
      // PingFang SC 13pt natural line height is ~18pt; +5pt gives ~23pt airy spacing matching Prose.
      .lineSpacing(Metrics.bodyLeading)
      .tracking(Metrics.bodyTracking)
      .foregroundStyle(Palette.inkBody)
      .textSelection(.enabled)
      .accessibilityIdentifier("transcript.owner")
      .padding(.horizontal, 12)
      .padding(.vertical, 7.5)
      .background {
        if drawSurface {
          RoundedRectangle(cornerRadius: Metrics.radius)
            .fill(Palette.wisteriaSoft)
            .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line.opacity(0.55), lineWidth: 0.5))
        }
      }
  }
}

/// A standalone file or folder card sent by the owner, matching the composer tray's visual grammar.
private struct OwnerAttachmentCard: View {
  let path: String
  @State private var hovered = false

  private var isFolder: Bool { path.hasSuffix("/") }
  private var cleanedPath: String { isFolder && path != "/" ? String(path.dropLast()) : path }
  private var fileURL: URL { URL(filePath: cleanedPath) }
  private var displayName: String {
    let leaf = fileURL.lastPathComponent
    return leaf.isEmpty ? path : leaf
  }
  private var kindLabel: String {
    if isFolder { return "文件夹" }
    let ext = (displayName as NSString).pathExtension.uppercased()
    return ext.isEmpty ? "文件" : "\(ext) 文件"
  }

  var body: some View {
    Button {
      openFile()
    } label: {
      HStack(spacing: 9) {
        Image(systemName: isFolder ? "folder" : fileSymbol(for: displayName))
          .font(Typeface.ui(12, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
          .frame(width: 28, height: 28)
          .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 7))

        VStack(alignment: .leading, spacing: 1.5) {
          Text(displayName)
            .font(.system(size: Metrics.label, weight: .medium))
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
            .truncationMode(.middle)
          Text(kindLabel)
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
        }
        .frame(maxWidth: 260, alignment: .leading)
      }
      .padding(.leading, 8)
      .padding(.trailing, 12)
      .padding(.vertical, 7)
      .background(hovered ? Palette.hover : Palette.surface, in: .rect(cornerRadius: Metrics.radius))
      .overlay(
        RoundedRectangle(cornerRadius: Metrics.radius)
          .strokeBorder(hovered ? Palette.line2 : Palette.line, lineWidth: 0.5)
      )
      .contentShape(.rect(cornerRadius: Metrics.radius))
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 && !ScrollActivity.isScrolling }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .help(path)
    .contextMenu {
      Button("打开", systemImage: "arrow.up.forward.app") {
        openFile()
      }
      Button("在访达中显示", systemImage: "folder") {
        ImageCache.revealOrOpen(fileURL)
      }
      Button("复制路径", systemImage: "doc.on.doc") {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(cleanedPath, forType: .string)
      }
    }
    .accessibilityLabel("\(kindLabel) \(displayName)")
    .accessibilityIdentifier("transcript.owner.file")
  }

  private func openFile() {
    if FileManager.default.fileExists(atPath: cleanedPath) {
      NSWorkspace.shared.open(fileURL)
    } else {
      ImageCache.revealOrOpen(fileURL)
    }
  }
}

/// Fallback badge for older transcript turns that only recorded an image count without local paths.
private struct OwnerFallbackImagePill: View {
  let count: Int

  var body: some View {
    HStack(spacing: 5) {
      Image(systemName: "photo")
        .font(Typeface.ui(11, weight: .medium))
        .foregroundStyle(Palette.wisteriaInk)
      Text("\(count) 张图片")
        .font(.system(size: Metrics.label, weight: .medium))
        .foregroundStyle(Palette.ink2)
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 6)
    .background(Palette.surface, in: .rect(cornerRadius: Metrics.radius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line, lineWidth: 0.5))
  }
}

/// The owner's turn on the right: standalone images, standalone file cards, and the tinted text bubble stacked cleanly.
private struct OwnerMessage: View {
  let message: TranscriptItem.Message
  var canRewind = false
  var trackFlight = false
  var hiddenForFlight = false
  var onBubbleFrame: (CGRect) -> Void = { _ in }
  var onRewind: () -> Void = {}
  var onFork: () -> Void = {}
  var onQuote: () -> Void = {}
  @State private var hovered = false

  private var imageCount: Int { message.images ?? 0 }
  private var imagePaths: [String] { message.imagePaths ?? [] }
  private var files: [String] { message.files ?? [] }

  var body: some View {
    HStack(alignment: .bottom, spacing: 8) {
      Spacer(minLength: 72)
      if canRewind {
        Button(action: onRewind) {
          Image(systemName: "arrow.uturn.backward")
            .font(Typeface.ui(10.5, weight: .medium))
            .foregroundStyle(Palette.ink3)
            .frame(width: 24, height: 24)
            .background(Palette.surface.opacity(hovered ? 1 : 0), in: .rect(cornerRadius: 6))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        // Faint but visible at rest: a hover-only control was never found (WIVYN-118).
        .opacity(hovered ? 1 : 0.32)
        .padding(.bottom, 4.5)
        .help("回退到此轮之前…")
        .accessibilityLabel("回退到此轮之前")
        .accessibilityIdentifier("transcript.rewind.\(message.requestId ?? "")")
      }
      VStack(alignment: .trailing, spacing: 6) {
        if !imagePaths.isEmpty {
          OwnerImageThumbnails(paths: imagePaths)
            .opacity(hiddenForFlight ? 0 : 1)
            .animation(Motion.fade(0.16), value: hiddenForFlight)
        } else if imageCount > 0 {
          OwnerFallbackImagePill(count: imageCount)
            .opacity(hiddenForFlight ? 0 : 1)
            .animation(Motion.fade(0.16), value: hiddenForFlight)
        }

        if !files.isEmpty {
          VStack(alignment: .trailing, spacing: 5) {
            ForEach(Array(files.enumerated()), id: \.offset) { _, path in
              OwnerAttachmentCard(path: path)
            }
          }
          .opacity(hiddenForFlight ? 0 : 1)
          .animation(Motion.fade(0.16), value: hiddenForFlight)
        }

        if !message.text.isEmpty {
          OwnerTextBubble(text: message.text)
            .opacity(hiddenForFlight ? 0 : 1)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("conversation")) } action: { rect in
              if trackFlight {
                onBubbleFrame(rect)
              }
            }
        }

        if !message.text.isEmpty {
          LinkPreviewStrip(text: message.text, alignment: .trailing, maxWidth: 420)
            .opacity(hiddenForFlight ? 0 : 1)
        }
      }
      .contextMenu {
        if !message.text.isEmpty {
          Button("引用到输入框", systemImage: "text.quote", action: onQuote)
        }
        if canRewind {
          Button("从此处分叉对话", systemImage: "arrow.triangle.branch", action: onFork)
          Button("回退到此轮之前…", systemImage: "arrow.uturn.backward", action: onRewind)
        }
      }
    }
    .onHover { hovered = $0 }
    .animation(Motion.hoverOut, value: hovered)
  }
}

/// Where the composer would be under one of her explorations: one line saying whose it is.
private struct ExplorationNote: View {
  var body: some View {
    HStack(spacing: 6) {
      Image(systemName: ChangesetOrigin.explore.symbol).font(Typeface.ui(10.5)).foregroundStyle(Palette.wisteriaInk)
      Text("这是她自己出门去弄明白的事，在这里只能看。")
        .font(.system(size: Metrics.label))
        .foregroundStyle(Palette.ink3)
    }
    .frame(maxWidth: .infinity, minHeight: 32)
    .accessibilityElement(children: .combine)
  }
}

private struct OlderHistoryHeader: View {
  let loading: Bool
  let action: () -> Void

  var body: some View {
    HStack {
      Spacer(minLength: 0)
      if loading {
        HStack(spacing: 6) {
          Spinner(size: 10)
          Text("正在加载更早的消息…")
            .font(.system(size: Metrics.label))
            .foregroundStyle(Palette.ink3)
        }
        .frame(height: 26)
      } else {
        Button("加载更早的消息", action: action)
          .buttonStyle(QuietButton())
          .accessibilityIdentifier("conversation.loadOlder")
      }
      Spacer(minLength: 0)
    }
    .padding(.bottom, 4)
  }
}
