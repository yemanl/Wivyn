import AppKit
import QuartzCore
import SwiftUI
import WivynKit

/// Telegram `PanelAnimation`-inspired anchored panel container driven by Core Animation.
///
/// Expands from `anchor` with staggered width/height curves and synchronized shadow & opacity reveal.
/// Keyframe curves from `AnchoredPanelMetrics` are committed directly to a child `CALayer` (`CAAnimationGroup`)
/// so the macOS Render Server composites every frame off the main thread — staying locked at 120fps
/// even when the app or background build tasks saturate CPU, with zero SwiftUI per-frame body rebuilds
/// and without `.drawingGroup()` (which blanks AppKit-backed `NSScrollView` lists).
struct AnchoredPanel<Content: View>: View {
  let isPresented: Bool
  private let spec: AnchoredPanelSpec
  @ViewBuilder let content: () -> Content

  @Environment(\.self) private var environment
  @State private var mounted: Bool
  @State private var contentSize: CGSize = .zero

  init(
    isPresented: Bool,
    anchor: UnitPoint = .bottomLeading,
    cornerRadius: CGFloat = Metrics.radius,
    shadowOpacity: Double = 0.14,
    shadowRadius: CGFloat = 22,
    shadowY: CGFloat = 10,
    openDuration: Double = 0.24,
    closeDuration: Double = 0.14,
    openEasing: Easing = .easeOutQuint,
    closeEasing: Easing = .easeOutCubic,
    @ViewBuilder content: @escaping () -> Content
  ) {
    self.isPresented = isPresented
    self.spec = AnchoredPanelSpec(
      anchor: anchor,
      cornerRadius: cornerRadius,
      shadowOpacity: shadowOpacity,
      shadowRadius: shadowRadius,
      shadowY: shadowY,
      openDuration: openDuration,
      closeDuration: closeDuration,
      openEasing: openEasing,
      closeEasing: closeEasing
    )
    self.content = content
    self._mounted = State(initialValue: isPresented)
  }

  var body: some View {
    Group {
      if mounted {
        AnchoredPanelHost(
          isPresented: isPresented,
          spec: spec,
          contentSize: contentSize,
          onDismissed: {
            if !isPresented { mounted = false }
          },
          rootView: PanelChrome(cornerRadius: spec.cornerRadius, onContentSize: { next in
            guard next.width > 0.5, next.height > 0.5 else { return }
            if abs(next.width - contentSize.width) > 0.5 || abs(next.height - contentSize.height) > 0.5 {
              contentSize = next
            }
          }, content: content)
            .environment(\.self, environment)
        )
        .allowsHitTesting(isPresented)
      }
    }
    .onChange(of: isPresented) { _, nowOpen in
      if nowOpen { mounted = true }
    }
  }
}

private struct AnchoredPanelSpec: Equatable {
  let anchor: UnitPoint
  let cornerRadius: CGFloat
  let shadowOpacity: Double
  let shadowRadius: CGFloat
  let shadowY: CGFloat
  let openDuration: Double
  let closeDuration: Double
  let openEasing: Easing
  let closeEasing: Easing

  var growingUpward: Bool { anchor.y >= 0.5 }
}

private struct PanelChrome<Content: View>: View {
  let cornerRadius: CGFloat
  let onContentSize: (CGSize) -> Void
  @ViewBuilder let content: () -> Content

  var body: some View {
    content()
      .background(Palette.surface, in: .rect(cornerRadius: cornerRadius))
      .overlay(RoundedRectangle(cornerRadius: cornerRadius).strokeBorder(Palette.line2, lineWidth: 0.5))
      .clipShape(.rect(cornerRadius: cornerRadius))
      .onGeometryChange(for: CGSize.self) { $0.size } action: { onContentSize($0) }
  }
}

private struct AnchoredPanelHost<RootView: View>: NSViewRepresentable {
  let isPresented: Bool
  let spec: AnchoredPanelSpec
  let contentSize: CGSize
  let onDismissed: @MainActor () -> Void
  let rootView: RootView

  func makeNSView(context: Context) -> AnchoredPanelContainerView<RootView> {
    AnchoredPanelContainerView(
      rootView: rootView,
      initialPresented: isPresented,
      spec: spec,
      onDismissed: onDismissed
    )
  }

  func updateNSView(_ view: AnchoredPanelContainerView<RootView>, context: Context) {
    view.update(rootView: rootView, isPresented: isPresented, spec: spec, contentSize: contentSize, onDismissed: onDismissed)
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: AnchoredPanelContainerView<RootView>, context: Context) -> CGSize? {
    let width: CGFloat? = switch proposal.width {
    case .some(let w) where w.isFinite: max(0, w)
    default: nil
    }
    let height: CGFloat? = switch proposal.height {
    case .some(let h) where h.isFinite: max(0, h)
    default: nil
    }
    return nsView.measureSize(proposedWidth: width, proposedHeight: height)
  }

  static func dismantleNSView(_ view: AnchoredPanelContainerView<RootView>, coordinator: ()) {
    view.tearDown()
  }
}

private final class FlippedSurfaceView: NSView {
  override var isFlipped: Bool { true }
}

/// AppKit container that hosts the SwiftUI panel content and drives its open/close transition
/// directly on Core Animation's Render Server via `CAKeyframeAnimation`.
///
/// The transform and shadow live on a dedicated child `animatedView` inside this flipped container
/// so `animatedView.layer`'s parent coordinate system is deterministically top-left / Y-down
/// (matching SwiftUI `UnitPoint`), regardless of how the enclosing SwiftUI host flips its own layers.
@MainActor
private final class AnchoredPanelContainerView<RootView: View>: NSView {
  private static var animationKey: String { "wivyn.anchoredPanel.transition" }
  private static var sampleCount: Int { 28 }

  private let animatedView = FlippedSurfaceView(frame: .zero)
  private let controller: NSHostingController<RootView>
  private var spec: AnchoredPanelSpec
  private var onDismissed: @MainActor () -> Void

  private var targetPresented: Bool
  private var pendingInitialOpen = false
  private var hasLaidOut = false
  private var lastShadowSize: CGSize = .zero
  private var lastReportedContentSize: CGSize = .zero

  private var animFrom: Double = 0
  private var animTo: Double = 0
  private var animStartTime: CFTimeInterval = 0
  private var animDuration: Double = 0
  private var animEasing: Easing = .easeOutQuint
  private var isAnimating = false
  private var generation: UInt64 = 0

  override var isFlipped: Bool { true }

  private var animLayer: CALayer? { animatedView.layer }

  init(
    rootView: RootView,
    initialPresented: Bool,
    spec: AnchoredPanelSpec,
    onDismissed: @escaping @MainActor () -> Void
  ) {
    self.controller = NSHostingController(rootView: rootView)
    self.controller.sizingOptions = []
    self.spec = spec
    self.onDismissed = onDismissed
    self.targetPresented = initialPresented

    super.init(frame: .zero)

    wantsLayer = true
    layer?.masksToBounds = false
    layer?.backgroundColor = nil

    animatedView.wantsLayer = true
    animatedView.layer?.masksToBounds = false
    animatedView.layer?.backgroundColor = nil
    addSubview(animatedView)

    let hosted = controller.view
    hosted.wantsLayer = true
    hosted.layer?.backgroundColor = nil
    animatedView.addSubview(hosted)

    configureShadowAppearance()

    if initialPresented {
      if Motion.reduce || spec.openDuration <= 0 {
        applyStatic(progress: 1)
      } else {
        pendingInitialOpen = true
        applyStatic(progress: 0)
      }
    } else {
      applyStatic(progress: 0)
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func hitTest(_ point: NSPoint) -> NSView? {
    targetPresented ? super.hitTest(point) : nil
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    configureShadowAppearance()
  }

  func measureSize(proposedWidth: CGFloat?, proposedHeight: CGFloat?) -> CGSize {
    let target = CGSize(
      width: proposedWidth ?? CGFloat.greatestFiniteMagnitude,
      height: proposedHeight ?? CGFloat.greatestFiniteMagnitude
    )
    let raw = controller.sizeThatFits(in: target)
    return CGSize(width: ceil(max(0, raw.width)), height: ceil(max(0, raw.height)))
  }

  func update(
    rootView: RootView,
    isPresented: Bool,
    spec: AnchoredPanelSpec,
    contentSize: CGSize,
    onDismissed: @escaping @MainActor () -> Void
  ) {
    controller.rootView = rootView
    let shadowChanged = self.spec.cornerRadius != spec.cornerRadius
      || self.spec.shadowRadius != spec.shadowRadius
      || self.spec.shadowY != spec.shadowY
      || self.spec.shadowOpacity != spec.shadowOpacity
    self.spec = spec
    self.onDismissed = onDismissed

    if contentSize != lastReportedContentSize {
      lastReportedContentSize = contentSize
      invalidateIntrinsicContentSize()
    }

    if shadowChanged {
      lastShadowSize = .zero
      updateShadowGeometry()
    }

    if isPresented != targetPresented {
      targetPresented = isPresented
      pendingInitialOpen = false
      if hasLaidOut, bounds.width > 0.5, bounds.height > 0.5 {
        animate(toOpen: isPresented)
      } else if isPresented {
        if Motion.reduce || spec.openDuration <= 0 {
          applyStatic(progress: 1)
        } else {
          pendingInitialOpen = true
          applyStatic(progress: 0)
        }
      } else {
        applyStatic(progress: 0)
        onDismissed()
      }
    }
  }

  override func layout() {
    super.layout()
    // Keep animatedView's AppKit frame in sync so hit-testing, cursor tracking, and accessibility
    // reach hosted panel controls, while preserving any active Core Animation transform on its layer.
    let size = bounds.size
    let targetFrame = CGRect(origin: .zero, size: size)
    if animatedView.frame != targetFrame {
      let savedTransform = animLayer?.transform
      animatedView.frame = targetFrame
      if let animLayer {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        animLayer.bounds = targetFrame
        let ap = animLayer.anchorPoint
        animLayer.position = CGPoint(x: size.width * ap.x, y: size.height * ap.y)
        if let savedTransform {
          animLayer.transform = savedTransform
        }
        CATransaction.commit()
      }
    }
    if controller.view.frame != targetFrame {
      controller.view.frame = targetFrame
    }
    updateShadowGeometry()

    guard size.width > 0.5, size.height > 0.5 else { return }
    hasLaidOut = true

    if pendingInitialOpen {
      pendingInitialOpen = false
      if targetPresented { animate(toOpen: true) }
    } else if !isAnimating {
      applyStatic(progress: targetPresented ? 1 : 0)
    }
  }

  func tearDown() {
    generation &+= 1
    isAnimating = false
    animLayer?.removeAnimation(forKey: Self.animationKey)
  }

  /// Whether `animLayer`'s transform & shadowOffset live in a Y-down (flipped) parent coordinate system.
  private var parentIsYDown: Bool {
    animLayer?.superlayer?.isGeometryFlipped ?? true
  }

  private func configureShadowAppearance() {
    guard let animLayer else { return }
    effectiveAppearance.performAsCurrentDrawingAppearance {
      animLayer.shadowColor = NSColor(Palette.shadow).cgColor
    }
    animLayer.shadowRadius = spec.shadowRadius
    animLayer.shadowOffset = CGSize(width: 0, height: parentIsYDown ? spec.shadowY : -spec.shadowY)
  }

  private func updateShadowGeometry() {
    guard let animLayer else { return }
    animLayer.shadowRadius = spec.shadowRadius
    animLayer.shadowOffset = CGSize(width: 0, height: parentIsYDown ? spec.shadowY : -spec.shadowY)

    guard bounds.width > 0.5, bounds.height > 0.5, lastShadowSize != bounds.size else { return }
    lastShadowSize = bounds.size
    animLayer.shadowPath = CGPath(
      roundedRect: CGRect(origin: .zero, size: bounds.size),
      cornerWidth: spec.cornerRadius,
      cornerHeight: spec.cornerRadius,
      transform: nil
    )
  }

  private func currentProgress(at now: CFTimeInterval) -> Double {
    guard isAnimating, animDuration > 0 else { return animTo }
    let rawT = min(max((now - animStartTime) / animDuration, 0), 1)
    return animFrom + (animTo - animFrom) * animEasing.evaluate(rawT)
  }

  private func applyStatic(progress: Double) {
    guard let animLayer else { return }
    let m = AnchoredPanelMetrics.evaluate(progress: progress, growingUpward: spec.growingUpward)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    animLayer.removeAnimation(forKey: Self.animationKey)
    animLayer.transform = Self.makeTransform(
      scaleX: m.scaleX, scaleY: m.scaleY, offsetY: m.contentOffsetY,
      anchor: spec.anchor, layerAnchorPoint: animLayer.anchorPoint,
      size: bounds.size, parentIsYDown: parentIsYDown
    )
    animLayer.opacity = Float(m.opacity)
    animLayer.shadowOpacity = Float(spec.shadowOpacity * m.shadowOpacity)
    CATransaction.commit()
    animFrom = progress
    animTo = progress
    isAnimating = false
  }

  private func animate(toOpen: Bool) {
    guard let animLayer else { return }

    let now = CACurrentMediaTime()
    let from = currentProgress(at: now)
    let target: Double = toOpen ? 1 : 0
    let baseDuration = toOpen ? spec.openDuration : spec.closeDuration
    let easing = toOpen ? spec.openEasing : spec.closeEasing
    let distance = abs(target - from)

    generation &+= 1
    let currentGen = generation

    if Motion.reduce || baseDuration <= 0 || distance < 1e-4 {
      applyStatic(progress: target)
      if !toOpen { onDismissed() }
      return
    }

    let duration = baseDuration * min(max(distance, 0.25), 1.0) * max(Motion.slow, 0.01)
    let size = bounds.size
    let yDown = parentIsYDown
    let layerAP = animLayer.anchorPoint
    let steps = Self.sampleCount

    var keyTimes: [NSNumber] = []
    var transforms: [NSValue] = []
    var opacities: [NSNumber] = []
    var shadowOpacities: [NSNumber] = []
    keyTimes.reserveCapacity(steps + 1)
    transforms.reserveCapacity(steps + 1)
    opacities.reserveCapacity(steps + 1)
    shadowOpacities.reserveCapacity(steps + 1)

    for i in 0...steps {
      let t = Double(i) / Double(steps)
      let p = from + (target - from) * easing.evaluate(t)
      let m = AnchoredPanelMetrics.evaluate(progress: p, growingUpward: spec.growingUpward)
      keyTimes.append(NSNumber(value: t))
      transforms.append(NSValue(caTransform3D: Self.makeTransform(
        scaleX: m.scaleX, scaleY: m.scaleY, offsetY: m.contentOffsetY,
        anchor: spec.anchor, layerAnchorPoint: layerAP, size: size, parentIsYDown: yDown
      )))
      opacities.append(NSNumber(value: m.opacity))
      shadowOpacities.append(NSNumber(value: spec.shadowOpacity * m.shadowOpacity))
    }

    let makeKF: (String, [Any]) -> CAKeyframeAnimation = { path, values in
      let anim = CAKeyframeAnimation(keyPath: path)
      anim.values = values
      anim.keyTimes = keyTimes
      anim.calculationMode = .linear
      return anim
    }

    let group = CAAnimationGroup()
    group.animations = [
      makeKF("transform", transforms),
      makeKF("opacity", opacities),
      makeKF("shadowOpacity", shadowOpacities),
    ]
    group.duration = duration
    group.fillMode = .forwards
    group.isRemovedOnCompletion = true

    animFrom = from
    animTo = target
    animStartTime = now
    animDuration = duration
    animEasing = easing
    isAnimating = true

    let finalM = AnchoredPanelMetrics.evaluate(progress: target, growingUpward: spec.growingUpward)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    CATransaction.setCompletionBlock { [weak self] in
      MainActor.assumeIsolated {
        guard let self, self.generation == currentGen else { return }
        self.isAnimating = false
        self.animFrom = target
        self.animTo = target
        if !toOpen { self.onDismissed() }
      }
    }
    animLayer.transform = Self.makeTransform(
      scaleX: finalM.scaleX, scaleY: finalM.scaleY, offsetY: finalM.contentOffsetY,
      anchor: spec.anchor, layerAnchorPoint: layerAP, size: size, parentIsYDown: yDown
    )
    animLayer.opacity = Float(finalM.opacity)
    animLayer.shadowOpacity = Float(spec.shadowOpacity * finalM.shadowOpacity)
    animLayer.removeAnimation(forKey: Self.animationKey)
    animLayer.add(group, forKey: Self.animationKey)
    CATransaction.commit()
  }

  private static func makeTransform(
    scaleX: Double, scaleY: Double, offsetY: Double,
    anchor: UnitPoint, layerAnchorPoint: CGPoint, size: CGSize, parentIsYDown: Bool
  ) -> CATransform3D {
    let targetY = parentIsYDown ? anchor.y : (1.0 - anchor.y)
    let dx = (anchor.x - layerAnchorPoint.x) * size.width
    let dy = (targetY - layerAnchorPoint.y) * size.height
    let ty = parentIsYDown ? offsetY : -offsetY
    var t = CATransform3DIdentity
    t = CATransform3DTranslate(t, dx, dy + ty, 0)
    t = CATransform3DScale(t, scaleX, scaleY, 1)
    t = CATransform3DTranslate(t, -dx, -dy, 0)
    return t
  }
}
