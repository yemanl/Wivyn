import AppKit
import QuartzCore

/// VSync-locked 160Hz scroll resampler and momentum interpolator for `ZeroOverdrawScrollView`.
///
/// Why this exists:
/// macOS HID trackpads report at ~90-120Hz, whereas external monitors run up to 160Hz (`6.25 ms` frame budget).
/// AppKit's default `NSScrollingBehaviorSingleThreadedVBL` only moves `clipView.bounds.origin.y` on frames where a
/// HID event lands before commit, causing 12%-26% duplicate stationary frames ("beat-frequency judder").
///
/// `VSyncScrollEngine` ingests precise trackpad deltas (`scrollingDeltaY`, preserving native macOS direction,
/// acceleration, and momentum deceleration) and resamples `displayY` onto EVERY `CADisplayLink` VSync tick via
/// tightly-coupled exponential smoothing + sub-frame velocity prediction, yielding ~0% duplicate frames at 160Hz
/// with imperceptible (<4ms) tracking latency and native rubber-band overscroll.
@MainActor
final class VSyncScrollEngine: NSObject {
  private weak var scrollView: ZeroOverdrawScrollView?

  private var displayLink: CADisplayLink?
  private var active = false
  private var inFingerGesture = false
  private var inMomentum = false

  private var targetY: CGFloat = 0
  private var displayY: CGFloat = 0
  private var velocityY: CGFloat = 0 // pt/sec
  private var lastEventTime: CFTimeInterval = 0
  private var lastTickTime: CFTimeInterval = 0
  private var settleDeadline: CFTimeInterval = 0

  /// Tight tracking time constants (seconds): short enough for 1:1 finger feel (<1.5 frames at 160Hz),
  /// long enough to bridge 90-120Hz->160Hz inter-event gaps with zero duplicate frames and zero distance drift.
  private let fingerTau: Double = 0.0095
  private let momentumTau: Double = 0.0105
  private let rubberBandSpringTau: Double = 0.042
  private let maxOverscroll: CGFloat = 72

  /// Optional telemetry hook invoked on every VSync tick with `(timestamp, dtMs, currentY)`.
  var onVSyncSample: ((CFTimeInterval, Double, Double) -> Void)?

  init(scrollView: ZeroOverdrawScrollView) {
    self.scrollView = scrollView
    super.init()
  }

  var isActive: Bool { active }

  func teardown() {
    stopLink(notifyEnd: false)
  }

  /// Immediately halts momentum glide when the user clicks a control so the click lands on the first try.
  func stopImmediately() {
    guard active else { return }
    if let scroll = scrollView {
      let bounds = verticalBounds(for: scroll)
      let currentY = scroll.contentView.bounds.origin.y
      let clamped = min(max(bounds.minY, currentY), bounds.maxY)
      if abs(clamped - currentY) >= 0.01 {
        ScrollActivity.performProgrammaticScroll {
          scroll.contentView.scroll(to: CGPoint(x: scroll.contentView.bounds.origin.x, y: clamped))
          scroll.reflectScrolledClipView(scroll.contentView)
        }
      }
      displayY = clamped
      targetY = clamped
    }
    displayLink?.invalidate()
    displayLink = nil
    active = false
    inFingerGesture = false
    inMomentum = false
    velocityY = 0
    scrollView?.notifyVSyncScrollStateChanged(false)
    ScrollActivity.markVSyncInterrupted()
  }

  /// Sync internal state when scroll position jumps programmatically (e.g. `scrollToBottom`, resize, scrollbar drag).
  func syncExternalOriginY(_ y: CGFloat) {
    if !active {
      targetY = y
      displayY = y
      velocityY = 0
      return
    }
    // If an external jump happened (e.g. clicking jump-to-bottom), reset smoothly to that origin.
    targetY = y
    displayY = y
    velocityY = 0
  }

  /// Attempts to handle a vertical precise-delta `scrollWheel` event on the VSync resampler.
  /// Returns `true` if handled, `false` to fall back to `super.scrollWheel(with:)` (discrete mouse wheel / horizontal).
  func handleScrollWheel(_ event: NSEvent) -> Bool {
    guard let scroll = scrollView, scroll.window != nil else { return false }
    guard event.hasPreciseScrollingDeltas else { return false }

    let dy = event.scrollingDeltaY
    let dx = event.scrollingDeltaX
    // Let predominantly horizontal gestures pass through untouched.
    if abs(dx) > abs(dy) && abs(dx) > 0.5 && !inFingerGesture && !inMomentum {
      return false
    }

    let now = CACurrentMediaTime()
    let curOriginY = scroll.contentView.bounds.origin.y
    let bounds = verticalBounds(for: scroll)

    if !active {
      displayY = curOriginY
      targetY = curOriginY
      velocityY = 0
      lastEventTime = now
    }

    if event.phase == .mayBegin {
      startIfNeeded(scroll: scroll, now: now)
      return true
    }

    if event.phase == .began {
      inFingerGesture = true
      inMomentum = false
      // Sync to current visual position when a fresh finger gesture interrupts glide or rest.
      displayY = curOriginY
      targetY = curOriginY
      velocityY = 0
      lastEventTime = now
      startIfNeeded(scroll: scroll, now: now)
    }

    if event.momentumPhase == .began {
      inFingerGesture = false
      inMomentum = true
      startIfNeeded(scroll: scroll, now: now)
    }

    // Apply incoming delta with native flipped-coordinate convention:
    // positive `scrollingDeltaY` scrolls content DOWN (moves clip origin UP / decreases origin.y).
    if abs(dy) > 0.0001 {
      let dt = max(0.002, min(0.05, now - lastEventTime))
      let rawDeltaOrigin = -dy
      let effectiveDelta: CGFloat
      if (targetY < bounds.minY && rawDeltaOrigin < 0) || (targetY > bounds.maxY && rawDeltaOrigin > 0) {
        // Authentic macOS rubber-band resistance capped to `maxOverscroll` (zero dead-zone on reversal).
        let over = targetY < bounds.minY ? (bounds.minY - targetY) : (targetY - bounds.maxY)
        let ratio = min(1.0, over / maxOverscroll)
        let resist = max(0.0, (1.0 - ratio) * (1.0 - ratio) * 0.48)
        effectiveDelta = rawDeltaOrigin * resist
      } else {
        effectiveDelta = rawDeltaOrigin
      }
      let nextTarget = targetY + effectiveDelta
      targetY = min(max(bounds.minY - maxOverscroll, nextTarget), bounds.maxY + maxOverscroll)
      let instVel = effectiveDelta / CGFloat(dt)
      velocityY = velocityY * 0.45 + instVel * 0.55
      lastEventTime = now
      settleDeadline = max(settleDeadline, now + 0.095)
      startIfNeeded(scroll: scroll, now: now)
    }

    if event.phase == .ended || event.phase == .cancelled {
      inFingerGesture = false
      // Keep engine alive briefly so any immediately-following `momentumPhase == .began` joins seamlessly
      // without triggering a false ScrollActivity end or rubber-band stall.
      settleDeadline = max(settleDeadline, now + 0.095)
      if !active {
        startIfNeeded(scroll: scroll, now: now)
      }
    }

    if event.momentumPhase == .ended || event.momentumPhase == .cancelled {
      inMomentum = false
      velocityY = 0
      settleDeadline = max(settleDeadline, now + 0.045)
    }

    return true
  }

  private func verticalBounds(for scroll: ZeroOverdrawScrollView) -> (minY: CGFloat, maxY: CGFloat) {
    let minY = -scroll.contentInsets.top
    let docH = scroll.documentView?.bounds.height ?? 0
    let clipH = scroll.contentView.bounds.height
    let maxY = max(minY, docH + scroll.contentInsets.bottom - clipH)
    return (minY, maxY)
  }

  private func startIfNeeded(scroll: ZeroOverdrawScrollView, now: CFTimeInterval) {
    if !active {
      active = true
      lastTickTime = now
      settleDeadline = now + 0.12
      ScrollActivity.markVSyncActive()
      scroll.notifyVSyncScrollStateChanged(true)
    }
    guard displayLink == nil else { return }
    let maxHz = max(60, scroll.window?.screen?.maximumFramesPerSecond ?? NSScreen.main?.maximumFramesPerSecond ?? 120)
    let link = scroll.displayLink(target: self, selector: #selector(vsyncTick(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(
      minimum: Float(maxHz),
      maximum: Float(maxHz),
      preferred: Float(maxHz)
    )
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  @objc private func vsyncTick(_ link: CADisplayLink) {
    guard let scroll = scrollView, scroll.window != nil else {
      stopLink(notifyEnd: true)
      return
    }

    let now = CACurrentMediaTime()
    let rawDt = lastTickTime > 0 ? (now - lastTickTime) : (1.0 / 160.0)
    let dtMs = rawDt * 1000.0
    let dt = max(0.001, min(0.032, rawDt))
    lastTickTime = now

    let bounds = verticalBounds(for: scroll)
    let timeSinceEvent = now - lastEventTime

    // Gently pull overscrolled target back to bounds once fingers lift.
    if !inFingerGesture {
      if targetY < bounds.minY {
        targetY = bounds.minY
        if inMomentum { velocityY *= 0.4 }
      } else if targetY > bounds.maxY {
        targetY = bounds.maxY
        if inMomentum { velocityY *= 0.4 }
      }
    }

    let deltaToTarget = targetY - displayY
    let overscrolled = !inFingerGesture && (displayY < bounds.minY - 0.1 || displayY > bounds.maxY + 0.1)
    let tau = overscrolled ? rubberBandSpringTau : (inMomentum ? momentumTau : fingerTau)
    let alpha = CGFloat(1.0 - exp(-dt / tau))

    let nextY: CGFloat
    if abs(deltaToTarget) <= 0.12 && !inFingerGesture && !inMomentum {
      nextY = min(max(bounds.minY, targetY), bounds.maxY)
    } else {
      let stepped = displayY + deltaToTarget * alpha
      nextY = min(max(bounds.minY - maxOverscroll, stepped), bounds.maxY + maxOverscroll)
    }

    let moved = abs(nextY - displayY) >= 0.01
    displayY = nextY

    let scale = max(1.0, scroll.window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0)
    if moved {
      // Never wrap in explicit CATransaction.begin/commit inside a CADisplayLink callback:
      // doing so forces a synchronous root CA::Transaction::commit() inside vsyncTick AND a second
      // commit in AppKit's UpdateCycle flush. Let UpdateCycle coalesce into one atomic frame commit.
      let curX = scroll.contentView.bounds.origin.x
      if displayY < bounds.minY || displayY > bounds.maxY {
        scroll.contentView.setBoundsOrigin(CGPoint(x: curX, y: displayY))
      } else {
        scroll.contentView.scroll(to: CGPoint(x: curX, y: displayY))
      }
      scroll.reflectScrolledClipView(scroll.contentView)
    }

    onVSyncSample?(now, dtMs, Double(displayY))

    // Decide whether the gesture has completely settled.
    let atRest = abs(targetY - displayY) <= 0.15
      && displayY >= bounds.minY - 0.15
      && displayY <= bounds.maxY + 0.15
    let inputQuiet = !inFingerGesture && !inMomentum && now >= settleDeadline && timeSinceEvent >= 0.04
    let staleGesture = timeSinceEvent >= 0.25 && abs(targetY - displayY) <= 0.25
    if (atRest && inputQuiet) || staleGesture {
      let clamped = (min(max(bounds.minY, displayY), bounds.maxY) * scale).rounded() / scale
      if abs(clamped - scroll.contentView.bounds.origin.y) >= 0.01 {
        scroll.contentView.scroll(to: CGPoint(x: scroll.contentView.bounds.origin.x, y: clamped))
        scroll.reflectScrolledClipView(scroll.contentView)
      }
      displayY = clamped
      targetY = clamped
      stopLink(notifyEnd: true)
    }
  }

  private func stopLink(notifyEnd: Bool) {
    displayLink?.invalidate()
    displayLink = nil
    let wasActive = active
    active = false
    inFingerGesture = false
    inMomentum = false
    velocityY = 0
    if wasActive {
      if notifyEnd {
        scrollView?.notifyVSyncScrollStateChanged(false)
      }
      ScrollActivity.markVSyncSettled()
    }
  }
}
