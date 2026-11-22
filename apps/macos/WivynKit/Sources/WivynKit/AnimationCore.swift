import Foundation

/// Hand-tuned easing curves inspired by Telegram Desktop's `anim::transition` suite.
///
/// Every curve maps normalized time `t` in `[0, 1]` to a progress value starting at `0` and
/// settling at `1` (overshoot curves like `easeOutBack` and `bumpy` temporarily exceed `1`).
public enum Easing: Sendable, Hashable {
  case linear
  case sineInOut
  case halfSine
  case easeInCubic
  case easeOutCubic
  case easeInCirc
  case easeOutCirc
  case easeInQuint
  case easeOutQuint
  case easeOutBack
  /// Parabolic overshoot curve matching Telegram's `anim::bumpy(bump)`.
  /// `overshoot` must be `> 1` (e.g. `1.12`); values `<= 1` fall back to `easeOutCubic`.
  case bumpy(overshoot: Double)

  /// Evaluates the curve at normalized time `t` (clamped to `[0, 1]`).
  public func evaluate(_ rawT: Double) -> Double {
    let t = min(max(rawT, 0), 1)
    if t == 0 { return 0 }
    if t == 1 { return 1 }

    switch self {
    case .linear:
      return t
    case .sineInOut:
      return 0.5 * (1 - cos(.pi * t))
    case .halfSine:
      return sin((.pi / 2) * t)
    case .easeInCubic:
      return t * t * t
    case .easeOutCubic:
      let inv = 1 - t
      return 1 - inv * inv * inv
    case .easeInCirc:
      return 1 - sqrt(max(0, 1 - t * t))
    case .easeOutCirc:
      let shifted = t - 1
      return sqrt(max(0, 1 - shifted * shifted))
    case .easeInQuint:
      let t2 = t * t
      return t2 * t2 * t
    case .easeOutQuint:
      let inv = 1 - t
      let inv2 = inv * inv
      return 1 - inv2 * inv2 * inv
    case .easeOutBack:
      // Classic cubic back overshoot (c1 = 1.70158)
      let c1 = 1.70158
      let c3 = c1 + 1
      let shifted = t - 1
      return 1 + c3 * shifted * shifted * shifted + c1 * shifted * shifted
    case .bumpy(let bump):
      guard bump > 1.0001 else {
        return Self.easeOutCubic.evaluate(t)
      }
      // Matches Telegram's `anim::bumpy`:
      // dt0 = bump - sqrt(bump * (bump - 1))
      // k = 1 / (2 * dt0 - 1)
      // f(t) = bump - k * (t - dt0)^2
      // Note: at t=0, bump - k*dt0^2 == 0; at t=1, bump - k*(1-dt0)^2 == 1.
      let dt0 = bump - sqrt(bump * (bump - 1))
      let k = 1.0 / (2.0 * dt0 - 1.0)
      let diff = t - dt0
      return bump - k * diff * diff
    }
  }
}

/// Interruptible scalar animation primitive modeled after Telegram's `Ui::Animations::Simple` + `anim::value`.
///
/// Re-targeting mid-flight starts seamlessly from `current`, avoiding visual jumps, and optionally
/// scales the remaining duration proportionally so reversals feel physically consistent.
public struct AnimatedValue: Sendable, Equatable {
  public private(set) var current: Double
  public private(set) var from: Double
  public private(set) var target: Double
  public private(set) var startTime: Double
  public private(set) var duration: Double
  public private(set) var easing: Easing
  public private(set) var isAnimating: Bool

  public init(_ initial: Double = 0) {
    self.current = initial
    self.from = initial
    self.target = initial
    self.startTime = 0
    self.duration = 0
    self.easing = .linear
    self.isAnimating = false
  }

  /// Starts or redirects the animation toward `newTarget`.
  ///
  /// - Parameters:
  ///   - newTarget: Destination scalar value.
  ///   - duration: Full-span duration in seconds (for a `0 -> 1` or full range travel).
  ///   - easing: Easing curve to apply.
  ///   - now: Current engine timestamp in seconds.
  ///   - proportionalSpan: Optional reference span (e.g. `1.0` for normalized progress). When provided
  ///     and the remaining travel is smaller than `proportionalSpan`, `duration` scales down proportionally
  ///     (clamped to at least 25% of `duration`) so interrupted reversals stay snappy.
  public mutating func animate(
    to newTarget: Double,
    duration: Double,
    easing: Easing = .easeOutQuint,
    at now: Double,
    proportionalSpan: Double? = nil
  ) {
    if isAnimating {
      _ = advance(to: now)
    }

    let distance = abs(newTarget - current)
    guard duration > 0, distance > 1e-6 else {
      snap(to: newTarget)
      return
    }

    var effectiveDuration = duration
    if let span = proportionalSpan, span > 0 {
      let ratio = min(max(distance / span, 0.25), 1.0)
      effectiveDuration = duration * ratio
    }

    self.from = current
    self.target = newTarget
    self.startTime = now
    self.duration = effectiveDuration
    self.easing = easing
    self.isAnimating = true
  }

  /// Immediately settles at `value` and stops animating.
  public mutating func snap(to value: Double) {
    self.current = value
    self.from = value
    self.target = value
    self.duration = 0
    self.isAnimating = false
  }

  /// Advances the animation to engine timestamp `now`.
  /// - Returns: `true` while the animation is still active, `false` once settled.
  @discardableResult
  public mutating func advance(to now: Double) -> Bool {
    guard isAnimating else { return false }
    guard duration > 0 else {
      snap(to: target)
      return false
    }

    let elapsed = max(0, now - startTime)
    if elapsed >= duration {
      current = target
      from = target
      isAnimating = false
      return false
    }

    let t = elapsed / duration
    let progress = easing.evaluate(t)
    current = from + (target - from) * progress
    return true
  }
}

/// Geometric frame state for Telegram-style anchored panel reveal (`PanelAnimation`).
///
/// Instead of a plain opacity fade, width expands swiftly while height and content reveal follow
/// on staggered curves, with shadow and opacity synchronized to the reveal progress.
public struct AnchoredPanelMetrics: Sendable, Equatable {
  public let scaleX: Double
  public let scaleY: Double
  public let opacity: Double
  public let shadowOpacity: Double
  public let contentOffsetY: Double

  public static func evaluate(progress rawProgress: Double, growingUpward: Bool = true) -> AnchoredPanelMetrics {
    let p = min(max(rawProgress, 0), 1)
    if p <= 0 {
      return AnchoredPanelMetrics(
        scaleX: 0.72,
        scaleY: 0.56,
        opacity: 0,
        shadowOpacity: 0,
        contentOffsetY: growingUpward ? 6 : -6
      )
    }
    if p >= 1 {
      return AnchoredPanelMetrics(
        scaleX: 1,
        scaleY: 1,
        opacity: 1,
        shadowOpacity: 1,
        contentOffsetY: 0
      )
    }

    // Width leads slightly (easeOutQuint), height follows (easeOutCubic), opacity finishes early so
    // the panel feels crisp and tactile rather than ghostly.
    let widthCurve = Easing.easeOutQuint.evaluate(min(1, p * 1.18))
    let heightCurve = Easing.easeOutCubic.evaluate(p)
    let opacityCurve = Easing.easeOutCubic.evaluate(min(1, p * 1.65))
    let shadowCurve = Easing.easeOutCubic.evaluate(max(0, (p - 0.12) / 0.88))

    let scaleX = 0.72 + 0.28 * widthCurve
    let scaleY = 0.56 + 0.44 * heightCurve
    let offsetMagnitude = (1 - heightCurve) * 6.0

    return AnchoredPanelMetrics(
      scaleX: scaleX,
      scaleY: scaleY,
      opacity: opacityCurve,
      shadowOpacity: shadowCurve,
      contentOffsetY: growingUpward ? offsetMagnitude : -offsetMagnitude
    )
  }
}

/// Frame state for Telegram-style message sending flight (`SendFlight v2`).
///
/// The message lifts directly from the composer's real text rect along a subtly curved trajectory
/// (horizontal leads slightly via `easeOutCirc`, vertical glides via `easeOutQuint`), while the
/// tinted bubble surface reveals around the text and a faint elevation shadow blooms mid-flight
/// before settling flat into the transcript.
public struct SendFlightMetrics: Sendable, Equatable {
  public let horizontalProgress: Double
  public let verticalProgress: Double
  public let bubbleSurfaceOpacity: Double
  public let bubbleScale: Double
  public let liftShadowOpacity: Double

  public static func evaluate(progress rawProgress: Double) -> SendFlightMetrics {
    let p = min(max(rawProgress, 0), 1)
    if p <= 0 {
      return SendFlightMetrics(
        horizontalProgress: 0,
        verticalProgress: 0,
        bubbleSurfaceOpacity: 0,
        bubbleScale: 0.94,
        liftShadowOpacity: 0
      )
    }
    if p >= 1 {
      return SendFlightMetrics(
        horizontalProgress: 1,
        verticalProgress: 1,
        bubbleSurfaceOpacity: 1,
        bubbleScale: 1,
        liftShadowOpacity: 0
      )
    }

    let xProgress = Easing.easeOutCirc.evaluate(p)
    let yProgress = Easing.easeOutQuint.evaluate(p)
    // Bubble ground fades in around the flying text after liftoff, completing by ~60% of flight.
    let surfacePhase = min(max((p - 0.06) / 0.54, 0), 1)
    let surfaceOpacity = Easing.easeOutCubic.evaluate(surfacePhase)
    let scale = 0.94 + 0.06 * Easing.easeOutCubic.evaluate(p)
    // Subtle elevation shadow peaks mid-air and settles to 0 upon landing.
    let liftShadow = sin(.pi * p) * 0.16

    return SendFlightMetrics(
      horizontalProgress: xProgress,
      verticalProgress: yProgress,
      bubbleSurfaceOpacity: surfaceOpacity,
      bubbleScale: scale,
      liftShadowOpacity: liftShadow
    )
  }
}

/// Computes top and bottom scroll-edge shadow opacities (`0...1`) from scroll geometry.
public struct ScrollEdgeMetrics: Sendable, Equatable {
  public let topOpacity: Double
  public let bottomOpacity: Double

  public static let zero = ScrollEdgeMetrics(topOpacity: 0, bottomOpacity: 0)

  public init(topOpacity: Double = 0, bottomOpacity: Double = 0) {
    self.topOpacity = topOpacity
    self.bottomOpacity = bottomOpacity
  }

  public static func evaluate(
    distanceFromTop: Double,
    distanceFromBottom: Double,
    fadeRange: Double = 24
  ) -> ScrollEdgeMetrics {
    let range = max(fadeRange, 1)
    let top = min(max(distanceFromTop / range, 0), 1)
    let bottom = min(max(distanceFromBottom / range, 0), 1)
    return ScrollEdgeMetrics(
      topOpacity: Easing.easeOutCubic.evaluate(top),
      bottomOpacity: Easing.easeOutCubic.evaluate(bottom)
    )
  }
}
