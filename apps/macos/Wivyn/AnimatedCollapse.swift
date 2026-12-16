import QuartzCore
import SwiftUI
import WivynKit

/// Height-animated disclosure body driven by `AnimationEngine.shared`'s single 120Hz/160Hz `CADisplayLink`
/// using `WivynKit.CriticallyDampedSpring`, matching `Motion.spring(duration)`.
///
/// Isolating the animated height inside a dedicated `ViewModifier` prevents SwiftUI from re-evaluating the wrapped
/// `content` subtree on every frame, while releasing the frame height (`nil`) once settled expanded lets nested
/// disclosures resize naturally without fighting an outer animation.
struct AnimatedCollapse<Content: View>: View {
  let expanded: Bool
  var initiallyExpanded: Bool = false
  var duration: Double = 0.30
  var clipsToBounds: Bool = true
  var fadeContent: Bool = true
  var onCollapseComplete: (() -> Void)? = nil
  let content: Content

  @State private var driver: CollapseSpringDriver

  init(
    expanded: Bool,
    initiallyExpanded: Bool = false,
    duration: Double = 0.30,
    clipsToBounds: Bool = true,
    fadeContent: Bool = true,
    onCollapseComplete: (() -> Void)? = nil,
    @ViewBuilder content: () -> Content
  ) {
    self.expanded = expanded
    self.initiallyExpanded = initiallyExpanded
    self.duration = duration
    self.clipsToBounds = clipsToBounds
    self.fadeContent = fadeContent
    self.onCollapseComplete = onCollapseComplete
    self.content = content()
    self._driver = State(initialValue: CollapseSpringDriver(initiallyExpanded: initiallyExpanded, duration: duration))
  }

  var body: some View {
    content
      .fixedSize(horizontal: false, vertical: true)
      .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { _, newHeight in
        driver.onCollapseComplete = onCollapseComplete
        driver.updateMeasuredHeight(newHeight, expanded: expanded, duration: duration)
      }
      .modifier(CollapseFrameModifier(
        driver: driver,
        clipsToBounds: clipsToBounds,
        fadeContent: fadeContent
      ))
      .onAppear {
        driver.onCollapseComplete = onCollapseComplete
      }
      .onDisappear {
        driver.teardown()
      }
      .onChange(of: expanded) { _, isExpanded in
        driver.onCollapseComplete = onCollapseComplete
        driver.setExpanded(isExpanded, duration: duration)
      }
  }
}

/// Only this thin modifier observes `driver.height` and `driver.progress`, so SwiftUI updates only the clipped frame
/// at 120Hz/160Hz without rebuilding `content` (`ForEach`, `StepRow`, etc.) on each tick.
private struct CollapseFrameModifier: ViewModifier {
  let driver: CollapseSpringDriver
  let clipsToBounds: Bool
  let fadeContent: Bool

  func body(content: Content) -> some View {
    let sized = content
      .opacity(fadeContent ? driver.contentOpacity : 1)
      .frame(height: driver.isSettledExpanded ? nil : driver.height, alignment: .top)
    if clipsToBounds {
      sized.clipped()
    } else {
      sized
    }
  }
}

@MainActor
@Observable
private final class CollapseSpringDriver {
  var height: CGFloat = 0
  var progress: CGFloat = 0
  var isSettledExpanded: Bool

  var contentOpacity: Double {
    // Symmetric smooth ramp over [0.06, 0.72] so content gently appears/dissolves without snapping at 0.
    let raw = min(1, max(0, (Double(progress) - 0.06) / 0.66))
    return raw * raw * (3 - 2 * raw)
  }

  @ObservationIgnored private var spring: CriticallyDampedSpring
  @ObservationIgnored private var measuredHeight: CGFloat = 0
  @ObservationIgnored private var hasMeasured = false
  @ObservationIgnored private var initiallyExpanded: Bool
  @ObservationIgnored private var targetExpanded: Bool
  @ObservationIgnored private var animationStartedAt: Double = 0
  @ObservationIgnored private var lastTickTime: Double = 0
  @ObservationIgnored private var token: AnimationEngine.Token?
  @ObservationIgnored var onCollapseComplete: (() -> Void)?

  init(initiallyExpanded: Bool, duration: Double) {
    self.spring = CriticallyDampedSpring(0, duration: duration)
    self.initiallyExpanded = initiallyExpanded
    self.targetExpanded = initiallyExpanded
    self.isSettledExpanded = initiallyExpanded
    self.progress = initiallyExpanded ? 1 : 0
  }

  func teardown() {
    stopEngine()
    spring.snap(to: Double(height))
  }

  func updateMeasuredHeight(_ newHeight: CGFloat, expanded: Bool, duration: Double) {
    guard newHeight.isFinite, newHeight >= 0 else { return }
    measuredHeight = newHeight

    if !hasMeasured {
      hasMeasured = true
      targetExpanded = expanded
      if initiallyExpanded && expanded {
        settle(to: newHeight, expanded: true)
        return
      }
      if expanded {
        if Motion.reduce || newHeight <= 0.5 {
          settle(to: newHeight, expanded: true)
        } else {
          spring.snap(to: 0)
          height = 0
          progress = 0
          isSettledExpanded = false
          startSpring(to: newHeight, duration: duration)
        }
      } else {
        settle(to: 0, expanded: false)
      }
      return
    }

    if spring.isAnimating && targetExpanded {
      spring.setTarget(Double(newHeight), duration: duration)
    } else if isSettledExpanded && expanded {
      spring.snap(to: Double(newHeight))
      height = newHeight
      progress = 1
    }
  }

  func setExpanded(_ expanded: Bool, duration: Double) {
    targetExpanded = expanded
    guard hasMeasured else {
      if !expanded {
        settle(to: 0, expanded: false)
        onCollapseComplete?()
      }
      return
    }

    let target: CGFloat = expanded ? measuredHeight : 0
    if Motion.reduce {
      settle(to: target, expanded: expanded)
      if !expanded { onCollapseComplete?() }
      return
    }

    if isSettledExpanded {
      spring.snap(to: Double(measuredHeight))
      height = measuredHeight
      progress = 1
      isSettledExpanded = false
    }

    startSpring(to: target, duration: duration)
    if !spring.isAnimating {
      settle(to: target, expanded: expanded)
      if !expanded { onCollapseComplete?() }
    }
  }

  private func settle(to target: CGFloat, expanded: Bool) {
    stopEngine()
    spring.snap(to: Double(target))
    height = target
    progress = expanded ? 1 : 0
    isSettledExpanded = expanded
  }

  private func startSpring(to target: CGFloat, duration: Double) {
    let wasAnimating = spring.isAnimating
    spring.setTarget(Double(target), duration: duration)
    guard spring.isAnimating else { return }
    let now = AnimationEngine.shared.now
    if !wasAnimating {
      lastTickTime = now
    }
    animationStartedAt = now
    ensureSubscribed()
  }

  private func ensureSubscribed() {
    guard token == nil else { return }
    token = AnimationEngine.shared.register { [weak self] now in
      guard let self else { return false }
      return self.step(to: now)
    }
  }

  private func stopEngine() {
    if let token {
      AnimationEngine.shared.unregister(token)
      self.token = nil
    }
  }

  private func step(to now: Double) -> Bool {
    guard spring.isAnimating else {
      token = nil
      return false
    }
    let dt = min(max(now - lastTickTime, 1.0 / 240.0), 1.0 / 20.0)
    lastTickTime = now

    let elapsed = now - animationStartedAt
    let maxTime = max(0.8, (2.0 * .pi / spring.omega) * 3.5)
    let stillMoving = spring.step(dt: dt, clampingToLowerBound: 0)

    if !stillMoving || elapsed >= maxTime {
      let target = CGFloat(spring.target)
      spring.snap(to: spring.target)
      token = nil
      height = target
      progress = targetExpanded ? 1 : 0
      isSettledExpanded = targetExpanded
      if !targetExpanded {
        onCollapseComplete?()
      }
      return false
    }

    let nextHeight = CGFloat(spring.value)
    height = nextHeight
    progress = measuredHeight > 0.5 ? min(1, max(0, nextHeight / measuredHeight)) : (targetExpanded ? 1 : 0)
    return true
  }
}
