import AppKit
import QuartzCore
import SwiftUI

/// A mounted horizontal scroller that can accept sideways wheel gestures from the page.
@MainActor protocol HorizontalScrollable: AnyObject {
  var scrollView: NSScrollView { get }
  var canScrollHorizontally: Bool { get }
}

/// Live registry of horizontal block scrollers, so the transcript's outer scroll view can yield a horizontal
/// gesture to the code block, table, diff or formula under the pointer instead of consuming it.
@MainActor enum HorizontalScrollRegistry {
  private final class WeakBox {
    weak var value: (any HorizontalScrollable)?
    init(_ value: any HorizontalScrollable) { self.value = value }
  }

  private static var boxes: [WeakBox] = []

  static func register(_ view: any HorizontalScrollable) {
    boxes.removeAll { $0.value == nil || $0.value?.scrollView.window == nil }
    boxes.append(WeakBox(view))
  }

  static func scrollable(at windowPoint: NSPoint, in window: NSWindow?) -> (any HorizontalScrollable)? {
    guard let window else { return nil }
    var best: (any HorizontalScrollable)?
    var bestArea = CGFloat.greatestFiniteMagnitude
    var alive: [WeakBox] = []
    for box in boxes {
      guard let view = box.value else { continue }
      alive.append(box)
      guard view.scrollView.window === window, view.canScrollHorizontally else { continue }
      let frame = view.scrollView.convert(view.scrollView.bounds, to: nil)
      let area = frame.width * frame.height
      if frame.contains(windowPoint) && area < bestArea {
        best = view
        bestArea = area
      }
    }
    boxes = alive
    return best
  }
}

/// Renders `content` inline when it fits the column, and only mounts an `NSScrollView` when a wide line or table
/// actually overflows horizontally — eliminating nested scroll views for ordinary blocks while keeping vertical
/// trackpad gestures 1:1 on wide ones too.
struct SidewaysScroll<Content: View>: View {
  var fillsWidth = false
  @ViewBuilder var content: Content

  var body: some View {
    ViewThatFits(in: .horizontal) {
      content
      HorizontalScroll(fillsWidth: fillsWidth) { content }
    }
  }
}

/// Sideways scroll for wide code, tables and diffs that never steals vertical trackpad gestures from the page.
struct HorizontalScroll<Content: View>: NSViewRepresentable {
  var fillsWidth = false
  @ViewBuilder var content: Content

  func makeNSView(context: Context) -> HorizontalClipScrollView<Content> {
    HorizontalClipScrollView(rootView: content, fillsWidth: fillsWidth)
  }

  func updateNSView(_ view: HorizontalClipScrollView<Content>, context: Context) {
    view.update(rootView: content, fillsWidth: fillsWidth)
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: HorizontalClipScrollView<Content>, context: Context) -> CGSize? {
    let natural = nsView.naturalSize()
    let width: CGFloat = switch proposal.width {
    case .some(let w) where w.isFinite: max(0, w)
    case .some: .infinity
    case .none: natural.width
    }
    return CGSize(width: width, height: natural.height)
  }
}

@MainActor
final class HorizontalClipScrollView<Content: View>: NSScrollView, HorizontalScrollable {
  private let controller: NSHostingController<Content>
  private var fillsWidth: Bool
  private var cachedNaturalSize: CGSize?
  /// `nil` until the current gesture's deltas reveal its dominant axis; then `true` sideways, `false` vertical.
  private var trackingHorizontal: Bool?

  var scrollView: NSScrollView { self }
  var canScrollHorizontally: Bool { overflowsHorizontally }

  init(rootView: Content, fillsWidth: Bool) {
    self.controller = NSHostingController(rootView: rootView)
    self.fillsWidth = fillsWidth
    controller.sizingOptions = []
    controller.safeAreaRegions = []
    super.init(frame: .zero)
    contentView = ZeroOverdrawClipView(frame: .zero)
    wantsLayer = true
    layerContentsRedrawPolicy = .never
    drawsBackground = false
    borderType = .noBorder
    hasVerticalScroller = false
    hasHorizontalScroller = true
    autohidesScrollers = true
    scrollerStyle = .overlay
    usesPredominantAxisScrolling = false
    horizontalScrollElasticity = .allowed
    verticalScrollElasticity = .none
    documentView = controller.view
    HorizontalScrollRegistry.register(self)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func update(rootView: Content, fillsWidth: Bool) {
    let previous = cachedNaturalSize
    self.fillsWidth = fillsWidth
    controller.rootView = rootView
    cachedNaturalSize = nil
    let updated = naturalSize()
    if previous != updated {
      invalidateIntrinsicContentSize()
    }
    needsLayout = true
  }

  func naturalSize() -> CGSize {
    if let cachedNaturalSize { return cachedNaturalSize }
    let raw = controller.sizeThatFits(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude))
    let measured = CGSize(width: ceil(max(0, raw.width)), height: ceil(max(0, raw.height)))
    cachedNaturalSize = measured
    return measured
  }

  override func layout() {
    super.layout()
    let natural = naturalSize()
    let docWidth = fillsWidth ? max(contentView.bounds.width, natural.width) : natural.width
    let target = CGRect(x: 0, y: 0, width: docWidth, height: max(contentView.bounds.height, natural.height))
    if controller.view.frame != target {
      controller.view.frame = target
    }
  }

  private var overflowsHorizontally: Bool {
    guard let doc = documentView else { return false }
    return doc.frame.width > contentView.bounds.width + 0.5
  }

  private func forwardVertical(_ event: NSEvent) {
    var ancestor = superview
    while let view = ancestor {
      if let outer = view as? NSScrollView {
        outer.scrollWheel(with: event)
        return
      }
      ancestor = view.superview
    }
    nextResponder?.scrollWheel(with: event)
  }

  override func scrollWheel(with event: NSEvent) {
    guard overflowsHorizontally else {
      trackingHorizontal = nil
      forwardVertical(event)
      return
    }
    let phase = event.phase
    let momentum = event.momentumPhase
    if phase == .mayBegin { return }
    if phase == .began { trackingHorizontal = nil }

    let dx = abs(event.scrollingDeltaX)
    let dy = abs(event.scrollingDeltaY)
    if phase.isEmpty && momentum.isEmpty {
      if dx > dy * 1.15 && dx > 0.001 {
        super.scrollWheel(with: event)
      } else {
        forwardVertical(event)
      }
      return
    }
    if trackingHorizontal == nil {
      if phase == .began || phase == .changed {
        if dx > 0.001 || dy > 0.001 { trackingHorizontal = dx > dy }
      } else if momentum == .began || momentum == .changed {
        trackingHorizontal = true
      }
    }
    let horizontal = trackingHorizontal ?? false
    if horizontal {
      super.scrollWheel(with: event)
      if momentum == .ended || momentum == .cancelled || phase == .cancelled { trackingHorizontal = nil }
    } else if trackingHorizontal != nil {
      forwardVertical(event)
      if phase == .ended || phase == .cancelled || momentum == .ended || momentum == .cancelled { trackingHorizontal = nil }
    }
  }
}
