import AppKit
import QuartzCore
import SwiftUI
import WivynKit

/// Telegram `PanelAnimation`-inspired anchored panel container driven by Core Animation.
///
/// Expands from `anchor` with staggered width/height curves and synchronized shadow & opacity reveal.
/// Keyframe curves from `AnchoredPanelMetrics` are committed directly to a `CALayer` (`CAAnimationGroup`)
/// so the macOS Render Server composites every frame off the main thread — staying locked at 120fps
/// even when the app or background build tasks saturate CPU, with zero SwiftUI per-frame body rebuilds
/// and without `.drawingGroup()` (which blanks AppKit-backed `NSScrollView` lists).
struct AnchoredPanel<Content: View>: View {
  let isPresented: Bool
  private let spec: AnchoredPanelSpec
  @ViewBuilder let content: () -> Content

  @Environment(\.self) private var environment
  @State private var mounted: Bool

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
          onDismissed: {
            if !isPresented { mounted = false }
          },
          rootView: PanelChrome(cornerRadius: spec.cornerRadius, content: content)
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
  @ViewBuilder let content: () -> Content

  var body: some View {
    content()
      .background(Palette.surface, in: .rect(cornerRadius: cornerRadius))
      .overlay(RoundedRectangle(cornerRadius: cornerRadius).strokeBorder(Palette.line2, lineWidth: 0.5))
      .clipShape(.rect(cornerRadius: cornerRadius))
  }
}

private struct AnchoredPanelHost<RootView: View>: NSViewRepresentable {
  let isPresented: Bool
  let spec: AnchoredPanelSpec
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
    view.update(rootView: rootView, isPresented: isPresented, spec: spec, onDismissed: onDismissed)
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

/// AppKit container that hosts the SwiftUI panel content and drives its open/close transition
/// directly on Core Animation's Render Server via `CAKeyframeAnimation`.
@MainActor
private final class AnchoredPanelContainerView<RootView: View>: NSView {
  private static var animationKey: String { "wivyn.anchoredPanel.transition" }
  private static var sampleCount: Int { 28 }

  private let controller: NSHostingController<RootView>
  private var spec: AnchoredPanelSpec
  private var onDismissed: @MainActor () -> Void

  private var targetPresented: Bool
  private var pendingInitialOpen = false
  private var hasLaidOut = false
  private var lastShadowSize: CGSize = .zero

  private var animFrom: Double = 0
  private var animTo: Double = 0
  private var animStartTime: CFTimeInterval = 0
  private var animDuration: Double = 0
  private var animEasing: Easing = .easeOutQuint
  private var isAnimating = false
  private var generation: UInt64 = 0

  override var isFlipped: Bool { true }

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

    let hosted = controller.view
    hosted.wantsLayer = true
    hosted.layer?.backgroundColor = nil
    addSubview(hosted)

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
    onDismissed: @escaping @MainActor () -> Void
  ) {
    controller.rootView = rootView
    let shadowChanged = self.spec.cornerRadius != spec.cornerRadius
      || self.spec.shadowRadius != spec.shadowRadius
      || self.spec.shadowY != spec.shadowY
      || self.spec.shadowOpacity != spec.shadowOpacity
    self.spec = spec
    self.onDismissed = onDismissed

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
    if controller.view.frame != bounds {
      controller.view.frame = bounds
    }
    updateShadowGeometry()

    guard bounds.width > 0.5, bounds.height > 0.5 else { return }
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
    layer?.removeAnimation(forKey: Self.animationKey)
  }

  private func configureShadowAppearance() {
    guard let layer else { return }
    effectiveAppearance.performAsCurrentDrawingAppearance {
      layer.shadowColor = NSColor(Palette.shadow).cgColor
    }
    layer.shadowRadius = spec.shadowRadius
    layer.shadowOffset = CGSize(width: 0, height: layer.isGeometryFlipped ? spec.shadowY : -spec.shadowY)
  }

  private func updateShadowGeometry() {
    guard let layer else { return }
    layer.shadowRadius = spec.shadowRadius
    layer.shadowOffset = CGSize(width: 0, height: layer.isGeometryFlipped ? spec.shadowY : -spec.shadowY)

    guard bounds.width > 0.5, bounds.height > 0.5, lastShadowSize != bounds.size else { return }
    lastShadowSize = bounds.size
    layer.shadowPath = CGPath(
      roundedRect: bounds,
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
    guard let layer else { return }
    let m = AnchoredPanelMetrics.evaluate(progress: progress, growingUpward: spec.growingUpward)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer.removeAnimation(forKey: Self.animationKey)
    layer.transform = Self.makeTransform(
      scaleX: m.scaleX, scaleY: m.scaleY, offsetY: m.contentOffsetY,
      anchor: spec.anchor, size: bounds.size, isGeometryFlipped: layer.isGeometryFlipped
    )
    layer.opacity = Float(m.opacity)
    layer.shadowOpacity = Float(spec.shadowOpacity * m.shadowOpacity)
    CATransaction.commit()
    animFrom = progress
    animTo = progress
    isAnimating = false
  }

  private func animate(toOpen: Bool) {
    guard let layer else { return }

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
    let flipped = layer.isGeometryFlipped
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
        anchor: spec.anchor, size: size, isGeometryFlipped: flipped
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
    layer.transform = Self.makeTransform(
      scaleX: finalM.scaleX, scaleY: finalM.scaleY, offsetY: finalM.contentOffsetY,
      anchor: spec.anchor, size: size, isGeometryFlipped: flipped
    )
    layer.opacity = Float(finalM.opacity)
    layer.shadowOpacity = Float(spec.shadowOpacity * finalM.shadowOpacity)
    layer.removeAnimation(forKey: Self.animationKey)
    layer.add(group, forKey: Self.animationKey)
    CATransaction.commit()
  }

  private static func makeTransform(
    scaleX: Double, scaleY: Double, offsetY: Double,
    anchor: UnitPoint, size: CGSize, isGeometryFlipped: Bool
  ) -> CATransform3D {
    let ax = anchor.x * size.width
    let ay = (isGeometryFlipped ? anchor.y : (1.0 - anchor.y)) * size.height
    let ty = isGeometryFlipped ? offsetY : -offsetY
    var t = CATransform3DIdentity
    t = CATransform3DTranslate(t, ax, ay + ty, 0)
    t = CATransform3DScale(t, scaleX, scaleY, 1)
    t = CATransform3DTranslate(t, -ax, -ay, 0)
    return t
  }
}
