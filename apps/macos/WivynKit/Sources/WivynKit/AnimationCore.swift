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
/// Separates the flying text layer from the expanding bubble shell:
/// - Text lifts cleanly from the composer's real left-aligned typing rect along a readable
///   `easeOutCubic` trajectory with a subtle upward parabolic arc (`arcOffsetY`), so even short
///   hops read clearly as a physical launch instead of an in-place fade.
/// - The tinted bubble shell grows around the text with a gentle `bumpy(1.035)` settle overshoot
///   and a mid-air elevation shadow that flattens seamlessly on landing.
public struct SendFlightMetrics: Sendable, Equatable {
  public let horizontalProgress: Double
  public let verticalProgress: Double
  /// Upward parabolic arc offset in points (negative moves upward on screen).
  public let arcOffsetY: Double
  public let bubbleSurfaceOpacity: Double
  public let bubbleSurfaceScale: Double
  public let textScale: Double
  public let liftShadowOpacity: Double

  public static func evaluate(progress rawProgress: Double, arcHeight: Double = 22) -> SendFlightMetrics {
    let p = min(max(rawProgress, 0), 1)
    if p <= 0 {
      return SendFlightMetrics(
        horizontalProgress: 0,
        verticalProgress: 0,
        arcOffsetY: 0,
        bubbleSurfaceOpacity: 0,
        bubbleSurfaceScale: 0.78,
        textScale: 0.98,
        liftShadowOpacity: 0
      )
    }
    if p >= 1 {
      return SendFlightMetrics(
        horizontalProgress: 1,
        verticalProgress: 1,
        arcOffsetY: 0,
        bubbleSurfaceOpacity: 1,
        bubbleSurfaceScale: 1,
        textScale: 1,
        liftShadowOpacity: 0
      )
    }

    // Readable three-beat pacing: horizontal glides smoothly (easeOutCubic), vertical lifts slightly
    // ahead with a gentle upward parabolic arc so the eye tracks launch -> mid-air wrap -> landing.
    let xProgress = Easing.easeOutCubic.evaluate(p)
    let yProgress = Easing.easeOutCubic.evaluate(min(1, p * 1.06))
    let arcOffsetY = -sin(.pi * p) * max(0, arcHeight)

    // Bubble shell blooms around the flying text after liftoff and settles with a subtle 3.5% bounce.
    let surfacePhase = min(max((p - 0.08) / 0.62, 0), 1)
    let surfaceOpacity = Easing.easeOutCubic.evaluate(surfacePhase)
    let surfaceScale = 0.78 + 0.22 * Easing.bumpy(overshoot: 1.035).evaluate(surfacePhase)
    let textScale = 0.98 + 0.02 * Easing.easeOutCubic.evaluate(p)

    // Mid-air elevation shadow peaks around 45% flight and settles completely flat at landing.
    let liftShadow = sin(.pi * p) * 0.22

    return SendFlightMetrics(
      horizontalProgress: xProgress,
      verticalProgress: yProgress,
      arcOffsetY: arcOffsetY,
      bubbleSurfaceOpacity: surfaceOpacity,
      bubbleSurfaceScale: surfaceScale,
      textScale: textScale,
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

/// Frame state for the 3-stage morphing quote flight into `ComposerQuoteBar`:
/// 1. Condense (`0.00...0.25`): selected excerpt smoothly condenses into a crisp wisteria dot.
/// 2. Flight (`0.25...0.72`): the dot glides along a damped arc toward the top edge of the composer.
/// 3. Expand (`0.72...1.00`): upon reaching the composer, the dot blooms horizontally into the quote bar with subtle damping overshoot.
public struct QuoteFlightMetrics: Sendable, Equatable {
  public enum Stage: Sendable, Equatable {
    case condense
    case flight
    case expand
  }

  public let stage: Stage
  public let horizontalProgress: Double
  public let verticalProgress: Double
  /// Vertical lift/arc offset in points (negative moves upward).
  public let arcOffsetY: Double
  /// Normalized width/height morph sizes in points.
  public let width: Double
  public let height: Double
  public let cornerRadius: Double
  /// `1` when rendered as the condensed wisteria dot, `0` when in light pill/bar surface.
  public let dotColorMix: Double
  /// Opacity of the initial selected excerpt ghost text while condensing.
  public let sourceTextOpacity: Double
  /// Opacity of the final quote bar content (bar + text) as it blooms in Stage 3.
  public let barContentOpacity: Double
  /// Overall overlay opacity (fades out cleanly during final handoff).
  public let opacity: Double
  public let shadowOpacity: Double

  public static func evaluate(
    progress rawProgress: Double,
    startWidth: Double = 140,
    startHeight: Double = 24,
    dotSize: Double = 12,
    targetWidth: Double = 360,
    targetHeight: Double = 34,
    arcLift: Double = 16
  ) -> QuoteFlightMetrics {
    let p = min(max(rawProgress, 0), 1)
    let t1 = 0.25 // End of Stage 1 (condense -> dot)
    let t2 = 0.72 // End of Stage 2 (dot flight -> composer contact)

    if p <= 0 {
      return QuoteFlightMetrics(
        stage: .condense,
        horizontalProgress: 0,
        verticalProgress: 0,
        arcOffsetY: 0,
        width: startWidth,
        height: startHeight,
        cornerRadius: 6,
        dotColorMix: 0,
        sourceTextOpacity: 1,
        barContentOpacity: 0,
        opacity: 0,
        shadowOpacity: 0
      )
    }
    if p >= 1 {
      return QuoteFlightMetrics(
        stage: .expand,
        horizontalProgress: 1,
        verticalProgress: 1,
        arcOffsetY: 0,
        width: targetWidth,
        height: targetHeight,
        cornerRadius: 8,
        dotColorMix: 0,
        sourceTextOpacity: 0,
        barContentOpacity: 1,
        opacity: 0,
        shadowOpacity: 0
      )
    }

    let lerp: (Double, Double, Double) -> Double = { a, b, t in a + (b - a) * t }

    let stage: Stage
    let xProgress: Double
    let yProgress: Double
    let arcOffsetY: Double
    let width: Double
    let height: Double
    let cornerRadius: Double
    let dotColorMix: Double
    let sourceTextOpacity: Double
    let barContentOpacity: Double
    let shadowOpacity: Double

    if p < t1 {
      // Stage 1: Condense selected text into a crisp wisteria dot
      stage = .condense
      let u = p / t1
      let condenseCurve = 0.45 * Easing.sineInOut.evaluate(u) + 0.55 * Easing.easeInCubic.evaluate(u)

      width = lerp(startWidth, dotSize, condenseCurve)
      height = lerp(startHeight, dotSize, condenseCurve)
      cornerRadius = lerp(6.0, dotSize * 0.5, condenseCurve)

      // Gentle pre-launch drift (0 -> 0.03) and slight upward gather
      let preDrift = 0.03 * Easing.easeInCubic.evaluate(u)
      xProgress = preDrift
      yProgress = preDrift
      arcOffsetY = -Easing.halfSine.evaluate(u) * (arcLift * 0.35)

      sourceTextOpacity = 1.0 - Easing.easeOutCubic.evaluate(min(1, u / 0.55))
      dotColorMix = Easing.easeOutCubic.evaluate(min(1, u * 1.25))
      barContentOpacity = 0
      shadowOpacity = 0.16 * Easing.easeOutCubic.evaluate(u)
    } else if p < t2 {
      // Stage 2: Smooth damped flight as a compact dot to the composer top edge
      stage = .flight
      let v = (p - t1) / (t2 - t1)
      let xCurve = Easing.sineInOut.evaluate(v)
      let yCurve = 0.62 * Easing.sineInOut.evaluate(v) + 0.38 * Easing.easeOutCubic.evaluate(v)

      xProgress = lerp(0.03, 0.96, xCurve)
      yProgress = lerp(0.03, 0.96, yCurve)

      // Smooth continuous arc from Stage 1 lift through mid-air back to 0 at contact
      let liftStart = arcLift * 0.35
      let midPeak = sin(.pi * v) * arcLift
      let carry = (1.0 - v) * liftStart
      arcOffsetY = -(carry + midPeak * 0.65)

      let pulse = 1.0 + 0.10 * sin(.pi * v)
      width = dotSize * pulse
      height = dotSize * pulse
      cornerRadius = width * 0.5

      sourceTextOpacity = 0
      dotColorMix = 1.0
      barContentOpacity = 0
      shadowOpacity = 0.16 + 0.12 * sin(.pi * v)
    } else {
      // Stage 3: Expand smoothly from the dot into the full-width quote bar upon touching composer
      stage = .expand
      let w = (p - t2) / (1.0 - t2)
      let settlePos = Easing.easeOutQuint.evaluate(w)
      xProgress = lerp(0.96, 1.0, settlePos)
      yProgress = lerp(0.96, 1.0, settlePos)
      arcOffsetY = 0

      // Width blooms with a subtle damped overshoot; height settles crisply
      let expandW = Easing.bumpy(overshoot: 1.018).evaluate(w)
      let expandH = Easing.easeOutQuint.evaluate(min(1, w * 1.15))
      width = max(dotSize, lerp(dotSize, targetWidth, expandW))
      height = max(dotSize, lerp(dotSize, targetHeight, expandH))
      cornerRadius = lerp(dotSize * 0.5, 8.0, Easing.easeOutCubic.evaluate(w))

      sourceTextOpacity = 0
      dotColorMix = 1.0 - Easing.easeOutCubic.evaluate(min(1, w / 0.60))
      barContentOpacity = Easing.easeOutCubic.evaluate(max(0, (w - 0.18) / 0.55))
      shadowOpacity = 0.16 * (1.0 - Easing.easeOutCubic.evaluate(w))
    }

    let fadeIn = Easing.easeOutCubic.evaluate(min(1, p / 0.05))
    let fadeOut = p > 0.93 ? 1.0 - Easing.easeOutCubic.evaluate((p - 0.93) / 0.07) : 1.0
    let opacity = fadeIn * fadeOut

    return QuoteFlightMetrics(
      stage: stage,
      horizontalProgress: xProgress,
      verticalProgress: yProgress,
      arcOffsetY: arcOffsetY,
      width: width,
      height: height,
      cornerRadius: cornerRadius,
      dotColorMix: dotColorMix,
      sourceTextOpacity: sourceTextOpacity,
      barContentOpacity: barContentOpacity,
      opacity: opacity,
      shadowOpacity: shadowOpacity
    )
  }
}

/// Frame state for single-clock modal `Sheet` presentation with depth-of-field backdrop and subtle bounce.
public struct SheetMetrics: Sendable, Equatable {
  public let veilOpacity: Double
  public let cardScale: Double
  public let cardOffsetY: Double
  public let cardOpacity: Double
  public let shadowOpacity: Double

  public static func evaluate(progress rawProgress: Double) -> SheetMetrics {
    let p = min(max(rawProgress, 0), 1)
    if p <= 0 {
      return SheetMetrics(
        veilOpacity: 0,
        cardScale: 0.93,
        cardOffsetY: 10,
        cardOpacity: 0,
        shadowOpacity: 0
      )
    }
    if p >= 1 {
      return SheetMetrics(
        veilOpacity: 0.14,
        cardScale: 1,
        cardOffsetY: 0,
        cardOpacity: 1,
        shadowOpacity: 1
      )
    }

    let veil = 0.14 * Easing.easeOutCubic.evaluate(p)
    let scale = 0.93 + 0.07 * Easing.bumpy(overshoot: 1.02).evaluate(p)
    let offsetY = 10.0 * (1.0 - Easing.easeOutQuint.evaluate(p))
    let opacity = Easing.easeOutCubic.evaluate(min(1, p * 1.8))
    let shadow = Easing.easeOutCubic.evaluate(max(0, (p - 0.1) / 0.9))

    return SheetMetrics(
      veilOpacity: veil,
      cardScale: scale,
      cardOffsetY: offsetY,
      cardOpacity: opacity,
      shadowOpacity: shadow
    )
  }
}
