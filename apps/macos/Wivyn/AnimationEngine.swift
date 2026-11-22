import AppKit
import Foundation
import Observation
import QuartzCore
import WivynKit

/// Single-clock frame scheduler modeled after Telegram Desktop's `Ui::Animations::Manager`.
///
/// All custom frame-driven animations register here so only one `CADisplayLink` runs for the whole
/// app, immediately invalidating itself whenever the active set becomes empty (zero idle overhead).
/// Virtual engine time respects `Motion.slow`, so `MotionLab` slow-motion controls work everywhere.
@MainActor final class AnimationEngine: NSObject {
  static let shared = AnimationEngine()

  /// Opaque handle returned when registering a frame callback.
  struct Token: Hashable {
    fileprivate let id: UInt64
  }

  private struct Entry {
    let id: UInt64
    let step: @MainActor (Double) -> Bool
  }

  /// Minimum interval between ticks (4ms, matching Telegram's `kIgnoreUpdatesTimeout`).
  private static let minTickInterval: CFTimeInterval = 0.004

  private var nextId: UInt64 = 1
  private var active: [Entry] = []
  private var pendingAdd: [Entry] = []
  private var pendingRemove: Set<UInt64> = []
  private var isUpdating = false

  private var displayLink: CADisplayLink?
  private var fallbackTimer: Timer?
  private var lastWallTime: CFTimeInterval = 0
  private var clockTime: Double = 0

  /// Current virtual engine timestamp in seconds.
  var now: Double {
    if displayLink != nil || fallbackTimer != nil {
      advanceClockIfNeeded(wallNow: CACurrentMediaTime())
    }
    return clockTime
  }

  /// Number of currently active animations (useful for diagnostics and tests).
  var activeCount: Int { active.count + pendingAdd.count }

  private override init() {
    super.init()
  }

  /// Registers a per-frame callback. Return `true` to keep running, or `false` to finish and unregister.
  @discardableResult
  func register(_ step: @escaping @MainActor (Double) -> Bool) -> Token {
    let id = nextId
    nextId &+= 1
    let entry = Entry(id: id, step: step)
    if isUpdating {
      pendingAdd.append(entry)
    } else {
      active.append(entry)
      startDriverIfNeeded()
    }
    return Token(id: id)
  }

  /// Unregisters a previously registered callback.
  func unregister(_ token: Token) {
    if isUpdating {
      pendingRemove.insert(token.id)
      pendingAdd.removeAll { $0.id == token.id }
    } else {
      active.removeAll { $0.id == token.id }
      stopDriverIfIdle()
    }
  }

  private func startDriverIfNeeded() {
    guard displayLink == nil, fallbackTimer == nil else { return }
    lastWallTime = CACurrentMediaTime()

    if let screen = NSApp?.keyWindow?.screen ?? NSApp?.mainWindow?.screen ?? NSScreen.main {
      let link = screen.displayLink(target: self, selector: #selector(handleDisplayLink(_:)))
      link.add(to: .main, forMode: .common)
      displayLink = link
    } else {
      // Fallback for headless/display-less environments so animations still settle cleanly.
      let timer = Timer(timeInterval: 1.0 / 120.0, repeats: true) { [weak self] _ in
        Task { @MainActor in
          self?.tick(wallNow: CACurrentMediaTime())
        }
      }
      RunLoop.main.add(timer, forMode: .common)
      fallbackTimer = timer
    }
  }

  private func stopDriverIfIdle() {
    guard active.isEmpty, pendingAdd.isEmpty else { return }
    displayLink?.invalidate()
    displayLink = nil
    fallbackTimer?.invalidate()
    fallbackTimer = nil
  }

  @objc private func handleDisplayLink(_ link: CADisplayLink) {
    tick(wallNow: CACurrentMediaTime())
  }

  private func advanceClockIfNeeded(wallNow: CFTimeInterval) {
    let rawDt = wallNow - lastWallTime
    guard rawDt > 0 else { return }
    lastWallTime = wallNow
    // Clamp large frame jumps (e.g. window drag or wake from sleep) to 50ms.
    let clampedDt = min(rawDt, 0.05)
    let scale = max(Motion.slow, 0.01)
    clockTime += clampedDt / scale
  }

  private func tick(wallNow: CFTimeInterval) {
    guard wallNow - lastWallTime >= Self.minTickInterval else { return }
    advanceClockIfNeeded(wallNow: wallNow)

    isUpdating = true
    var survivors: [Entry] = []
    survivors.reserveCapacity(active.count)

    for entry in active {
      if pendingRemove.contains(entry.id) { continue }
      if entry.step(clockTime), !pendingRemove.contains(entry.id) {
        survivors.append(entry)
      }
    }

    if !pendingAdd.isEmpty {
      for entry in pendingAdd where !pendingRemove.contains(entry.id) {
        survivors.append(entry)
      }
      pendingAdd.removeAll(keepingCapacity: true)
    }
    pendingRemove.removeAll(keepingCapacity: true)
    active = survivors
    isUpdating = false

    stopDriverIfIdle()
  }
}

/// Observable scalar driver backed by `AnimationEngine` and `WivynKit.AnimatedValue`.
///
/// Mirrors Telegram's `Ui::Animations::Simple`: supports mid-flight interruption and reversal,
/// automatically stops its clock subscription once settled, and snaps immediately under Reduce Motion.
@MainActor @Observable final class ScalarAnimator {
  private(set) var value: Double
  private(set) var isAnimating = false

  @ObservationIgnored private var state: AnimatedValue
  @ObservationIgnored private var token: AnimationEngine.Token?
  @ObservationIgnored private var onSettled: (@MainActor () -> Void)?

  init(_ initial: Double = 0) {
    self.value = initial
    self.state = AnimatedValue(initial)
  }

  /// Starts or redirects the animation toward `target`.
  func animate(
    to target: Double,
    duration: Double,
    easing: Easing = .easeOutQuint,
    proportionalSpan: Double? = 1.0,
    onSettled: (@MainActor () -> Void)? = nil
  ) {
    self.onSettled = onSettled

    if Motion.reduce || duration <= 0 {
      snap(to: target)
      onSettled?()
      return
    }

    let now = AnimationEngine.shared.now
    state.animate(to: target, duration: duration, easing: easing, at: now, proportionalSpan: proportionalSpan)
    value = state.current

    guard state.isAnimating else {
      isAnimating = false
      stopToken()
      onSettled?()
      return
    }

    isAnimating = true
    ensureSubscribed()
  }

  /// Immediately snaps to `target` without animating.
  func snap(to target: Double) {
    stopToken()
    state.snap(to: target)
    value = target
    isAnimating = false
  }

  /// Cancels any active animation, holding the current value.
  func stop() {
    stopToken()
    state.snap(to: value)
    isAnimating = false
    onSettled = nil
  }

  private func ensureSubscribed() {
    guard token == nil else { return }
    token = AnimationEngine.shared.register { [weak self] now in
      guard let self else { return false }
      let running = self.state.advance(to: now)
      self.value = self.state.current
      if !running {
        self.isAnimating = false
        self.token = nil
        let callback = self.onSettled
        self.onSettled = nil
        callback?()
      }
      return running
    }
  }

  private func stopToken() {
    if let token {
      AnimationEngine.shared.unregister(token)
      self.token = nil
    }
  }
}
