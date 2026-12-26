import AppKit
import SwiftUI
import WivynKit

/// Computes stable virtualized row descriptors & content fingerprints for `ConversationView`'s `NativeTableScrollView`.
@MainActor
enum ConversationTranscriptRows {
  static let olderHistoryId = "older-history-header"

  /// Per-block content hash cache exploiting Swift's O(1) COW buffer equality on unchanged messages & tool outputs.
  private static var contentHashCache: [String: (block: TranscriptBlock, hash: Int)] = [:]
  /// Parallel previous-frame cache for O(1) index-direct hit during streaming (avoids 200x String dict hashes per tick).
  private static var prevBlocks: [TranscriptBlock] = []
  private static var prevContentHashes: [Int] = []
  private static var prevDescriptors: [NativeTableRowDescriptor] = []
  private static var prevEnvKey: EnvKey?

  private struct EnvKey: Equatable {
    let hasOlderHeader: Bool
    let isLoadingOlder: Bool
    let isDark: Bool
    let personalTrack: Bool
    let editorialEnabled: Bool
    let reduceMotion: Bool
    let busy: Bool
    let readOnly: Bool
    let glowing: Bool
    let focused: String?
    let firstFocusedBlockId: String?
    let bookmarkedFocusBlockId: String?
    let justSentRequestId: String?
    let flyingRequestId: String?
    let dividerHeaders: [String: EditorialTime.SectionHeader]
    let bubbleEdges: [String: BubbleGroupEdges]
    let lastBlockForTurn: [String: String]
    let turnChanges: [String: TurnChangesSummary]
    let bookmarkedBlockIds: Set<String>
  }

  private static func computeContentHash(for block: TranscriptBlock) -> Int {
    var h = Hasher()
    switch block {
    case .owner(let m):
      h.combine(0)
      h.combine(m)
    case .report(let m):
      h.combine(7)
      h.combine(m)
    case .wivyn(let m):
      h.combine(1)
      h.combine(m)
    case .trace(_, let steps, let turnThinking):
      h.combine(2)
      h.combine(steps)
      h.combine(turnThinking)
    case .ask(let tool):
      h.combine(3)
      h.combine(tool)
    case .plan(let tool):
      h.combine(4)
      h.combine(tool)
    case .failed(let seq, let reqId):
      h.combine(5)
      h.combine(seq)
      h.combine(reqId)
    case .stopped(let seq):
      h.combine(6)
      h.combine(seq)
    }
    return h.finalize()
  }

  private static func cachedContentHash(for block: TranscriptBlock, at index: Int) -> Int {
    if index < prevBlocks.count && prevBlocks[index] == block {
      return prevContentHashes[index]
    }
    if let hit = contentHashCache[block.id], hit.block == block {
      return hit.hash
    }
    let digest = computeContentHash(for: block)
    if contentHashCache.count >= 2048 {
      contentHashCache.removeAll(keepingCapacity: true)
    }
    contentHashCache[block.id] = (block, digest)
    return digest
  }

  static func buildDescriptors(
    blocks: [TranscriptBlock],
    hasOlderHeader: Bool,
    isLoadingOlder: Bool,
    personalTrack: Bool,
    bubbleEdges: [String: BubbleGroupEdges],
    dividerHeaders: [String: EditorialTime.SectionHeader],
    lastBlockForTurn: [String: String],
    turnChanges: [String: TurnChangesSummary],
    focused: String?,
    glowing: Bool,
    firstFocusedBlockId: String?,
    bookmarkedFocusBlockId: String?,
    bookmarkedBlockIds: Set<String>,
    justSentRequestId: String?,
    flyingRequestId: String?,
    busy: Bool,
    readOnly: Bool,
    reduceMotion: Bool,
    editorialEnabled: Bool,
    colorScheme: ColorScheme,
    planActionable: (String) -> Bool,
    spacingFor: (Int) -> CGFloat
  ) -> [NativeTableRowDescriptor] {
    let headerOffset = hasOlderHeader ? 1 : 0
    let envKey = EnvKey(
      hasOlderHeader: hasOlderHeader,
      isLoadingOlder: isLoadingOlder,
      isDark: colorScheme == .dark,
      personalTrack: personalTrack,
      editorialEnabled: editorialEnabled,
      reduceMotion: reduceMotion,
      busy: busy,
      readOnly: readOnly,
      glowing: glowing,
      focused: focused,
      firstFocusedBlockId: firstFocusedBlockId,
      bookmarkedFocusBlockId: bookmarkedFocusBlockId,
      justSentRequestId: justSentRequestId,
      flyingRequestId: flyingRequestId,
      dividerHeaders: dividerHeaders,
      bubbleEdges: bubbleEdges,
      lastBlockForTurn: lastBlockForTurn,
      turnChanges: turnChanges,
      bookmarkedBlockIds: bookmarkedBlockIds
    )
    let envUnchanged = (prevEnvKey == envKey)
    let canReusePrefix = envUnchanged && prevDescriptors.count >= headerOffset

    var out: [NativeTableRowDescriptor] = []
    out.reserveCapacity(blocks.count + headerOffset)
    var nextHashes: [Int] = []
    nextHashes.reserveCapacity(blocks.count)

    if hasOlderHeader {
      if canReusePrefix {
        out.append(prevDescriptors[0])
      } else {
        var h = Hasher()
        h.combine(isLoadingOlder)
        h.combine(colorScheme == .dark)
        out.append(NativeTableRowDescriptor(id: olderHistoryId, reuseId: "older-history", fingerprint: h.finalize()))
      }
    }

    let prevCount = prevBlocks.count
    let prevDescCount = prevDescriptors.count
    var prefixValid = canReusePrefix

    for index in 0..<blocks.count {
      let block = blocks[index]
      let sameAtSlot = index < prevCount && prevBlocks[index] == block
      // Fast path: when environment and all preceding blocks match, reuse previous descriptor directly unless it is a
      // `.plan` (whose external `planActionable` closure could differ) or the trailing block whose spacing might shift.
      if prefixValid && sameAtSlot && (index + headerOffset) < prevDescCount {
        if case .plan = block {
          prefixValid = false
        } else {
          nextHashes.append(prevContentHashes[index])
          out.append(prevDescriptors[index + headerOffset])
          continue
        }
      } else if !sameAtSlot {
        prefixValid = false
      }

      let contentHash = sameAtSlot ? prevContentHashes[index] : cachedContentHash(for: block, at: index)
      nextHashes.append(contentHash)

      var h = Hasher()
      h.combine(colorScheme == .dark)
      h.combine(personalTrack)
      h.combine(bubbleEdges[block.id])
      h.combine(editorialEnabled)
      h.combine(reduceMotion)
      h.combine(spacingFor(index))
      h.combine(dividerHeaders[block.id]?.title ?? "")
      h.combine(dividerHeaders[block.id]?.subtitle ?? "")
      h.combine(bookmarkedFocusBlockId == block.id)
      h.combine(bookmarkedBlockIds.contains(block.id))
      h.combine(firstFocusedBlockId == block.id)
      if let reqId = block.turnRequestId {
        h.combine(glowing && focused == reqId)
        if lastBlockForTurn[reqId] == block.id, let summary = turnChanges[reqId], !summary.files.isEmpty {
          h.combine(summary)
          h.combine(!busy && !readOnly)
        }
      }
      h.combine(contentHash)

      let reuseId: String
      switch block {
      case .owner(let m):
        reuseId = "owner"
        h.combine(!busy && !readOnly)
        h.combine(m.requestId != nil && m.requestId == justSentRequestId)
        h.combine(m.requestId != nil && m.requestId == flyingRequestId)
      case .report:
        reuseId = "report"
      case .wivyn:
        reuseId = "wivyn"
      case .trace:
        reuseId = "trace"
      case .ask:
        reuseId = "ask"
      case .plan(let tool):
        reuseId = "plan"
        h.combine(planActionable(tool.callId))
        h.combine(busy || readOnly)
      case .failed:
        reuseId = "failed"
        h.combine(!busy && !readOnly)
      case .stopped:
        reuseId = "stopped"
        h.combine(readOnly)
      }

      out.append(NativeTableRowDescriptor(id: block.id, reuseId: reuseId, fingerprint: h.finalize()))
    }

    prevBlocks = blocks
    prevContentHashes = nextHashes
    prevDescriptors = out
    prevEnvKey = envKey
    return out
  }
}

/// Lightweight AppKit screen-space rect probe for `SendFlight` landing inside `NSTableView` cells.
struct ScreenRectProbe: NSViewRepresentable {
  let onScreenRect: (CGRect) -> Void

  func makeNSView(context: Context) -> ProbeView {
    ProbeView(onScreenRect: onScreenRect)
  }

  func updateNSView(_ view: ProbeView, context: Context) {
    view.onScreenRect = onScreenRect
    view.report()
  }

  final class ProbeView: NSView {
    var onScreenRect: (CGRect) -> Void
    private var lastRect: CGRect = .zero

    init(onScreenRect: @escaping (CGRect) -> Void) {
      self.onScreenRect = onScreenRect
      super.init(frame: .zero)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

    override func layout() {
      super.layout()
      report()
    }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      report()
    }

    func report() {
      guard let window, bounds.width > 0, bounds.height > 0 else { return }
      let winRect = convert(bounds, to: nil)
      let screenRect = window.convertToScreen(winRect)
      if abs(screenRect.minX - lastRect.minX) > 0.5
        || abs(screenRect.minY - lastRect.minY) > 0.5
        || abs(screenRect.width - lastRect.width) > 0.5
        || abs(screenRect.height - lastRect.height) > 0.5
      {
        lastRect = screenRect
        onScreenRect(screenRect)
      }
    }
  }
}
