import XCTest
@testable import WivynKit

final class AnimationCoreTests: XCTestCase {
  func testEasingEndpointsAndMonotonicity() {
    let monotonicCurves: [Easing] = [
      .linear,
      .sineInOut,
      .halfSine,
      .easeInCubic,
      .easeOutCubic,
      .easeInCirc,
      .easeOutCirc,
      .easeInQuint,
      .easeOutQuint,
    ]

    for curve in monotonicCurves {
      XCTAssertEqual(curve.evaluate(-0.2), 0, accuracy: 1e-9)
      XCTAssertEqual(curve.evaluate(0), 0, accuracy: 1e-9)
      XCTAssertEqual(curve.evaluate(1), 1, accuracy: 1e-9)
      XCTAssertEqual(curve.evaluate(1.5), 1, accuracy: 1e-9)

      var previous = 0.0
      for step in 1...20 {
        let t = Double(step) / 20.0
        let value = curve.evaluate(t)
        XCTAssertGreaterThanOrEqual(value, previous - 1e-9, "Curve \(curve) should be monotonic at t=\(t)")
        previous = value
      }
    }
  }

  func testOvershootCurvesExceedOneMidFlightAndSettleAtOne() {
    let overshootCurves: [Easing] = [.easeOutBack, .bumpy(overshoot: 1.12)]
    for curve in overshootCurves {
      XCTAssertEqual(curve.evaluate(0), 0, accuracy: 1e-9)
      XCTAssertEqual(curve.evaluate(1), 1, accuracy: 1e-9)

      let samples = (1..<20).map { curve.evaluate(Double($0) / 20.0) }
      XCTAssertTrue(samples.contains { $0 > 1.0 }, "Curve \(curve) should overshoot past 1.0")
    }
  }

  func testAnimatedValueInterruptionReversesContinuouslyWithoutJump() {
    var value = AnimatedValue(0)
    value.animate(to: 1, duration: 0.4, easing: .linear, at: 10.0, proportionalSpan: 1.0)
    XCTAssertTrue(value.isAnimating)

    // Advance halfway to 0.5
    XCTAssertTrue(value.advance(to: 10.2))
    XCTAssertEqual(value.current, 0.5, accuracy: 1e-6)

    // Reverse mid-flight back to 0: starts from 0.5 and scales duration proportionally to 0.2s
    value.animate(to: 0, duration: 0.4, easing: .linear, at: 10.2, proportionalSpan: 1.0)
    XCTAssertEqual(value.from, 0.5, accuracy: 1e-6)
    XCTAssertEqual(value.current, 0.5, accuracy: 1e-6)
    XCTAssertEqual(value.duration, 0.2, accuracy: 1e-6)

    // Halfway through reversal -> 0.25
    XCTAssertTrue(value.advance(to: 10.3))
    XCTAssertEqual(value.current, 0.25, accuracy: 1e-6)

    // Completed at 10.4 -> 0
    XCTAssertFalse(value.advance(to: 10.4))
    XCTAssertEqual(value.current, 0, accuracy: 1e-6)
    XCTAssertFalse(value.isAnimating)
  }

  func testAnimatedValueSnapImmediatelySettles() {
    var value = AnimatedValue(0)
    value.animate(to: 1, duration: 0.5, easing: .easeOutQuint, at: 0)
    XCTAssertTrue(value.isAnimating)

    value.snap(to: 1)
    XCTAssertFalse(value.isAnimating)
    XCTAssertEqual(value.current, 1, accuracy: 1e-9)
    XCTAssertEqual(value.target, 1, accuracy: 1e-9)
  }

  func testAnchoredPanelMetricsEndpointsAndWidthLead() {
    let hidden = AnchoredPanelMetrics.evaluate(progress: 0)
    XCTAssertEqual(hidden.opacity, 0, accuracy: 1e-9)
    XCTAssertEqual(hidden.shadowOpacity, 0, accuracy: 1e-9)

    let mid = AnchoredPanelMetrics.evaluate(progress: 0.35)
    XCTAssertGreaterThan(mid.scaleX, mid.scaleY, "Width should expand ahead of height like Telegram PanelAnimation")
    XCTAssertGreaterThan(mid.opacity, mid.shadowOpacity)

    let settled = AnchoredPanelMetrics.evaluate(progress: 1)
    XCTAssertEqual(settled.scaleX, 1, accuracy: 1e-9)
    XCTAssertEqual(settled.scaleY, 1, accuracy: 1e-9)
    XCTAssertEqual(settled.opacity, 1, accuracy: 1e-9)
    XCTAssertEqual(settled.shadowOpacity, 1, accuracy: 1e-9)
    XCTAssertEqual(settled.contentOffsetY, 0, accuracy: 1e-9)
  }

  func testSendFlightMetricsLiftoffMidAirAndLanding() {
    let start = SendFlightMetrics.evaluate(progress: 0)
    XCTAssertEqual(start.stage, .condense)
    XCTAssertEqual(start.horizontalProgress, 0, accuracy: 1e-9)
    XCTAssertEqual(start.verticalProgress, 0, accuracy: 1e-9)
    XCTAssertEqual(start.arcOffsetY, 0, accuracy: 1e-9)
    XCTAssertEqual(start.startSurfaceAlpha, 0, accuracy: 1e-9)
    XCTAssertEqual(start.sourceTextOpacity, 1, accuracy: 1e-9)
    XCTAssertEqual(start.liftShadowOpacity, 0, accuracy: 1e-9)

    // Stage 2: faceted wisteria arrow orb flying mid-air with ribbon trail
    let mid = SendFlightMetrics.evaluate(progress: 0.44)
    XCTAssertEqual(mid.stage, .flight)
    XCTAssertLessThan(mid.arcOffsetY, -10, "Mid-flight should lift upward along a visible parabolic arc")
    XCTAssertEqual(mid.orbColorMix, 1, accuracy: 1e-6)
    XCTAssertEqual(mid.emblemOpacity, 1, accuracy: 1e-6)
    XCTAssertGreaterThan(mid.trailOpacity, 0.5)
    XCTAssertGreaterThan(mid.liftShadowOpacity, 0.20)
    XCTAssertLessThan(mid.width, 28)

    // Stage 3: petal bloom at destination
    let bloom = SendFlightMetrics.evaluate(progress: 0.84)
    XCTAssertEqual(bloom.stage, .bloom)
    XCTAssertGreaterThan(bloom.width, 180)
    XCTAssertGreaterThan(bloom.bubbleContentOpacity, 0.3)
    XCTAssertGreaterThan(bloom.innerBloomProgress, 0.5)

    let end = SendFlightMetrics.evaluate(progress: 1)
    XCTAssertEqual(end.horizontalProgress, 1, accuracy: 1e-9)
    XCTAssertEqual(end.verticalProgress, 1, accuracy: 1e-9)
    XCTAssertEqual(end.arcOffsetY, 0, accuracy: 1e-9)
    XCTAssertEqual(end.orbColorMix, 0, accuracy: 1e-9)
    XCTAssertEqual(end.borderWidth, 0.5, accuracy: 1e-9)
    XCTAssertEqual(end.bubbleContentOpacity, 1, accuracy: 1e-9)
    XCTAssertEqual(end.bubbleContentScale, 1, accuracy: 1e-9)
    XCTAssertEqual(end.liftShadowOpacity, 0, accuracy: 1e-9)
  }

  func testScrollEdgeMetricsClampsAndFadesSmoothly() {
    let atRest = ScrollEdgeMetrics.evaluate(distanceFromTop: 0, distanceFromBottom: 0)
    XCTAssertEqual(atRest.topOpacity, 0, accuracy: 1e-9)
    XCTAssertEqual(atRest.bottomOpacity, 0, accuracy: 1e-9)

    let scrolledMid = ScrollEdgeMetrics.evaluate(distanceFromTop: 12, distanceFromBottom: 40)
    XCTAssertGreaterThan(scrolledMid.topOpacity, 0.5)
    XCTAssertLessThan(scrolledMid.topOpacity, 1)
    XCTAssertEqual(scrolledMid.bottomOpacity, 1, accuracy: 1e-9)
  }

  func testQuoteFlightMetricsArcAndHandoff() {
    let start = QuoteFlightMetrics.evaluate(progress: 0)
    XCTAssertEqual(start.stage, .condense)
    XCTAssertEqual(start.opacity, 0, accuracy: 1e-9)
    XCTAssertEqual(start.arcOffsetY, 0, accuracy: 1e-9)
    XCTAssertGreaterThan(start.width, 100)

    // Stage 1 pluck anticipation: lifts upward and swells slightly off the transcript
    let pluck = QuoteFlightMetrics.evaluate(progress: 0.08)
    XCTAssertEqual(pluck.stage, .condense)
    XCTAssertLessThan(pluck.arcOffsetY, -7, "Pluck anticipation should lift excerpt upward off the page")
    XCTAssertGreaterThan(pluck.width, 140, "Pluck anticipation should swell slightly before condensing")
    XCTAssertGreaterThan(pluck.pluckRippleProgress, 0.2)

    // Stage 2: compact custom wisteria quote orb flying mid-air with comet trail
    let mid = QuoteFlightMetrics.evaluate(progress: 0.48)
    XCTAssertEqual(mid.stage, .flight)
    XCTAssertLessThan(mid.width, 28, "Mid-flight should be a compact emblem orb")
    XCTAssertEqual(mid.dotColorMix, 1, accuracy: 1e-6)
    XCTAssertEqual(mid.emblemOpacity, 1, accuracy: 1e-6)
    XCTAssertGreaterThan(mid.trailOpacity, 0.5)
    XCTAssertEqual(mid.opacity, 1, accuracy: 1e-6)
    XCTAssertLessThan(mid.arcOffsetY, -8)

    // Stage 3a: impact squash & downward dip right on composer contact
    let impact = QuoteFlightMetrics.evaluate(progress: 0.74)
    XCTAssertEqual(impact.stage, .expand)
    XCTAssertGreaterThan(impact.arcOffsetY, 1.5, "Impact should dip downward into the composer edge")
    XCTAssertLessThan(impact.height, 18, "Impact should squash vertically on contact")
    XCTAssertGreaterThan(impact.impactRippleProgress, 0.1)

    // Stage 3b: blooming into the full-width quote bar
    let expand = QuoteFlightMetrics.evaluate(progress: 0.88)
    XCTAssertEqual(expand.stage, .expand)
    XCTAssertGreaterThan(expand.width, 220)
    XCTAssertGreaterThan(expand.barContentOpacity, 0.3)

    let end = QuoteFlightMetrics.evaluate(progress: 1)
    XCTAssertEqual(end.horizontalProgress, 1, accuracy: 1e-9)
    XCTAssertEqual(end.verticalProgress, 1, accuracy: 1e-9)
    XCTAssertEqual(end.opacity, 0, accuracy: 1e-9)
    XCTAssertEqual(end.shadowOpacity, 0, accuracy: 1e-9)
  }

  func testSheetMetricsEndpointsAndSubtleBounce() {
    let closed = SheetMetrics.evaluate(progress: 0)
    XCTAssertEqual(closed.veilOpacity, 0, accuracy: 1e-9)
    XCTAssertEqual(closed.cardOpacity, 0, accuracy: 1e-9)
    XCTAssertEqual(closed.cardOffsetY, 10, accuracy: 1e-9)

    let samples = (1..<20).map { SheetMetrics.evaluate(progress: Double($0) / 20.0).cardScale }
    XCTAssertTrue(samples.contains { $0 > 1.0 }, "Sheet card should have a subtle tactile overshoot")

    let open = SheetMetrics.evaluate(progress: 1)
    XCTAssertEqual(open.veilOpacity, 0.14, accuracy: 1e-9)
    XCTAssertEqual(open.cardScale, 1, accuracy: 1e-9)
    XCTAssertEqual(open.cardOffsetY, 0, accuracy: 1e-9)
    XCTAssertEqual(open.cardOpacity, 1, accuracy: 1e-9)
  }

  func testCriticallyDampedSpringIsSymmetricAndFrameRateIndependent() {
    let span = 240.0
    let duration = 0.30

    var expand120 = CriticallyDampedSpring(0, duration: duration)
    expand120.setTarget(span, duration: duration)
    var collapse120 = CriticallyDampedSpring(span, duration: duration)
    collapse120.setTarget(0, duration: duration)

    var expand60 = CriticallyDampedSpring(0, duration: duration)
    expand60.setTarget(span, duration: duration)

    for stepIndex in 1...60 {
      expand120.step(dt: 1.0 / 120.0, clampingToLowerBound: 0)
      collapse120.step(dt: 1.0 / 120.0, clampingToLowerBound: 0)
      XCTAssertEqual(expand120.value + collapse120.value, span, accuracy: 1e-6, "Expand and collapse must be exact mirror images")
      XCTAssertGreaterThanOrEqual(expand120.value, 0)
      XCTAssertLessThanOrEqual(expand120.value, span + 1e-6)
      if stepIndex % 2 == 0 {
        expand60.step(dt: 1.0 / 60.0, clampingToLowerBound: 0)
        XCTAssertEqual(expand120.value, expand60.value, accuracy: 1e-6, "Analytical spring must be identical at 60Hz and 120Hz")
      }
    }

    while expand120.isAnimating { expand120.step(dt: 1.0 / 120.0, clampingToLowerBound: 0) }
    while collapse120.isAnimating { collapse120.step(dt: 1.0 / 120.0, clampingToLowerBound: 0) }
    XCTAssertEqual(expand120.value, span, accuracy: 1e-9)
    XCTAssertEqual(collapse120.value, 0, accuracy: 1e-9)
  }

  func testCriticallyDampedSpringReversesContinuouslyMidFlight() {
    var spring = CriticallyDampedSpring(0, duration: 0.30)
    spring.setTarget(200, duration: 0.30)
    for _ in 0..<12 {
      spring.step(dt: 1.0 / 120.0, clampingToLowerBound: 0)
    }
    let midValue = spring.value
    let midVelocity = spring.velocity
    XCTAssertGreaterThan(midValue, 40)
    XCTAssertGreaterThan(midVelocity, 0)

    spring.setTarget(0, duration: 0.30)
    XCTAssertEqual(spring.value, midValue, accuracy: 1e-9, "Mid-flight reversal must not jump position")
    XCTAssertEqual(spring.velocity, midVelocity, accuracy: 1e-9, "Mid-flight reversal must preserve velocity")

    var steps = 0
    while spring.isAnimating && steps < 240 {
      spring.step(dt: 1.0 / 120.0, clampingToLowerBound: 0)
      steps += 1
    }
    XCTAssertFalse(spring.isAnimating)
    XCTAssertEqual(spring.value, 0, accuracy: 1e-9)
  }
}
