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

/// Frame state for the 3-stage tactile morphing quote flight into `ComposerQuoteBar`:
/// 1. Pluck & Condense (`0.00...0.28`): lifts off the transcript with a crisp pluck anticipation and
///    gathers into a Wivyn wisteria quote emblem orb while leaving a soft pluck ring behind.
/// 2. Glide & Dive (`0.28...0.69`): accelerates along a gravity-weighted arc with teardrop stretch and
///    comet trail toward the top of the composer.
/// 3. Impact & Bloom (`0.69...1.00`): squashes briefly on contact with a downward impact dip and halo
///    ripple, then blooms horizontally into the full quote bar with subtle damping overshoot.
public struct QuoteFlightMetrics: Sendable, Equatable {
  public enum Stage: Sendable, Equatable {
    case condense
    case flight
    case expand
  }

  public let stage: Stage
  public let horizontalProgress: Double
  public let verticalProgress: Double
  /// Vertical lift/arc/impact offset in points (negative = upward pluck/arc, positive = downward impact dip).
  public let arcOffsetY: Double
  /// Morphing shell dimensions and corner radius in points.
  public let width: Double
  public let height: Double
  public let cornerRadius: Double
  /// Subtle rotation angle in radians during pluck condensation and flight.
  public let rotationRadians: Double
  /// `1` when rendered as the condensed wisteria quote orb, `0` when in light pill/bar surface.
  public let dotColorMix: Double
  /// Opacity of the initial selected excerpt ghost text while lifting/condensing.
  public let sourceTextOpacity: Double
  /// Opacity & scale of the custom white `❝` quote emblem centered inside the orb.
  public let emblemOpacity: Double
  public let emblemScale: Double
  /// Opacity of the final quote bar content (bar + text) as it blooms in Stage 3.
  public let barContentOpacity: Double
  /// Comet stardust trail intensity during Stage 2 flight (`0...1`).
  public let trailOpacity: Double
  /// Normalized progress (`0...1`) of the origin pluck ripple ring.
  public let pluckRippleProgress: Double
  /// Normalized progress (`0...1`) of the composer impact ripple halo.
  public let impactRippleProgress: Double
  /// Overall overlay opacity (fades out cleanly during final handoff).
  public let opacity: Double
  public let shadowOpacity: Double

  public static func evaluate(
    progress rawProgress: Double,
    startWidth: Double = 140,
    startHeight: Double = 24,
    dotSize: Double = 22,
    targetWidth: Double = 360,
    targetHeight: Double = 30,
    arcLift: Double = 18
  ) -> QuoteFlightMetrics {
    let p = min(max(rawProgress, 0), 1)
    let t1 = 0.28 // End of Stage 1 (pluck lift + condense into emblem orb)
    let t2 = 0.69 // End of Stage 2 (gravity-accelerated dive -> composer impact)

    if p <= 0 {
      return QuoteFlightMetrics(
        stage: .condense,
        horizontalProgress: 0,
        verticalProgress: 0,
        arcOffsetY: 0,
        width: startWidth,
        height: startHeight,
        cornerRadius: 6,
        rotationRadians: 0,
        dotColorMix: 0,
        sourceTextOpacity: 1,
        emblemOpacity: 0,
        emblemScale: 0.45,
        barContentOpacity: 0,
        trailOpacity: 0,
        pluckRippleProgress: 0,
        impactRippleProgress: 0,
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
        rotationRadians: 0,
        dotColorMix: 0,
        sourceTextOpacity: 0,
        emblemOpacity: 0,
        emblemScale: 0.6,
        barContentOpacity: 1,
        trailOpacity: 0,
        pluckRippleProgress: 1,
        impactRippleProgress: 1,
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
    let rotationRadians: Double
    let dotColorMix: Double
    let sourceTextOpacity: Double
    let emblemOpacity: Double
    let emblemScale: Double
    let barContentOpacity: Double
    let trailOpacity: Double
    let shadowOpacity: Double

    let pluckRippleProgress = min(max(p / 0.24, 0), 1)
    let impactRippleProgress = p >= t2 ? min(max((p - t2) / 0.27, 0), 1) : 0

    if p < t1 {
      // Stage 1: Tactile pluck off the transcript (0..0.32), then brisk condense into the quote orb (0.32..1)
      stage = .condense
      let u = p / t1
      let liftSplit = 0.32

      if u < liftSplit {
        let lu = u / liftSplit
        let liftEase = Easing.easeOutCubic.evaluate(lu)
        // Brief anticipation swell + crisp upward pluck off the page
        width = startWidth * (1.0 + 0.045 * liftEase)
        height = startHeight * (1.0 + 0.14 * liftEase)
        cornerRadius = lerp(6.0, 9.0, liftEase)
        arcOffsetY = -10.5 * liftEase
        rotationRadians = -0.025 * liftEase
        xProgress = 0
        yProgress = 0
        sourceTextOpacity = 1.0 - 0.25 * liftEase
        dotColorMix = 0.18 * liftEase
        emblemOpacity = 0
        emblemScale = 0.45
        shadowOpacity = 0.24 * liftEase
      } else {
        let cu = (u - liftSplit) / (1.0 - liftSplit)
        let condenseCurve = 0.35 * Easing.sineInOut.evaluate(cu) + 0.65 * Easing.easeInCubic.evaluate(cu)
        let liftedW = startWidth * 1.045
        let liftedH = startHeight * 1.14
        width = lerp(liftedW, dotSize, condenseCurve)
        height = lerp(liftedH, dotSize, condenseCurve)
        cornerRadius = lerp(9.0, dotSize * 0.5, condenseCurve)

        // Slight additional peak before smoothly transitioning into the flight arc
        arcOffsetY = -10.5 - sin(.pi * cu) * 3.5
        rotationRadians = -0.025 * (1.0 - cu) - sin(.pi * cu) * 0.16

        let preDrift = 0.04 * Easing.easeInCubic.evaluate(cu)
        xProgress = preDrift
        yProgress = preDrift

        sourceTextOpacity = max(0, 0.75 * (1.0 - Easing.easeOutCubic.evaluate(min(1, cu / 0.52))))
        dotColorMix = lerp(0.18, 1.0, Easing.easeOutCubic.evaluate(min(1, cu * 1.15)))
        let embProgress = max(0, (cu - 0.36) / 0.64)
        emblemOpacity = Easing.easeOutCubic.evaluate(embProgress)
        emblemScale = lerp(0.45, 1.0, Easing.bumpy(overshoot: 1.10).evaluate(embProgress))
        shadowOpacity = 0.24
      }
      barContentOpacity = 0
      trailOpacity = 0
    } else if p < t2 {
      // Stage 2: Smooth glide turning into a gravity-weighted dive so contact feels impactful
      stage = .flight
      let v = (p - t1) / (t2 - t1)
      let xCurve = Easing.sineInOut.evaluate(v)
      // Weighted toward easeInCubic on Y so the orb picks up clear downward momentum into the composer
      let yCurve = 0.42 * Easing.sineInOut.evaluate(v) + 0.58 * Easing.easeInCubic.evaluate(v)

      xProgress = lerp(0.04, 0.99, xCurve)
      yProgress = lerp(0.04, 1.00, yCurve)

      // Smoothly taper from the Stage 1 lift (-10.5) through an airy mid-arc down to 0 right at impact
      let carry = (1.0 - v) * 10.5
      let midArc = sin(.pi * v) * (arcLift * 0.55)
      arcOffsetY = -(carry + midArc)

      // Velocity-responsive teardrop stretch during the dive
      let speedFactor = sin(.pi * min(1, v * 0.88 + 0.12))
      width = dotSize * (1.0 - 0.11 * speedFactor)
      height = dotSize * (1.0 + 0.17 * speedFactor)
      cornerRadius = min(width, height) * 0.5
      rotationRadians = sin(.pi * v) * 0.08

      sourceTextOpacity = 0
      dotColorMix = 1.0
      emblemOpacity = 1.0
      emblemScale = 1.0
      barContentOpacity = 0
      trailOpacity = sin(.pi * v)
      shadowOpacity = 0.24 + 0.08 * sin(.pi * v)
    } else {
      // Stage 3: Impact squash & downward dip against composer edge, then energetic horizontal bloom
      stage = .expand
      let w = (p - t2) / (1.0 - t2)
      let squashEnd = 0.22

      xProgress = lerp(0.99, 1.0, Easing.easeOutQuint.evaluate(min(1, w * 2.5)))
      yProgress = 1.0

      // Downward impact dip (+4.5pt) right on touch, rebounding crisply back to 0
      if w < 0.48 {
        let dipU = w / 0.48
        arcOffsetY = sin(.pi * dipU) * 4.5
      } else {
        arcOffsetY = 0
      }

      if w < squashEnd {
        let su = w / squashEnd
        let squashEase = Easing.easeOutCubic.evaluate(su)
        // Squashes flat vertically while bursting outward horizontally on contact
        width = lerp(dotSize * 0.92, max(dotSize * 2.8, targetWidth * 0.26), squashEase)
        height = lerp(dotSize * 1.12, 13.0, squashEase)
        cornerRadius = min(height * 0.5, 8.0)
        dotColorMix = lerp(1.0, 0.72, squashEase)
        emblemOpacity = 1.0 - squashEase
        emblemScale = lerp(1.0, 0.55, squashEase)
        barContentOpacity = 0
        shadowOpacity = lerp(0.24, 0.10, squashEase)
      } else {
        let bu = (w - squashEnd) / (1.0 - squashEnd)
        let startW = max(dotSize * 2.8, targetWidth * 0.26)
        let expandW = Easing.bumpy(overshoot: 1.022).evaluate(bu)
        let expandH = Easing.bumpy(overshoot: 1.04).evaluate(min(1, bu * 1.12))
        width = max(dotSize, lerp(startW, targetWidth, expandW))
        height = max(13.0, lerp(13.0, targetHeight, expandH))
        cornerRadius = lerp(6.5, 8.0, Easing.easeOutCubic.evaluate(bu))
        dotColorMix = max(0, 0.72 * (1.0 - Easing.easeOutCubic.evaluate(min(1, bu / 0.55))))
        emblemOpacity = 0
        emblemScale = 0.55
        barContentOpacity = Easing.easeOutCubic.evaluate(max(0, (bu - 0.14) / 0.52))
        shadowOpacity = 0.10 * (1.0 - Easing.easeOutCubic.evaluate(bu))
      }

      rotationRadians = 0
      sourceTextOpacity = 0
      trailOpacity = 0
    }

    let fadeIn = Easing.easeOutCubic.evaluate(min(1, p / 0.04))
    let fadeOut = p > 0.94 ? 1.0 - Easing.easeOutCubic.evaluate((p - 0.94) / 0.06) : 1.0
    let opacity = fadeIn * fadeOut

    return QuoteFlightMetrics(
      stage: stage,
      horizontalProgress: xProgress,
      verticalProgress: yProgress,
      arcOffsetY: arcOffsetY,
      width: width,
      height: height,
      cornerRadius: cornerRadius,
      rotationRadians: rotationRadians,
      dotColorMix: dotColorMix,
      sourceTextOpacity: sourceTextOpacity,
      emblemOpacity: emblemOpacity,
      emblemScale: emblemScale,
      barContentOpacity: barContentOpacity,
      trailOpacity: trailOpacity,
      pluckRippleProgress: pluckRippleProgress,
      impactRippleProgress: impactRippleProgress,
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
