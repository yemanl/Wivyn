import AppKit
import QuartzCore
import SwiftUI

/// Marks a SwiftUI overlay (`Sheet`, `QuickSwitcherOverlay`, `peek`) as a modal hover scope so controls
/// underneath the overlay do not receive `Haze` or `.scrollSafeHover` highlights while it is open.
struct HoverModalScopeModifier: ViewModifier {
  let active: Bool
  @State private var scopeId: Int = PointerHoverCoordinator.shared.allocateScope()

  func body(content: Content) -> some View {
    content
      .environment(\.hoverScope, active ? scopeId : 0)
      .background {
        HoverModalScopeProbe(scopeId: scopeId, active: active)
          .allowsHitTesting(false)
      }
  }
}

private struct HoverModalScopeProbe: NSViewRepresentable {
  let scopeId: Int
  let active: Bool

  func makeNSView(context: Context) -> Probe { Probe(scopeId: scopeId) }

  func updateNSView(_ view: Probe, context: Context) {
    view.setActive(active)
  }

  static func dismantleNSView(_ view: Probe, coordinator: ()) {
    view.setActive(false)
  }

  final class Probe: NSView {
    let scopeId: Int
    private var isActive = false
    private weak var registeredWindow: NSWindow?

    init(scopeId: Int) {
      self.scopeId = scopeId
      super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError() }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    func setActive(_ active: Bool) {
      isActive = active
      sync()
    }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      sync()
    }

    private func sync() {
      if isActive, let window {
        if registeredWindow !== window {
          if registeredWindow != nil {
            PointerHoverCoordinator.shared.popModalScope(scopeId)
          }
          registeredWindow = window
          PointerHoverCoordinator.shared.pushModalScope(scopeId, in: window)
        }
      } else if registeredWindow != nil {
        registeredWindow = nil
        PointerHoverCoordinator.shared.popModalScope(scopeId)
      }
    }
  }
}

/// Scroll-safe hover observer backed by `PointerHoverCoordinator`, avoiding per-row SwiftUI `HoverResponder`s.
private struct ScrollSafeHoverModifier: ViewModifier {
  let active: Bool
  let onChange: (Bool) -> Void
  @Environment(\.hoverScope) private var hoverScope

  func body(content: Content) -> some View {
    content.background {
      HoverSensorRepresentable(active: active, hoverScope: hoverScope, onChange: onChange)
        .allowsHitTesting(false)
    }
  }
}

private struct ScrollSafeHelpModifier: ViewModifier {
  let text: String
  @Environment(\.hoverScope) private var hoverScope

  func body(content: Content) -> some View {
    content.background {
      HoverSensorRepresentable(active: !text.isEmpty, hoverScope: hoverScope, helpText: text, onChange: { _ in })
        .allowsHitTesting(false)
    }
  }
}

private struct HoverSensorRepresentable: NSViewRepresentable {
  let active: Bool
  let hoverScope: Int
  var helpText: String? = nil
  let onChange: (Bool) -> Void

  func makeNSView(context: Context) -> HoverSensorView {
    HoverSensorView(onChange: onChange)
  }

  func updateNSView(_ view: HoverSensorView, context: Context) {
    view.update(active: active, hoverScope: hoverScope, helpText: helpText, onChange: onChange)
  }

  static func dismantleNSView(_ view: HoverSensorView, coordinator: ()) {
    view.teardown()
  }
}

@MainActor
final class HoverSensorView: NSView {
  private(set) var hoverScope: Int = 0
  private var isActive = true
  private(set) var isHovered = false
  private var helpText: String?
  private var onChange: (Bool) -> Void
  private weak var registeredWindow: NSWindow?
  private var lastScreenFrame: NSRect = .zero

  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  init(onChange: @escaping (Bool) -> Void) {
    self.onChange = onChange
    super.init(frame: .zero)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func update(active: Bool, hoverScope: Int, helpText: String? = nil, onChange: @escaping (Bool) -> Void) {
    self.hoverScope = hoverScope
    self.helpText = helpText
    self.onChange = onChange
    if isHovered, let helpText, !helpText.isEmpty, !ScrollActivity.isScrolling {
      if toolTip != helpText { toolTip = helpText }
    } else if toolTip != nil {
      toolTip = nil
    }
    if self.isActive != active {
      self.isActive = active
      if !active { setHovered(false) }
      syncRegistration()
    }
  }

  func setHovered(_ hovered: Bool) {
    guard isHovered != hovered else { return }
    isHovered = hovered
    if hovered, let helpText, !helpText.isEmpty, !ScrollActivity.isScrolling {
      toolTip = helpText
    } else if toolTip != nil {
      toolTip = nil
    }
    onChange(hovered)
  }

  func teardown() {
    if let registeredWindow {
      PointerHoverCoordinator.shared.unregister(self, from: registeredWindow)
      self.registeredWindow = nil
    }
    if isHovered {
      isHovered = false
      onChange(false)
    }
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    syncRegistration()
  }

  override func layout() {
    super.layout()
    reevaluateIfFrameMoved()
  }

  override func setFrameOrigin(_ newOrigin: NSPoint) {
    super.setFrameOrigin(newOrigin)
    reevaluateIfFrameMoved()
  }

  override func setFrameSize(_ newSize: NSSize) {
    super.setFrameSize(newSize)
    reevaluateIfFrameMoved()
  }

  private func reevaluateIfFrameMoved() {
    guard let window, !ScrollActivity.isScrolling else { return }
    let inWin = convert(bounds, to: nil)
    if abs(inWin.origin.x - lastScreenFrame.origin.x) > 0.5
      || abs(inWin.origin.y - lastScreenFrame.origin.y) > 0.5
      || abs(inWin.size.width - lastScreenFrame.size.width) > 0.5
      || abs(inWin.size.height - lastScreenFrame.size.height) > 0.5
    {
      lastScreenFrame = inWin
      if isHovered || PointerHoverCoordinator.shared.hasActiveHover(in: window) {
        PointerHoverCoordinator.shared.scheduleReevaluate()
      }
    }
  }

  private func syncRegistration() {
    if isActive, let window {
      if registeredWindow !== window {
        if let old = registeredWindow {
          PointerHoverCoordinator.shared.unregister(self, from: old)
        }
        registeredWindow = window
        PointerHoverCoordinator.shared.register(self, in: window)
      }
    } else if let old = registeredWindow {
      PointerHoverCoordinator.shared.unregister(self, from: old)
      registeredWindow = nil
      setHovered(false)
    }
  }
}

extension View {
  /// Scroll-safe hover callback driven by `PointerHoverCoordinator` without creating a SwiftUI `HoverResponder`.
  func scrollSafeHover(active: Bool = true, _ onChange: @escaping (Bool) -> Void) -> some View {
    modifier(ScrollSafeHoverModifier(active: active, onChange: onChange))
  }

  /// Scroll-safe tooltip driven by `PointerHoverCoordinator` instead of SwiftUI `.help()`,
  /// avoiding `NSViewDynamicToolTipManager` WindowServer IPC stalls during scroll.
  func scrollSafeHelp(_ text: String) -> some View {
    modifier(ScrollSafeHelpModifier(text: text))
  }

  /// Isolates hover hit-testing to this overlay while `active`.
  func hoverModalScope(_ active: Bool) -> some View {
    modifier(HoverModalScopeModifier(active: active))
  }
}

// MARK: Haze

/// Hover is the mist the app is named for, not a grey fill: a thin veil of wisteria over the control and a denser
/// pool of it under the pointer, which follows the pointer as the light on the wisteria plate does. Pressed, the
/// veil thickens. It tints whatever ground it is on, so one hover serves the canvas, a card and a panel.
///
/// Rendered directly on Core Animation (`CALayer` + radial `CAGradientLayer`) and driven by `PointerHoverCoordinator`
/// so pointer motion runs at 120fps with zero SwiftUI `@State` invalidation, zero `GeometryReader`, and zero
/// per-row `HoverResponder` overhead during scrolling.
struct Haze: ViewModifier {
  var radius: CGFloat = 7
  var pressed = false
  /// Shown without a pointer, pooled in the middle: a still specimen, or a control whose panel is open.
  var forced = false
  var active = true
  /// A list under a moving pointer takes the haze at once; a fade-in there reads as lag.
  var instant = false
  /// Optional hover edge callback (`true` on enter, `false` on exit) sharing the same zero-overhead pointer pass.
  var onHoverChange: ((Bool) -> Void)? = nil

  @Environment(\.hoverScope) private var hoverScope

  func body(content: Content) -> some View {
    content
      .background {
        HazeLayerRepresentable(
          radius: radius,
          pressed: pressed,
          forced: forced,
          active: active,
          instant: instant,
          hoverScope: hoverScope,
          onHoverChange: onHoverChange
        )
        .allowsHitTesting(false)
      }
  }
}

private struct HazeLayerRepresentable: NSViewRepresentable {
  let radius: CGFloat
  let pressed: Bool
  let forced: Bool
  let active: Bool
  let instant: Bool
  let hoverScope: Int
  let onHoverChange: ((Bool) -> Void)?

  func makeNSView(context: Context) -> HazeHostView {
    HazeHostView()
  }

  func updateNSView(_ view: HazeHostView, context: Context) {
    view.configure(
      radius: radius,
      pressed: pressed,
      forced: forced,
      active: active,
      instant: instant,
      hoverScope: hoverScope,
      onHoverChange: onHoverChange
    )
  }

  static func dismantleNSView(_ view: HazeHostView, coordinator: ()) {
    view.teardown()
  }
}

@MainActor
final class HazeHostView: NSView {
  private static let opacityAnimKey = "wivyn.haze.opacity"
  private static let veilAnimKey = "wivyn.haze.veil"

  private let containerLayer = CALayer()
  private let veilLayer = CALayer()
  private let poolLayer = CAGradientLayer()

  private(set) var hazeActive = true
  private(set) var hoverScope: Int = 0
  var tracksHover: Bool { hazeActive || onHoverChange != nil }

  private var cornerRadius: CGFloat = 7
  private var isPressed = false
  private var isForced = false
  private var isInstant = false
  private var visualHovered = false
  private(set) var pointerInside = false
  private var lastPoint: CGPoint?
  private var onHoverChange: ((Bool) -> Void)?
  private var currentOn = false
  private weak var registeredWindow: NSWindow?
  private var lastScreenFrame: NSRect = .zero

  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layer?.masksToBounds = true
    layer?.backgroundColor = nil

    containerLayer.opacity = 0
    containerLayer.backgroundColor = nil

    poolLayer.type = .radial
    poolLayer.startPoint = CGPoint(x: 0.5, y: 0.5)
    poolLayer.endPoint = CGPoint(x: 1.0, y: 1.0)
    poolLayer.locations = [0, 1]

    containerLayer.addSublayer(veilLayer)
    containerLayer.addSublayer(poolLayer)
    layer?.addSublayer(containerLayer)
    applyColors(animated: false)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    applyColors(animated: false)
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    syncRegistration()
  }

  override func layout() {
    super.layout()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer?.cornerRadius = cornerRadius
    containerLayer.frame = bounds
    veilLayer.frame = bounds
    updatePoolGeometry()
    CATransaction.commit()
    reevaluateIfFrameMoved()
  }

  override func setFrameOrigin(_ newOrigin: NSPoint) {
    super.setFrameOrigin(newOrigin)
    reevaluateIfFrameMoved()
  }

  override func setFrameSize(_ newSize: NSSize) {
    super.setFrameSize(newSize)
    reevaluateIfFrameMoved()
  }

  private func reevaluateIfFrameMoved() {
    guard let window, !ScrollActivity.isScrolling else { return }
    let inWin = convert(bounds, to: nil)
    if abs(inWin.origin.x - lastScreenFrame.origin.x) > 0.5
      || abs(inWin.origin.y - lastScreenFrame.origin.y) > 0.5
      || abs(inWin.size.width - lastScreenFrame.size.width) > 0.5
      || abs(inWin.size.height - lastScreenFrame.size.height) > 0.5
    {
      lastScreenFrame = inWin
      if visualHovered || pointerInside || PointerHoverCoordinator.shared.hasActiveHover(in: window) {
        PointerHoverCoordinator.shared.scheduleReevaluate()
      }
    }
  }

  func configure(
    radius: CGFloat,
    pressed: Bool,
    forced: Bool,
    active: Bool,
    instant: Bool,
    hoverScope: Int,
    onHoverChange: ((Bool) -> Void)?
  ) {
    let radiusChanged = abs(self.cornerRadius - radius) > 0.01
    let pressedChanged = self.isPressed != pressed
    let stateChanged = self.isForced != forced || self.hazeActive != active || pressedChanged
    let trackingChanged = self.tracksHover != (active || onHoverChange != nil)

    self.cornerRadius = radius
    self.isPressed = pressed
    self.isForced = forced
    self.hazeActive = active
    self.isInstant = instant
    self.hoverScope = hoverScope
    self.onHoverChange = onHoverChange

    if !active, visualHovered {
      visualHovered = false
    }
    if radiusChanged {
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      layer?.cornerRadius = radius
      CATransaction.commit()
    }
    if pressedChanged {
      applyColors(animated: currentOn)
    }
    if stateChanged {
      updateVisibility(animated: true)
    }
    if trackingChanged {
      syncRegistration()
    }
  }

  func setVisualHover(_ hovered: Bool, at point: CGPoint?) {
    let wasHovered = visualHovered
    visualHovered = hovered
    if let point {
      if let last = lastPoint, hypot(point.x - last.x, point.y - last.y) >= 0.75 || !wasHovered {
        lastPoint = point
        movePool(to: point)
      } else if lastPoint == nil {
        lastPoint = point
        movePool(to: point)
      }
    }
    if wasHovered != hovered {
      updateVisibility(animated: true)
    }
  }

  func setPointerInside(_ inside: Bool) {
    guard pointerInside != inside else { return }
    pointerInside = inside
    onHoverChange?(inside)
  }

  func teardown() {
    if let old = registeredWindow {
      PointerHoverCoordinator.shared.unregister(self, from: old)
      registeredWindow = nil
    }
    if pointerInside {
      pointerInside = false
      onHoverChange?(false)
    }
    visualHovered = false
    containerLayer.removeAllAnimations()
    veilLayer.removeAllAnimations()
  }

  private func syncRegistration() {
    if tracksHover, let window {
      if registeredWindow !== window {
        if let old = registeredWindow {
          PointerHoverCoordinator.shared.unregister(self, from: old)
        }
        registeredWindow = window
        PointerHoverCoordinator.shared.register(self, in: window)
      }
    } else if let old = registeredWindow {
      PointerHoverCoordinator.shared.unregister(self, from: old)
      registeredWindow = nil
      if visualHovered {
        visualHovered = false
        updateVisibility(animated: false)
      }
      setPointerInside(false)
    }
  }

  private func movePool(to point: CGPoint) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    poolLayer.position = point
    CATransaction.commit()
  }

  private func updatePoolGeometry() {
    let radius = max(34, bounds.width * 0.55)
    poolLayer.bounds = CGRect(x: 0, y: 0, width: radius * 2, height: radius * 2)
    poolLayer.position = lastPoint ?? CGPoint(x: bounds.midX, y: bounds.midY)
  }

  private func applyColors(animated: Bool) {
    effectiveAppearance.performAsCurrentDrawingAppearance {
      let wisteria = NSColor(Palette.wisteria)
      let targetVeil = wisteria.withAlphaComponent(isPressed ? 0.17 : 0.07).cgColor
      let poolInner = wisteria.withAlphaComponent(0.17).cgColor
      let poolOuter = wisteria.withAlphaComponent(0).cgColor

      if animated && !Motion.reduce {
        let fromColor = veilLayer.presentation()?.backgroundColor ?? veilLayer.backgroundColor ?? targetVeil
        let anim = CABasicAnimation(keyPath: "backgroundColor")
        anim.fromValue = fromColor
        anim.toValue = targetVeil
        anim.duration = 0.08 * max(Motion.slow, 0.01)
        anim.timingFunction = CAMediaTimingFunction(name: .easeOut)
        veilLayer.removeAnimation(forKey: Self.veilAnimKey)
        veilLayer.add(anim, forKey: Self.veilAnimKey)
      }
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      veilLayer.backgroundColor = targetVeil
      poolLayer.colors = [poolInner, poolOuter]
      CATransaction.commit()
    }
  }

  private func updateVisibility(animated: Bool) {
    let nextOn = hazeActive && (visualHovered || isForced || isPressed)
    guard nextOn != currentOn else { return }
    currentOn = nextOn

    if nextOn, lastPoint == nil {
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      updatePoolGeometry()
      CATransaction.commit()
    }

    let targetOpacity: Float = nextOn ? 1 : 0
    let duration: Double = if !animated {
      0
    } else if nextOn {
      isInstant ? 0 : 0.08 * max(Motion.slow, 0.01)
    } else {
      0.16 * max(Motion.slow, 0.01)
    }

    if duration > 0 {
      let current = containerLayer.presentation()?.opacity ?? containerLayer.opacity
      let anim = CABasicAnimation(keyPath: "opacity")
      anim.fromValue = current
      anim.toValue = targetOpacity
      anim.duration = duration
      anim.timingFunction = CAMediaTimingFunction(name: .easeOut)
      containerLayer.removeAnimation(forKey: Self.opacityAnimKey)
      containerLayer.add(anim, forKey: Self.opacityAnimKey)
    } else {
      containerLayer.removeAnimation(forKey: Self.opacityAnimKey)
    }

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    containerLayer.opacity = targetOpacity
    CATransaction.commit()
  }
}

