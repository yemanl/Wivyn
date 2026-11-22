import SwiftUI
import WivynKit

/// The reading column and the composer under it.
struct ConversationView: View {
  let conversation: Conversation
  @Environment(Session.self) private var session
  /// The turn the evidence led to, kept for its marker; `glowing` is the brief light on it.
  @State private var focused: String?
  @State private var glowing = false
  @State private var composerFrame: CGRect = .zero
  @State private var flight: SendFlight?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Namespace private var composerSpace

  private struct SendFlight: Equatable {
    let requestId: String
    let message: TranscriptItem.Message
    let startCenter: CGPoint
    var targetFrame: CGRect
    var flying = false
  }

  private var busy: Bool {
    conversation.turns.contains { $0.status == .pending } || session.isSubmitting(session.selection)
  }

  /// One of her explorations: hers, so it is read, not continued, rewound or forked.
  private var readOnly: Bool { session.exploring != nil && session.exploring == session.selection }

  var body: some View {
    let blocks = TranscriptBlock.group(
      conversation.items,
      turns: conversation.turns,
      confirmedAnswers: session.confirmedAnswers(for: session.selection)
    )
    let settledTurnIds = Set(conversation.turns.filter { $0.status != .pending }.map(\.requestId))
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
            onComposerFrame: { composerFrame = $0 }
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
                  VStack(alignment: .leading, spacing: 8) {
                    blockView(block)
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
                  .padding(.top, Self.blockSpacing(before: block, after: previous))
                  .background {
                    if glowing, let focused, block.turnRequestId == focused {
                      RoundedRectangle(cornerRadius: Metrics.radius + 4).fill(Palette.wisteriaSoft.opacity(0.6)).padding(-10)
                        .transition(.mist(blur: 8, scale: 0.98))
                    }
                  }
                  .overlay(alignment: .topLeading) {
                    if let focused, block.id == Self.firstBlock(of: focused, in: blocks)?.id {
                      // A clear Text, because an empty view never reaches the accessibility tree.
                      Text(" ").font(.system(size: 1)).foregroundStyle(.clear).accessibilityLabel("从记忆回到的这一轮")
                    }
                  }
                  .id(block.id)
                }
              }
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
          .onScrollGeometryChange(for: Int.self) { Int($0.visibleRect.height) } action: { _, _ in
            guard flight != nil else { return }
            reader.scrollTo("transcript-bottom", anchor: .bottom)
          }
          .task(id: flight?.requestId ?? session.justSentRequestId) {
            guard (flight?.requestId ?? session.justSentRequestId) != nil else { return }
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
              if frame.width > 0, frame.height > 0 { composerFrame = frame }
            }
            .frame(maxWidth: Metrics.column + Composer.bleed * 2).padding(.horizontal, 32 - Composer.bleed).padding(.bottom, 16)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .coordinateSpace(name: "conversation")
    .overlay(alignment: .topLeading) {
      if let flight {
        let target = flight.targetFrame
        let currentCenter = flight.flying
          ? CGPoint(x: target.midX, y: target.midY)
          : flight.startCenter
        OwnerBubbleContent(message: flight.message)
          .frame(width: target.width, height: target.height, alignment: .trailing)
          .scaleEffect(flight.flying ? 1 : 0.86, anchor: .center)
          .opacity(flight.flying ? 1 : 0.92)
          .position(currentCenter)
          .allowsHitTesting(false)
      }
    }
    .onChange(of: session.selection) {
      focused = nil
      glowing = false
      flight = nil
    }
    .onReceive(NotificationCenter.default.publisher(for: .wivynQuoteSelection)) { notification in
      guard let text = notification.userInfo?["text"] as? String else { return }
      session.addQuote(text)
    }
    .sheet(session.rewindSheet != nil, close: { session.closeRewind() }) { RewindSheet() }
  }

  /// Turn-aware vertical rhythm: generous air before a new owner turn, tight grouping between trace and reply.
  private static func blockSpacing(before current: TranscriptBlock, after previous: TranscriptBlock?) -> CGFloat {
    guard let previous else { return 0 }
    if case .owner = current { return 22 }
    switch (previous, current) {
    case (.owner, _): return 13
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
  private func blockView(_ block: TranscriptBlock) -> some View {
    switch block {
    case .owner(let message):
      let isJustSent = message.requestId != nil && message.requestId == session.justSentRequestId
      let isFlying = message.requestId != nil && flight?.requestId == message.requestId
      OwnerMessage(
        message: message,
        canRewind: !busy && !readOnly && message.requestId != nil,
        trackFlight: !reduceMotion && (isJustSent || isFlying),
        hiddenForFlight: !reduceMotion && (isJustSent || isFlying),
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
            session.addQuote(message.text)
          }
        }
      )
    case .wivyn(let message):
      VStack(alignment: .leading, spacing: 8) {
        Prose(text: message.text, live: message.live).equatable().padding(.horizontal, -Prose.bleed)
        if !message.live {
          LinkPreviewStrip(text: message.text, alignment: .leading, maxWidth: 480)
        }
      }
      .contextMenu {
        if !message.text.isEmpty {
          Button("引用到输入框", systemImage: "text.quote") {
            session.addQuote(message.text)
          }
        }
        if !busy, !readOnly, let reqId = message.requestId {
          Button("从此处分叉对话", systemImage: "arrow.triangle.branch") {
            session.forkConversation(from: reqId)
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
  private func handleOwnerBubbleFrame(message: TranscriptItem.Message, targetFrame: CGRect) {
    guard let reqId = message.requestId else { return }
    if flight?.requestId == reqId {
      if targetFrame.width > 0, targetFrame.height > 0 {
        flight?.targetFrame = targetFrame
      }
      return
    }
    guard session.consumeJustSent(reqId) else { return }
    guard !reduceMotion, targetFrame.width > 0, targetFrame.height > 0 else { return }

    let startCenter: CGPoint
    if composerFrame.width > 0, composerFrame.height > 0 {
      // Launch from the input capsule inside the composer (above the ~32pt bottom toolbar, unaffected by docked todos).
      let composerTextStartX = composerFrame.minX + 46 + targetFrame.width / 2
      let startX = min(targetFrame.midX, max(composerFrame.minX + targetFrame.width / 2 + 12, composerTextStartX))
      let startY = max(composerFrame.minY + 24, composerFrame.maxY - 54)
      startCenter = CGPoint(x: startX, y: startY)
    } else {
      startCenter = CGPoint(x: targetFrame.midX, y: targetFrame.midY + 64)
    }

    flight = SendFlight(
      requestId: reqId,
      message: message,
      startCenter: startCenter,
      targetFrame: targetFrame,
      flying: false
    )
    DispatchQueue.main.async {
      guard flight?.requestId == reqId else { return }
      withAnimation(Motion.spring(0.42, bounce: 0.16) ?? Motion.leave) {
        flight?.flying = true
      } completion: {
        if flight?.requestId == reqId {
          flight = nil
        }
      }
    }
  }
}

private extension ConversationView {
  /// The task list while there is work left (or while a running turn finishes its final completed step). A plan that
  /// waits for the owner already lists its steps.
  var docked: [Todo] {
    let hasOpenPlan = conversation.plan?.on == true && conversation.plan?.ready != nil
    let hasIncomplete = conversation.todos.contains { $0.status != .completed }
    let finishingRun = !conversation.todos.isEmpty && conversation.turns.contains { $0.status == .pending }
    return !hasOpenPlan && (hasIncomplete || finishingRun) ? conversation.todos : []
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

/// The owner's bubble surface, shared between the transcript row and the in-flight send overlay.
private struct OwnerBubbleContent: View {
  let message: TranscriptItem.Message

  private var imageCount: Int { message.images ?? 0 }
  private var imagePaths: [String] { message.imagePaths ?? [] }
  private var files: [String] { message.files ?? [] }
  private var hasBadgeAttachments: Bool { (imagePaths.isEmpty && imageCount > 0) || !files.isEmpty }

  var body: some View {
    VStack(alignment: .trailing, spacing: 6) {
      if !imagePaths.isEmpty {
        OwnerImageThumbnails(paths: imagePaths)
      }
      if hasBadgeAttachments {
        HStack(spacing: 6) {
          if imagePaths.isEmpty && imageCount > 0 {
            attachmentBadge(symbol: "photo", label: "\(imageCount) 张图片", helpText: nil)
          }
          ForEach(Array(files.enumerated()), id: \.offset) { _, path in
            let isFolder = path.hasSuffix("/")
            let cleaned = isFolder && path != "/" ? String(path.dropLast()) : path
            let leaf = URL(filePath: cleaned).lastPathComponent
            let display = leaf.isEmpty ? path : leaf
            attachmentBadge(
              symbol: isFolder ? "folder" : fileSymbol(for: display),
              label: display,
              helpText: path
            )
          }
        }
      }
      if !message.text.isEmpty {
        Text(message.text)
          .font(.system(size: Metrics.body))
          // PingFang SC 13pt natural line height is ~18pt; +5pt gives ~23pt airy spacing matching Prose.
          .lineSpacing(Metrics.bodyLeading)
          .tracking(Metrics.bodyTracking)
          .foregroundStyle(Palette.ink)
          .textSelection(.enabled)
          .accessibilityIdentifier("transcript.owner")
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 7.5)
    .background(Palette.wisteriaSoft, in: .rect(cornerRadius: Metrics.radius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line.opacity(0.55), lineWidth: 0.5))
  }

  private func attachmentBadge(symbol: String, label: String, helpText: String?) -> some View {
    HStack(spacing: 4) {
      Image(systemName: symbol)
        .font(.system(size: 10.5))
        .foregroundStyle(Palette.wisteriaInk)
      Text(label)
        .font(.system(size: Metrics.meta, weight: .medium))
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
        .truncationMode(.middle)
        .frame(maxWidth: 160)
    }
    .padding(.horizontal, 7)
    .padding(.vertical, 3.5)
    .background(Palette.surface.opacity(0.76), in: .rect(cornerRadius: 6))
    .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Palette.line, lineWidth: 0.5))
    .help(helpText ?? label)
  }
}

/// The owner's words and any attached images/files: set apart by a quiet tinted ground on the right.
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

  var body: some View {
    HStack(alignment: .center, spacing: 8) {
      Spacer(minLength: 72)
      if canRewind {
        Button(action: onRewind) {
          Image(systemName: "arrow.uturn.backward")
            .font(.system(size: 10.5, weight: .medium))
            .foregroundStyle(Palette.ink3)
            .frame(width: 24, height: 24)
            .background(Palette.surface.opacity(hovered ? 1 : 0), in: .rect(cornerRadius: 6))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        // Faint but visible at rest: a hover-only control was never found (WIVYN-118).
        .opacity(hovered ? 1 : 0.32)
        .help("回退到此轮之前…")
        .accessibilityLabel("回退到此轮之前")
        .accessibilityIdentifier("transcript.rewind.\(message.requestId ?? "")")
      }
      VStack(alignment: .trailing, spacing: 6) {
        OwnerBubbleContent(message: message)
          .opacity(hiddenForFlight ? 0 : 1)
          .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("conversation")) } action: { rect in
            if trackFlight {
              onBubbleFrame(rect)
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

        if !message.text.isEmpty {
          LinkPreviewStrip(text: message.text, alignment: .trailing, maxWidth: 420)
            .opacity(hiddenForFlight ? 0 : 1)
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
      Image(systemName: ChangesetOrigin.explore.symbol).font(.system(size: 10.5)).foregroundStyle(Palette.wisteriaInk)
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
