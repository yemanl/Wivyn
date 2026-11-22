import SwiftUI
import WivynKit

/// Telegram `PanelAnimation`-inspired anchored panel container.
///
/// Expands from `anchor` with staggered width/height curves and synchronized shadow & content reveal,
/// driven by `AnimationEngine` so mid-flight open/close interruptions reverse smoothly without jumps.
/// While animating, content is composited off-screen via Metal (`drawingGroup`) for locked 120fps,
/// then seamlessly swapped back to live crisp rendering once settled.
struct AnchoredPanel<Content: View>: View {
  let isPresented: Bool
  var anchor: UnitPoint = .bottomLeading
  var cornerRadius: CGFloat = Metrics.radius
  var shadowOpacity: Double = 0.14
  var shadowRadius: CGFloat = 22
  var shadowY: CGFloat = 10
  var openDuration: Double = 0.24
  var closeDuration: Double = 0.14
  var openEasing: Easing = .easeOutQuint
  var closeEasing: Easing = .easeOutCubic
  @ViewBuilder let content: () -> Content

  @State private var animator: ScalarAnimator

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
    self.anchor = anchor
    self.cornerRadius = cornerRadius
    self.shadowOpacity = shadowOpacity
    self.shadowRadius = shadowRadius
    self.shadowY = shadowY
    self.openDuration = openDuration
    self.closeDuration = closeDuration
    self.openEasing = openEasing
    self.closeEasing = closeEasing
    self.content = content
    self._animator = State(initialValue: ScalarAnimator(isPresented ? 1 : 0))
  }

  private var growingUpward: Bool { anchor.y >= 0.5 }
  private var isVisible: Bool { isPresented || animator.value > 0.001 }

  var body: some View {
    Group {
      if isVisible {
        let metrics = AnchoredPanelMetrics.evaluate(progress: animator.value, growingUpward: growingUpward)
        panelSurface(metrics: metrics)
          .scaleEffect(x: metrics.scaleX, y: metrics.scaleY, anchor: anchor)
          .opacity(metrics.opacity)
          .shadow(
            color: Palette.shadow.opacity(shadowOpacity * metrics.shadowOpacity),
            radius: shadowRadius * (0.65 + 0.35 * metrics.shadowOpacity),
            y: shadowY * metrics.shadowOpacity
          )
          .allowsHitTesting(isPresented)
      }
    }
    .onChange(of: isPresented) { _, nowOpen in
      animator.animate(
        to: nowOpen ? 1 : 0,
        duration: nowOpen ? openDuration : closeDuration,
        easing: nowOpen ? openEasing : closeEasing,
        proportionalSpan: 1.0
      )
    }
    .onDisappear {
      animator.stop()
    }
  }

  @ViewBuilder
  private func panelSurface(metrics: AnchoredPanelMetrics) -> some View {
    let base = content()
      .offset(y: metrics.contentOffsetY)
      .background(Palette.surface, in: .rect(cornerRadius: cornerRadius))
      .overlay(RoundedRectangle(cornerRadius: cornerRadius).strokeBorder(Palette.line2, lineWidth: 0.5))
      .clipShape(.rect(cornerRadius: cornerRadius))

    // Off-screen Metal snapshot during motion, crisp live AppKit/SwiftUI view once settled.
    if animator.isAnimating {
      base.drawingGroup(opaque: false)
    } else {
      base
    }
  }
}
