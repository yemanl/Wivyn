import AppKit
import SwiftUI
import WivynKit

/// Corner grouping state for consecutive bubbles from the same sender in Wivyn's personal main conversation.
struct BubbleGroupEdges: Equatable, Hashable {
  var isFirst: Bool
  var isLast: Bool

  static let solo = BubbleGroupEdges(isFirst: true, isLast: true)
}

enum PersonalBubbleSender {
  case owner
  case wivyn
}

/// Architectural continuous-corner bubble shape: 17pt outer corners, 6pt inner corners inside a same-sender cluster.
struct PersonalBubbleShape: InsettableShape {
  let sender: PersonalBubbleSender
  let edges: BubbleGroupEdges
  var insetAmount: CGFloat = 0

  private static let outerRadius: CGFloat = 17
  private static let groupedRadius: CGFloat = 6

  func inset(by amount: CGFloat) -> PersonalBubbleShape {
    var copy = self
    copy.insetAmount += amount
    return copy
  }

  func path(in rect: CGRect) -> Path {
    let insetRect = rect.insetBy(dx: insetAmount, dy: insetAmount)
    let outer = max(0, Self.outerRadius - insetAmount)
    let grouped = max(0, Self.groupedRadius - insetAmount)
    let shape: UnevenRoundedRectangle = switch sender {
    case .owner:
      UnevenRoundedRectangle(
        topLeadingRadius: outer,
        bottomLeadingRadius: outer,
        bottomTrailingRadius: edges.isLast ? outer : grouped,
        topTrailingRadius: edges.isFirst ? outer : grouped,
        style: .continuous
      )
    case .wivyn:
      UnevenRoundedRectangle(
        topLeadingRadius: edges.isFirst ? outer : grouped,
        bottomLeadingRadius: edges.isLast ? outer : grouped,
        bottomTrailingRadius: outer,
        topTrailingRadius: outer,
        style: .continuous
      )
    }
    return shape.path(in: insetRect)
  }
}

/// Computes bubble grouping edges and vertical rhythm for Wivyn's personal light conversation stream.
enum PersonalConversationLayout {
  static let columnWidth: CGFloat = 680
  static let horizontalPadding: CGFloat = 24
  static let ownerMaxBubbleWidth: CGFloat = 410
  static let wivynTextMaxWidth: CGFloat = 460
  static let wivynRichMaxWidth: CGFloat = 580

  /// Computes per-block grouped corner edges for consecutive `.owner` or `.wivyn` bubbles without a time divider between them.
  static func bubbleEdges(
    for blocks: [TranscriptBlock],
    dividerHeaders: [String: EditorialTime.SectionHeader]
  ) -> [String: BubbleGroupEdges] {
    var out: [String: BubbleGroupEdges] = [:]
    out.reserveCapacity(blocks.count)
    for index in blocks.indices {
      guard let sender = sender(of: blocks[index]) else { continue }
      let prevSame: Bool = {
        guard index > 0, dividerHeaders[blocks[index].id] == nil else { return false }
        return Self.sender(of: blocks[index - 1]) == sender
      }()
      let nextSame: Bool = {
        guard index + 1 < blocks.count, dividerHeaders[blocks[index + 1].id] == nil else { return false }
        return Self.sender(of: blocks[index + 1]) == sender
      }()
      out[blocks[index].id] = BubbleGroupEdges(isFirst: !prevSame, isLast: !nextSame)
    }
    return out
  }

  /// Vertical rhythm tuned for personal light bubbles: tight clusters inside one voice, calm air across turns.
  static func blockSpacing(before current: TranscriptBlock, after previous: TranscriptBlock?) -> CGFloat {
    guard let previous else { return 0 }
    switch (previous, current) {
    case (.owner, .owner), (.wivyn, .wivyn): return 6
    case (.trace, .wivyn): return 10
    case (.wivyn, .trace), (.trace, .trace): return 12
    case (_, .owner): return 22
    case (.owner, _): return 16
    case (.wivyn, .ask), (.wivyn, .plan): return 12
    default: return 14
    }
  }

  /// Heuristic for whether a Wivyn reply contains wide structured blocks (code fences, tables, media) that need extra width.
  static func containsRichBlock(_ text: String) -> Bool {
    text.contains("```")
      || text.contains("\n|")
      || text.contains("![")
  }

  private static func sender(of block: TranscriptBlock) -> PersonalBubbleSender? {
    switch block {
    case .owner: .owner
    case .wivyn: .wivyn
    default: nil
    }
  }
}

/// Restrained left-aligned bubble for Wivyn's real replies in the personal main conversation.
/// Wraps real TextKit 2 `Prose` so streaming, Markdown, inline code, code blocks, tables, diagrams,
/// video players, text selection, and drag-to-quote all work identically to the engineering track.
struct PersonalWivynBubble: View {
  let message: TranscriptItem.Message
  let edges: BubbleGroupEdges
  @Environment(\.colorScheme) private var colorScheme

  private var isDark: Bool { colorScheme == .dark }
  private var bubbleShape: PersonalBubbleShape {
    PersonalBubbleShape(sender: .wivyn, edges: edges)
  }

  private var maxBubbleWidth: CGFloat {
    PersonalConversationLayout.containsRichBlock(message.text)
      ? PersonalConversationLayout.wivynRichMaxWidth
      : PersonalConversationLayout.wivynTextMaxWidth
  }

  var body: some View {
    let proseLimit = max(120, maxBubbleWidth - (14 - Prose.bleed) * 2)
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .bottom, spacing: 0) {
        Prose(text: message.text, live: message.live, fitMaxWidth: proseLimit)
          .equatable()
          .padding(.horizontal, 14 - Prose.bleed)
          .padding(.top, 10)
          .padding(.bottom, 6)
          .background(
            bubbleShape.fill(isDark ? Palette.surface : Palette.hover)
          )
          .overlay(
            bubbleShape.strokeBorder(
              isDark ? Palette.line : Palette.line.opacity(0.62),
              lineWidth: 0.5
            )
          )

        Spacer(minLength: 44)
      }

      if !message.live {
        LinkPreviewStrip(text: message.text, alignment: .leading, maxWidth: 420).equatable()
      }
    }
    .accessibilityElement(children: .contain)
  }
}

extension ProseView {
  /// Measures the natural width and height of laid-out TextKit 2 prose up to `maxWidth`.
  /// Expands to `maxWidth` whenever embedded block attachments (code blocks, tables, diagrams, media) exist.
  func fittedSize(for maxWidth: CGFloat) -> CGSize {
    let clampedMax = max(120, maxWidth)
    let measuredHeight = height(for: clampedMax)
    guard let storage = textStorage else {
      return CGSize(width: clampedMax, height: measuredHeight)
    }
    var hasBlocks = false
    storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { value, _, stop in
      if value is BlockAttachment {
        hasBlocks = true
        stop.pointee = true
      }
    }
    if hasBlocks {
      return CGSize(width: clampedMax, height: measuredHeight)
    }
    let contentMax = max(60, clampedMax - Prose.bleed * 2)
    let measuredRect = storage.boundingRect(
      with: NSSize(width: contentMax, height: .greatestFiniteMagnitude),
      options: [.usesLineFragmentOrigin, .usesFontLeading]
    )
    let naturalWidth = ceil(measuredRect.width) + Prose.bleed * 2 + 4
    let fittedWidth = min(clampedMax, max(44, naturalWidth))
    let fittedHeight = height(for: fittedWidth)
    return CGSize(width: fittedWidth, height: fittedHeight)
  }
}

extension TranscriptBlock {
  var turnRequestId: String? {
    switch self {
    case .owner(let msg), .report(let msg), .wivyn(let msg): msg.requestId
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

enum ConversationViewHelpers {
  /// Turn-aware vertical rhythm for the engineering reading column.
  static func engineeringBlockSpacing(before current: TranscriptBlock, after previous: TranscriptBlock?) -> CGFloat {
    guard let previous else { return 0 }
    if case .owner = current { return 32 }
    switch (previous, current) {
    case (.owner, _): return 20
    case (.trace, .wivyn), (.wivyn, .trace), (.trace, .trace): return 14
    default: return 16
    }
  }

  static func firstBlock(of requestId: String, in blocks: [TranscriptBlock]) -> TranscriptBlock? {
    blocks.first { $0.turnRequestId == requestId }
  }

  /// Resolves the active todo checklist to dock above the composer without popping stale completed bars mid-flight.
  static func dockedTodos(
    conversation: Conversation,
    inFlight: Bool
  ) -> [Todo] {
    let hasOpenPlan = conversation.plan?.on == true && conversation.plan?.ready != nil
    guard !hasOpenPlan, !conversation.todos.isEmpty else { return [] }
    if conversation.todos.contains(where: { $0.status != .completed }) { return conversation.todos }
    guard !inFlight, let pendingTurn = conversation.turns.last(where: { $0.status == .pending }) else { return [] }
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

  static func composerPlaceholder(waitingAsk: WaitingAsk?) -> String {
    guard let waiting = waitingAsk else { return "和 Wivyn 说点什么…" }
    guard waiting.question.allowsText else { return "请从上面的选项里选一个回答…" }
    return waiting.question.options.isEmpty ? "直接输入你的回答…" : "回答 Wivyn，或者选一个…"
  }
}
