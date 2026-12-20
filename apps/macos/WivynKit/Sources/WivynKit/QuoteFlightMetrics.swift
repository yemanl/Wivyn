import Foundation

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
