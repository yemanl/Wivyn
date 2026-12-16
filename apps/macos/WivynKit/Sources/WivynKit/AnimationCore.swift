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

/// Frame state for Wivyn's 3-stage mirror sending flight (`SendFlight v3`):
/// 1. Condense (`0.00...0.24`): seamless frame-0 pickup from the composer input rect -> liquid inward
///    condensation into a faceted Wivyn wisteria arrow orb (`↑`).
/// 2. Ascent (`0.24...0.64`): high-momentum upward arc with teardrop velocity stretch and a 5-mote
///    silky stardust ribbon trail.
/// 3. Bloom (`0.64...1.00`): gentle top contact overshoot + dual-ring petal bloom halo expanding smoothly
///    into the destination bubble with exact final border & fill for zero-flicker 1-frame handoff.
public struct SendFlightMetrics: Sendable, Equatable {
  public enum Stage: Sendable, Equatable {
    case condense
    case flight
    case bloom
  }

  public let stage: Stage
  public let horizontalProgress: Double
  public let verticalProgress: Double
  /// Vertical anticipation/arc/overshoot offset in points (negative moves upward on screen).
  public let arcOffsetY: Double
  /// Morphing shell dimensions and corner radius in points.
  public let width: Double
  public let height: Double
  public let cornerRadius: Double
  /// Subtle refined tilt angle in radians.
  public let rotationRadians: Double
  /// Alpha of the initial soft bubble tint as it fades in from transparent on frame 0 (`0...1`).
  public let startSurfaceAlpha: Double
  /// Mix ratio toward the condensed wisteria jewel orb (`0 = soft bubble`, `1 = wisteria orb`).
  public let orbColorMix: Double
  /// Shell stroke width in points (transitions smoothly to exact `0.5pt` final bubble border).
  public let borderWidth: Double
  /// Opacity of the initial composer text snapshot while condensing.
  public let sourceTextOpacity: Double
  /// Opacity & scale of the white upward-arrow orb emblem.
  public let emblemOpacity: Double
  public let emblemScale: Double
  /// Opacity & breathing scale of the final bubble content snapshot.
  public let bubbleContentOpacity: Double
  public let bubbleContentScale: Double
  /// 5-mote stardust ribbon trail strength during Stage 2 ascent (`0...1`).
  public let trailOpacity: Double
  /// Normalized progress (`0...1`) of the departure mist ring in the composer.
  public let launchRingProgress: Double
  /// Normalized progress (`0...1`) of the inner and outer destination bloom rings.
  public let innerBloomProgress: Double
  public let outerBloomProgress: Double
  public let liftShadowOpacity: Double

  public static func evaluate(
    progress rawProgress: Double,
    startWidth: Double = 240,
    startHeight: Double = 24,
    dotSize: Double = 24,
    targetWidth: Double = 260,
    targetHeight: Double = 36,
    targetCornerRadius: Double = 12,
    arcHeight: Double = 14
  ) -> SendFlightMetrics {
    let p = min(max(rawProgress, 0), 1)
    let t1 = 0.24 // End of Stage 1 (liquid condense into jewel orb)
    let t2 = 0.64 // End of Stage 2 (silk-trail arc launch to landing)

    if p <= 0 {
      return SendFlightMetrics(
        stage: .condense,
        horizontalProgress: 0,
        verticalProgress: 0,
        arcOffsetY: 0,
        width: startWidth,
        height: startHeight,
        cornerRadius: 6,
        rotationRadians: 0,
        startSurfaceAlpha: 0,
        orbColorMix: 0,
        borderWidth: 0,
        sourceTextOpacity: 1,
        emblemOpacity: 0,
        emblemScale: 0.5,
        bubbleContentOpacity: 0,
        bubbleContentScale: 0.94,
        trailOpacity: 0,
        launchRingProgress: 0,
        innerBloomProgress: 0,
        outerBloomProgress: 0,
        liftShadowOpacity: 0
      )
    }
    if p >= 1 {
      return SendFlightMetrics(
        stage: .bloom,
        horizontalProgress: 1,
        verticalProgress: 1,
        arcOffsetY: 0,
        width: targetWidth,
        height: targetHeight,
        cornerRadius: targetCornerRadius,
        rotationRadians: 0,
        startSurfaceAlpha: 1,
        orbColorMix: 0,
        borderWidth: 0.5,
        sourceTextOpacity: 0,
        emblemOpacity: 0,
        emblemScale: 0.6,
        bubbleContentOpacity: 1,
        bubbleContentScale: 1,
        trailOpacity: 0,
        launchRingProgress: 1,
        innerBloomProgress: 1,
        outerBloomProgress: 1,
        liftShadowOpacity: 0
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
    let startSurfaceAlpha: Double
    let orbColorMix: Double
    let borderWidth: Double
    let sourceTextOpacity: Double
    let emblemOpacity: Double
    let emblemScale: Double
    let bubbleContentOpacity: Double
    let bubbleContentScale: Double
    let trailOpacity: Double
    let liftShadowOpacity: Double

    let launchRingProgress = min(max(p / 0.24, 0), 1)
    let innerBloomProgress = p >= t2 ? min(max((p - t2) / 0.28, 0), 1) : 0
    let outerBloomProgress = p >= t2 ? min(max((p - t2) / 0.34, 0), 1) : 0

    if p < t1 {
      stage = .condense
      let u = p / t1
      let tintIn = Easing.easeOutCubic.evaluate(min(1, u / 0.25))
      if u < 0.22 {
        let lu = u / 0.22
        let ease = Easing.easeOutCubic.evaluate(lu)
        width = startWidth * (1.0 - 0.04 * ease)
        height = startHeight + 3.0 * ease
        cornerRadius = lerp(6.0, 11.0, ease)
        arcOffsetY = 2.0 * ease
        rotationRadians = 0
        xProgress = 0
        yProgress = 0
        startSurfaceAlpha = tintIn
        orbColorMix = 0
        borderWidth = 0
        sourceTextOpacity = 1.0 - 0.18 * ease
        emblemOpacity = 0
        emblemScale = 0.5
        liftShadowOpacity = 0.16 * ease
      } else {
        let cu = (u - 0.22) / 0.78
        let wCondense = 0.25 * Easing.sineInOut.evaluate(cu) + 0.75 * Easing.easeInCubic.evaluate(cu)
        let hCondense = Easing.sineInOut.evaluate(cu)
        width = lerp(startWidth * 0.96, dotSize, wCondense)
        height = lerp(startHeight + 3.0, dotSize, hCondense)
        cornerRadius = lerp(11.0, dotSize * 0.5, wCondense)
        arcOffsetY = lerp(2.0, -7.0, Easing.easeOutCubic.evaluate(cu))
        rotationRadians = sin(.pi * cu) * 0.038
        let pre = 0.035 * Easing.easeInCubic.evaluate(cu)
        xProgress = pre
        yProgress = pre
        startSurfaceAlpha = 1
        orbColorMix = Easing.easeOutCubic.evaluate(min(1, cu * 1.12))
        borderWidth = 0.65 * orbColorMix
        sourceTextOpacity = max(0, 0.82 * (1.0 - Easing.easeOutCubic.evaluate(min(1, cu / 0.44))))
        let ep = max(0, (cu - 0.30) / 0.70)
        emblemOpacity = Easing.easeOutCubic.evaluate(ep)
        emblemScale = lerp(0.50, 1.0, Easing.bumpy(overshoot: 1.08).evaluate(ep))
        liftShadowOpacity = lerp(0.16, 0.24, cu)
      }
      bubbleContentOpacity = 0
      bubbleContentScale = 0.94
      trailOpacity = 0
    } else if p < t2 {
      stage = .flight
      let v = (p - t1) / (t2 - t1)
      let xCurve = Easing.sineInOut.evaluate(v)
      let yCurve = 0.36 * Easing.sineInOut.evaluate(v) + 0.64 * Easing.easeOutCubic.evaluate(v)
      xProgress = lerp(0.035, 0.995, xCurve)
      yProgress = lerp(0.035, 1.00, yCurve)
      arcOffsetY = -((1.0 - v) * 7.0 + sin(.pi * v) * max(0, arcHeight))

      let speed = sin(.pi * min(1, v * 0.90 + 0.10))
      width = dotSize * (1.0 - 0.11 * speed)
      height = dotSize * (1.0 + 0.15 * speed)
      cornerRadius = min(width, height) * 0.5
      rotationRadians = -sin(.pi * v) * 0.055
      startSurfaceAlpha = 1
      orbColorMix = 1.0
      borderWidth = 0.65
      sourceTextOpacity = 0
      emblemOpacity = 1.0
      emblemScale = 1.0
      bubbleContentOpacity = 0
      bubbleContentScale = 0.94
      trailOpacity = sin(.pi * v)
      liftShadowOpacity = 0.24 + 0.08 * sin(.pi * v)
    } else {
      stage = .bloom
      let bw = (p - t2) / (1.0 - t2)
      xProgress = lerp(0.995, 1.0, Easing.easeOutQuint.evaluate(min(1, bw * 2.8)))
      yProgress = 1.0
      arcOffsetY = bw < 0.44 ? -sin(.pi * (bw / 0.44)) * 3.8 : 0
      rotationRadians = 0
      startSurfaceAlpha = 1

      let squashEnd = 0.18
      let midH = max(18.0, min(targetHeight * 0.56, 36.0))
      if bw < squashEnd {
        let su = bw / squashEnd
        let se = Easing.easeOutCubic.evaluate(su)
        width = lerp(dotSize * 0.92, max(dotSize * 2.4, targetWidth * 0.26), se)
        height = lerp(dotSize * 1.08, midH, se)
        cornerRadius = min(height * 0.5, targetCornerRadius)
        orbColorMix = lerp(1.0, 0.65, se)
        borderWidth = lerp(0.65, 0.55, se)
        emblemOpacity = 1.0 - se
        emblemScale = lerp(1.0, 0.60, se)
        bubbleContentOpacity = 0
        bubbleContentScale = 0.94
        liftShadowOpacity = lerp(0.24, 0.08, se)
      } else {
        let bu = (bw - squashEnd) / (1.0 - squashEnd)
        let startW = max(dotSize * 2.4, targetWidth * 0.26)
        let expW = Easing.bumpy(overshoot: 1.020).evaluate(bu)
        let expH = Easing.easeOutQuint.evaluate(min(1, bu * 1.12))
        width = max(dotSize, lerp(startW, targetWidth, expW))
        height = max(midH, lerp(midH, targetHeight, expH))
        cornerRadius = lerp(min(midH * 0.5, targetCornerRadius), targetCornerRadius, Easing.easeOutCubic.evaluate(bu))
        orbColorMix = max(0, 0.65 * (1.0 - Easing.easeOutCubic.evaluate(min(1, bu / 0.52))))
        borderWidth = lerp(0.55, 0.50, Easing.easeOutCubic.evaluate(min(1, bu / 0.6)))
        emblemOpacity = 0
        emblemScale = 0.60

        let txtEase = Easing.easeOutCubic.evaluate(max(0, (bu - 0.10) / 0.52))
        bubbleContentOpacity = txtEase
        bubbleContentScale = lerp(0.95, 1.0, txtEase)
        liftShadowOpacity = 0.08 * (1.0 - Easing.easeOutCubic.evaluate(bu))
      }
      sourceTextOpacity = 0
      trailOpacity = 0
    }

    return SendFlightMetrics(
      stage: stage,
      horizontalProgress: xProgress,
      verticalProgress: yProgress,
      arcOffsetY: arcOffsetY,
      width: width,
      height: height,
      cornerRadius: cornerRadius,
      rotationRadians: rotationRadians,
      startSurfaceAlpha: startSurfaceAlpha,
      orbColorMix: orbColorMix,
      borderWidth: borderWidth,
      sourceTextOpacity: sourceTextOpacity,
      emblemOpacity: emblemOpacity,
      emblemScale: emblemScale,
      bubbleContentOpacity: bubbleContentOpacity,
      bubbleContentScale: bubbleContentScale,
      trailOpacity: trailOpacity,
      launchRingProgress: launchRingProgress,
      innerBloomProgress: innerBloomProgress,
      outerBloomProgress: outerBloomProgress,
      liftShadowOpacity: liftShadowOpacity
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

/// Exact analytical critically damped spring (`x'' + 2ω x' + ω²(x - target) = 0`) matching SwiftUI's
/// `.spring(duration: d, bounce: 0)` (`ω = 2π / d`).
///
/// Stepping analytically makes trajectories identical across 60Hz, 120Hz and 160Hz displays, symmetric between
/// expand and collapse, and continuous in both position and velocity across mid-flight reversals.
public struct CriticallyDampedSpring: Sendable, Equatable {
  public private(set) var value: Double
  public private(set) var velocity: Double
  public private(set) var target: Double
  public private(set) var omega: Double
  public private(set) var isAnimating: Bool

  public init(_ initial: Double = 0, duration: Double = 0.30) {
    self.value = initial
    self.velocity = 0
    self.target = initial
    self.omega = (2.0 * .pi) / max(0.05, duration)
    self.isAnimating = false
  }

  public mutating func snap(to newValue: Double) {
    value = newValue
    target = newValue
    velocity = 0
    isAnimating = false
  }

  public mutating func setTarget(
    _ newTarget: Double,
    duration: Double,
    epsilonPosition: Double = 0.25,
    epsilonVelocity: Double = 2.0
  ) {
    omega = (2.0 * .pi) / max(0.05, duration)
    target = newTarget
    if abs(target - value) <= epsilonPosition && abs(velocity) <= epsilonVelocity {
      value = target
      velocity = 0
      isAnimating = false
    } else {
      isAnimating = true
    }
  }

  /// Advances the spring by `dt` seconds. Returns `true` while still in motion, `false` once settled.
  @discardableResult
  public mutating func step(
    dt rawDt: Double,
    clampingToLowerBound lowerBound: Double? = nil,
    epsilonPosition: Double = 0.25,
    epsilonVelocity: Double = 2.0
  ) -> Bool {
    guard isAnimating else { return false }
    let dt = max(0, rawDt)
    if dt == 0 { return true }

    let x0 = value - target
    let v0 = velocity
    let w = omega
    let e = exp(-w * dt)
    let c1 = x0
    let c2 = v0 + w * x0
    let nextX = (c1 + c2 * dt) * e
    let nextV = (c2 - w * (c1 + c2 * dt)) * e
    let rawNext = target + nextX
    let nextValue = lowerBound.map { max($0, rawNext) } ?? rawNext

    if abs(nextValue - target) < epsilonPosition && abs(nextV) < epsilonVelocity {
      value = target
      velocity = 0
      isAnimating = false
      return false
    }

    value = nextValue
    velocity = nextV
    return true
  }
}
