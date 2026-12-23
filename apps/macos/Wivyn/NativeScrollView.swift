import AppKit
import QuartzCore
import SwiftUI
import WivynKit

// MARK: - Anchor Registration for NativeScrollView

private struct NativeScrollAnchorKey: EnvironmentKey {
  static let defaultValue: (@MainActor (String, CGRect) -> Void)? = nil
}

extension EnvironmentValues {
  var registerNativeScrollAnchor: (@MainActor (String, CGRect) -> Void)? {
    get { self[NativeScrollAnchorKey.self] }
    set { self[NativeScrollAnchorKey.self] = newValue }
  }
}

private struct NativeScrollAnchorProbe: NSViewRepresentable {
  let id: String
  let register: @MainActor (String, CGRect) -> Void

  func makeNSView(context: Context) -> AnchorView {
    AnchorView(id: id, register: register)
  }

  func updateNSView(_ view: AnchorView, context: Context) {
    view.anchorId = id
    view.register = register
    view.reportFrame()
  }

  final class AnchorView: NSView {
    var anchorId: String
    var register: @MainActor (String, CGRect) -> Void

    init(id: String, register: @escaping @MainActor (String, CGRect) -> Void) {
      self.anchorId = id
      self.register = register
      super.init(frame: .zero)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

    override func layout() {
      super.layout()
      reportFrame()
    }

    override func viewDidMoveToSuperview() {
      super.viewDidMoveToSuperview()
      reportFrame()
    }

    func reportFrame() {
      var cursor: NSView? = superview
      while let v = cursor {
        if let doc = v as? FlippedHostingDocumentViewBase {
          let rect = convert(bounds, to: doc)
          register(anchorId, rect)
          return
        }
        cursor = v.superview
      }
    }
  }
}

extension View {
  /// Registers this view's frame inside the enclosing `NativeScrollView` so `NativeScrollProxy.scrollTo(id)` can jump to it.
  func nativeScrollAnchor(_ id: String) -> some View {
    modifier(NativeScrollAnchorModifier(id: id))
  }
}

private struct NativeScrollAnchorModifier: ViewModifier {
  let id: String
  @Environment(\.registerNativeScrollAnchor) private var register

  func body(content: Content) -> some View {
    content.background {
      if let register {
        NativeScrollAnchorProbe(id: id, register: register)
          .allowsHitTesting(false)
      }
    }
  }
}

// MARK: - NativeScrollView (Replaces non-table SwiftUI ScrollViews)

/// Drop-in replacement for SwiftUI `ScrollView` backed by `ZeroOverdrawScrollView` + `ZeroOverdrawClipView` (`TGClipView`).
struct NativeScrollView<Content: View>: View {
  let axes: Axis.Set
  let showsIndicators: Bool
  let shrinkToFit: Bool
  let maxHeight: CGFloat?
  let proxy: NativeScrollProxy?
  let edgeFadeColor: Color?
  let tag: String
  let content: Content

  @Environment(\.self) private var environment
  @Environment(\.colorScheme) private var colorScheme
  @State private var edgeModel = ScrollEdgeModel()

  init(
    _ axes: Axis.Set = .vertical,
    showsIndicators: Bool = true,
    shrinkToFit: Bool = false,
    maxHeight: CGFloat? = nil,
    proxy: NativeScrollProxy? = nil,
    edgeFadeColor: Color? = nil,
    tag: String = "native-scroll",
    @ViewBuilder content: () -> Content
  ) {
    self.axes = axes
    self.showsIndicators = showsIndicators
    self.shrinkToFit = shrinkToFit
    self.maxHeight = maxHeight
    self.proxy = proxy
    self.edgeFadeColor = edgeFadeColor
    self.tag = tag
    self.content = content()
  }

  var body: some View {
    _NativeScrollRepresentable(
      axes: axes,
      showsIndicators: showsIndicators,
      shrinkToFit: shrinkToFit,
      maxHeight: maxHeight,
      proxy: proxy,
      edgeModel: edgeFadeColor != nil ? edgeModel : nil,
      tag: tag,
      colorScheme: colorScheme,
      environment: environment,
      content: content
    )
    .overlay {
      if let edgeFadeColor {
        ScrollEdgeShadowOverlay(model: edgeModel, baseColor: edgeFadeColor, showTopHairline: false)
          .allowsHitTesting(false)
      }
    }
  }
}

/// Pins scroll content strictly to the top-leading corner of the hosting view while preserving SwiftUI's
/// unspecified scroll-axis proposal. Prevents `NSHostingView` from vertically centering animating content
/// (which shifts stationary views by `±ΔH/2` and tears layers apart when content height animates).
private struct TopLeadingPinnedLayout: Layout {
  let horizontal: Bool

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let child = subviews.first else { return .zero }
    if horizontal {
      let fit = child.sizeThatFits(ProposedViewSize(width: nil, height: proposal.height))
      let w = proposal.width.map { $0.isFinite && $0 < 1_000_000 ? max($0, fit.width) : fit.width } ?? fit.width
      let h = proposal.height.map { $0.isFinite && $0 < 1_000_000 ? max($0, fit.height) : fit.height } ?? fit.height
      return CGSize(width: w, height: h)
    } else {
      let fit = child.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
      let w = proposal.width.map { $0.isFinite && $0 < 1_000_000 ? $0 : fit.width } ?? fit.width
      let h = proposal.height.map { $0.isFinite && $0 < 1_000_000 ? max($0, fit.height) : fit.height } ?? fit.height
      return CGSize(width: w, height: h)
    }
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    guard let child = subviews.first else { return }
    let childProposal = horizontal
      ? ProposedViewSize(width: nil, height: bounds.height)
      : ProposedViewSize(width: bounds.width, height: nil)
    child.place(at: bounds.origin, anchor: .topLeading, proposal: childProposal)
  }
}

@MainActor
class FlippedHostingDocumentViewBase: NSView {
  override var isFlipped: Bool { true }
  override var mouseDownCanMoveWindow: Bool { false }
  override func updateTrackingAreas() {
    guard !ScrollActivity.isScrolling else { return }
    super.updateTrackingAreas()
  }
  override func resetCursorRects() {
    guard !ScrollActivity.isScrolling else { return }
    super.resetCursorRects()
  }
}

@MainActor
private final class FlippedHostingDocumentView<Hosted: View>: FlippedHostingDocumentViewBase {
  let controller: NSHostingController<Hosted>
  var host: NSView { controller.view }
  var isHorizontal: Bool
  private var syncing = false
  private var axHydrated = false

  init(rootView: Hosted, isHorizontal: Bool) {
    self.controller = NSHostingController(rootView: rootView)
    self.isHorizontal = isHorizontal
    super.init(frame: .zero)
    wantsLayer = true
    layerContentsRedrawPolicy = .never
    controller.sizingOptions = []
    controller.safeAreaRegions = []
    controller.view.wantsLayer = true
    controller.view.layerContentsRedrawPolicy = .onSetNeedsDisplay
    addSubview(controller.view)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if window == nil { axHydrated = false }
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    controller.view.needsDisplay = true
  }

  override func accessibilityChildren() -> [Any]? {
    let initial = super.accessibilityChildren()
    if !axHydrated, window != nil, (controller.view.accessibilityChildren()?.isEmpty ?? true),
       let anyRoot = controller.rootView as? AnyView
    {
      axHydrated = true
      if let refreshed = AnyView(anyRoot.id("ax-hydrated")) as? Hosted {
        controller.rootView = refreshed
      }
      controller.view.invalidateIntrinsicContentSize()
      controller.view.needsLayout = true
      controller.view.layoutSubtreeIfNeeded()
      return super.accessibilityChildren()
    }
    return initial
  }

  func measureSize(in proposal: CGSize) -> CGSize {
    controller.sizeThatFits(in: proposal)
  }

  func syncSize(viewportSize: CGSize, measuredContentSize: CGSize? = nil) {
    guard !syncing, !ScrollActivity.isScrolling, viewportSize.width > 0 || viewportSize.height > 0 else { return }
    syncing = true
    defer { syncing = false }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    if isHorizontal {
      let targetH = max(1, viewportSize.height)
      let fit = measuredContentSize
        ?? controller.sizeThatFits(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: targetH))
      let contentW = max(1, ceil(fit.width))
      let targetW = max(viewportSize.width, contentW)
      let finalH = max(targetH, ceil(fit.height))
      if abs(frame.width - targetW) > 0.5 || abs(frame.height - finalH) > 0.5 {
        frame = CGRect(x: 0, y: 0, width: targetW, height: finalH)
      }
      // Keep hosting view at least viewport-wide so in-viewport horizontal changes never resize the host layer.
      let desiredHost = CGRect(x: 0, y: 0, width: targetW, height: finalH)
      if abs(controller.view.frame.width - desiredHost.width) > 0.5
        || abs(controller.view.frame.height - desiredHost.height) > 0.5
        || controller.view.frame.origin != .zero
      {
        controller.view.frame = desiredHost
      }
    } else {
      let targetW = max(1, viewportSize.width)
      let fit = measuredContentSize
        ?? controller.sizeThatFits(in: CGSize(width: targetW, height: CGFloat.greatestFiniteMagnitude))
      let contentH = max(1, ceil(fit.height))
      let targetH = max(viewportSize.height, contentH)
      if abs(frame.width - targetW) > 0.5 || abs(frame.height - targetH) > 0.5 {
        frame = CGRect(x: 0, y: 0, width: targetW, height: targetH)
      }
      // Match the document view's height (`targetH = max(viewportH, contentH)`) while `TopLeadingPinnedLayout`
      // pins SwiftUI content to y = 0. Whenever content fits within the viewport, `controller.view.frame.height`
      // remains invariant across expand/collapse animations, eliminating AppKit/SwiftUI coordinate-flip tearing.
      let desiredHost = CGRect(x: 0, y: 0, width: targetW, height: targetH)
      if abs(controller.view.frame.width - desiredHost.width) > 0.5
        || abs(controller.view.frame.height - desiredHost.height) > 0.5
        || controller.view.frame.origin != .zero
      {
        controller.view.frame = desiredHost
      }
    }
  }
}

private struct _NativeScrollRepresentable<Content: View>: NSViewRepresentable {
  typealias Hosted = AnyView

  let axes: Axis.Set
  let showsIndicators: Bool
  let shrinkToFit: Bool
  let maxHeight: CGFloat?
  let proxy: NativeScrollProxy?
  let edgeModel: ScrollEdgeModel?
  let tag: String
  let colorScheme: ColorScheme
  let environment: EnvironmentValues
  let content: Content

  private var isHorizontal: Bool { axes == .horizontal }

  func makeCoordinator() -> Coordinator { Coordinator() }

  private func wrappedContent(coordinator: Coordinator) -> AnyView {
    let horizontal = isHorizontal
    let liveAppearance = coordinator.scrollView?.window?.effectiveAppearance
      ?? NSApp?.effectiveAppearance
    let liveScheme: ColorScheme = if let liveAppearance {
      liveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? .dark : .light
    } else {
      colorScheme
    }
    return AnyView(
      TopLeadingPinnedLayout(horizontal: horizontal) {
        content
          // Match SwiftUI ScrollView's unspecified scroll-axis proposal so flexible children
          // (GeometryReader + aspectRatio, expanding rows, wrapping subtitles) never steal
          // height budget from sibling rows or cause vertical-centering drift.
          .fixedSize(horizontal: horizontal, vertical: !horizontal)
          .onGeometryChange(for: CGSize.self) { $0.size } action: { oldSize, newSize in
            guard !ScrollActivity.isScrolling else { return }
            let changed = horizontal
              ? abs(newSize.width - oldSize.width) > 0.5
              : abs(newSize.height - oldSize.height) > 0.5
            guard changed else { return }
            coordinator.requestSync(measuredContentSize: newSize)
          }
      }
      .transformEnvironment(\.self) { env in
        env = environment
        env.colorScheme = liveScheme
      }
      .environment(\.registerNativeScrollAnchor) { id, rect in
        coordinator.anchors[id] = rect
      }
    )
  }

  func makeNSView(context: Context) -> ZeroOverdrawScrollView {
    let scroll = ZeroOverdrawScrollView(frame: .zero)
    scroll.telemetryTag = tag
    scroll.hasVerticalScroller = !isHorizontal && showsIndicators
    scroll.hasHorizontalScroller = isHorizontal && showsIndicators
    scroll.forwardVerticalWheelToOuter = isHorizontal

    let doc = FlippedHostingDocumentView(rootView: wrappedContent(coordinator: context.coordinator), isHorizontal: isHorizontal)
    scroll.documentView = doc

    context.coordinator.scrollView = scroll
    context.coordinator.documentView = doc
    context.coordinator.edgeModel = edgeModel
    context.coordinator.attachProxy(proxy, isHorizontal: isHorizontal)
    context.coordinator.observeViewportResize(scroll: scroll)
    scroll.onGeometryChange = { [weak coordinator = context.coordinator] geo in
      coordinator?.updateEdgeFade(geo)
    }
    scroll.onWindowAttached = { [weak coordinator = context.coordinator] in
      coordinator?.requestSync()
    }
    scroll.onLayout = { [weak coordinator = context.coordinator] in
      coordinator?.requestSync()
    }
    return scroll
  }

  func updateNSView(_ scroll: ZeroOverdrawScrollView, context: Context) {
    scroll.telemetryTag = tag
    scroll.hasVerticalScroller = !isHorizontal && showsIndicators
    scroll.hasHorizontalScroller = isHorizontal && showsIndicators
    scroll.forwardVerticalWheelToOuter = isHorizontal

    let c = context.coordinator
    c.shrinkToFit = shrinkToFit
    c.edgeModel = edgeModel
    c.attachProxy(proxy, isHorizontal: isHorizontal)
    if let doc = c.documentView {
      doc.isHorizontal = isHorizontal
      doc.controller.view.appearance = scroll.window?.appearance ?? NSApp?.appearance
      doc.controller.rootView = wrappedContent(coordinator: c)
      doc.controller.view.needsDisplay = true
      c.requestSync()
    }
  }

  static func dismantleNSView(_ scroll: ZeroOverdrawScrollView, coordinator: Coordinator) {
    coordinator.teardown()
    scroll.teardown()
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: ZeroOverdrawScrollView, context: Context) -> CGSize? {
    guard let doc = context.coordinator.documentView else { return nil }
    if isHorizontal {
      let fit = doc.measureSize(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: proposal.height ?? CGFloat.greatestFiniteMagnitude))
      let fitH = max(1, ceil(fit.height))
      let w = proposal.width ?? ceil(fit.width)
      let h = proposal.height.map { min($0, fitH) } ?? fitH
      return CGSize(width: w, height: h)
    }
    if shrinkToFit {
      let targetW = proposal.width ?? max(200, nsView.contentSize.width)
      let fit = doc.measureSize(in: CGSize(width: targetW, height: CGFloat.greatestFiniteMagnitude))
      let fitH = max(1, ceil(fit.height))
      let capped = maxHeight.map { min(fitH, $0) } ?? fitH
      let h = proposal.height.map { min($0, capped) } ?? capped
      return CGSize(width: targetW, height: h)
    }
    if let w = proposal.width, let h = proposal.height {
      return CGSize(width: w, height: h)
    }
    return nil
  }

  @MainActor
  final class Coordinator {
    weak var scrollView: ZeroOverdrawScrollView?
    weak var documentView: FlippedHostingDocumentView<Hosted>?
    var edgeModel: ScrollEdgeModel?
    var shrinkToFit = false
    var anchors: [String: CGRect] = [:]
    private var frameObserver: NSObjectProtocol?
    private var scrollActivityToken: UUID?
    private var needsSyncAfterScroll = false

    func updateEdgeFade(_ geo: ZeroOverdrawScrollView.ScrollGeometry) {
      edgeModel?.update(
        ScrollEdgeMetrics.evaluate(
          distanceFromTop: geo.distanceFromTop,
          distanceFromBottom: geo.distanceFromBottom
        )
      )
    }

    func teardown() {
      if let frameObserver {
        NotificationCenter.default.removeObserver(frameObserver)
        self.frameObserver = nil
      }
      if let token = scrollActivityToken {
        ScrollActivity.removeObserver(token)
        scrollActivityToken = nil
      }
    }

    func requestSync(measuredContentSize: CGSize? = nil) {
      guard let scroll = scrollView, let doc = documentView else { return }
      if ScrollActivity.isScrolling {
        needsSyncAfterScroll = true
        return
      }
      needsSyncAfterScroll = false
      let priorFrame = doc.frame
      doc.syncSize(viewportSize: scroll.contentSize, measuredContentSize: measuredContentSize)
      if doc.frame != priorFrame {
        // Clamp scroll offset when document shrinks while deep-scrolled so VSyncScrollEngine stays in sync.
        if !doc.isHorizontal {
          let maxScrollY = max(0, doc.frame.height - scroll.contentView.bounds.height)
          let currentY = scroll.contentView.bounds.origin.y
          if currentY > maxScrollY + 0.5 {
            let clamped = CGPoint(x: scroll.contentView.bounds.origin.x, y: maxScrollY)
            scroll.syncExternalScrollOriginY(maxScrollY)
            ScrollActivity.performProgrammaticScroll {
              scroll.contentView.scroll(to: clamped)
              scroll.reflectScrolledClipView(scroll.contentView)
            }
          } else {
            scroll.reflectScrolledClipView(scroll.contentView)
          }
        }
        scroll.emitGeometryIfChanged()
        if shrinkToFit {
          scroll.invalidateIntrinsicContentSize()
        }
        if let window = scroll.window {
          NSAccessibility.post(element: scroll, notification: .layoutChanged)
          NSAccessibility.post(element: window, notification: .layoutChanged)
        }
      }
    }

    func observeViewportResize(scroll: ZeroOverdrawScrollView) {
      frameObserver = NotificationCenter.default.addObserver(
        forName: NSView.frameDidChangeNotification,
        object: scroll.contentView,
        queue: nil
      ) { [weak self] _ in
        MainActor.assumeIsolated {
          self?.requestSync()
        }
      }
      scrollActivityToken = ScrollActivity.addObserver { [weak self] active in
        guard let self, !active, self.needsSyncAfterScroll else { return }
        self.requestSync()
      }
    }

    func attachProxy(_ proxy: NativeScrollProxy?, isHorizontal: Bool) {
      guard let proxy else { return }
      proxy.onScrollToTop = { [weak self] animated in
        self?.scrollToPoint(.zero, animated: animated)
      }
      proxy.onScrollToBottom = { [weak self] animated in
        guard let scroll = self?.scrollView, let doc = self?.documentView else { return }
        let maxY = max(0, doc.bounds.height - scroll.contentView.bounds.height)
        self?.scrollToPoint(CGPoint(x: scroll.contentView.bounds.origin.x, y: maxY), animated: animated)
      }
      proxy.onScrollToId = { [weak self] id, anchor, animated in
        guard let self, let scroll = self.scrollView, let doc = self.documentView,
              let rect = self.anchors[id] else { return }
        let clip = scroll.contentView.bounds
        if isHorizontal {
          let targetX = rect.minX - (clip.width - rect.width) * anchor.x
          let maxX = max(0, doc.bounds.width - clip.width)
          self.scrollToPoint(CGPoint(x: min(max(0, targetX), maxX), y: clip.origin.y), animated: animated)
        } else {
          let targetY = rect.minY - (clip.height - rect.height) * anchor.y
          let maxY = max(0, doc.bounds.height - clip.height)
          self.scrollToPoint(CGPoint(x: clip.origin.x, y: min(max(0, targetY), maxY)), animated: animated)
        }
      }
    }

    private func scrollToPoint(_ point: CGPoint, animated: Bool) {
      guard let scroll = scrollView else { return }
      scroll.syncExternalScrollOriginY(point.y)
      if animated {
        NSAnimationContext.runAnimationGroup { ctx in
          ctx.duration = 0.24
          ctx.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
          scroll.contentView.animator().setBoundsOrigin(point)
        }
      } else {
        ScrollActivity.performProgrammaticScroll {
          scroll.contentView.scroll(to: point)
          scroll.reflectScrolledClipView(scroll.contentView)
        }
      }
    }
  }
}
