import AppKit
import Foundation
import Observation
import QuartzCore
import SwiftUI
import WivynKit

/// Environment key passing the active `FlightCoordinator` down to `Composer` so `ComposerInput`
/// can record its exact text-view rect into `@ObservationIgnored` storage without triggering
/// parent SwiftUI view invalidations or `PreferenceKey` layout churn.
private struct FlightCoordinatorKey: EnvironmentKey {
  static let defaultValue: FlightCoordinator? = nil
}

extension EnvironmentValues {
  var flightCoordinator: FlightCoordinator? {
    get { self[FlightCoordinatorKey.self] }
    set { self[FlightCoordinatorKey.self] = newValue }
  }
}

/// Layer-4 cross-control flight coordinator modeled after Telegram Desktop's
/// `MessageSendingAnimationController` + off-screen `QImage` snapshot pipeline.
///
/// Performance guarantee:
/// 1. `ConversationView.body` only observes `activeRequestId` (changes twice: launch & land).
/// 2. The flying text content is rasterized ONCE into a static `CGImage` before liftoff.
/// 3. Trajectory, parabolic arc, expanding bubble shell, and mid-air shadow are sampled from
///    `WivynKit.SendFlightMetrics` into native `CAKeyframeAnimation`s committed to `CALayer`s,
///    which run inside macOS `WindowServer` at locked 120fps — completely immune to main-thread
///    Core IPC, `Thinking` insertion, or `Sidebar` updates during send.
@MainActor @Observable final class FlightCoordinator {
  struct ActiveFlight: Equatable {
    let id: UUID
    let requestId: String
    let message: TranscriptItem.Message
    let startCenter: CGPoint
    let startSize: CGSize
    let targetFrame: CGRect
    let duration: Double
  }

  struct ActiveQuoteFlight: Equatable {
    let id: UUID
    let preview: String
    let startCenter: CGPoint
    let startSize: CGSize
    let targetCenter: CGPoint
    let targetSize: CGSize
    let duration: Double
  }

  /// Observed by `ConversationView` ONLY to hide/reveal the destination transcript bubble.
  private(set) var activeRequestId: String?

  /// Observed ONLY by `SendFlightOverlay` so the overlay can remain mounted for 1 extra frame
  /// after `activeRequestId` clears (revealing the real bubble underneath with zero flicker).
  private(set) var activeFlightOverlayId: UUID?
  @ObservationIgnored private(set) var active: ActiveFlight?

  /// Observed ONLY by `QuoteFlightOverlay` to run the quote-to-composer flight.
  private(set) var activeQuoteId: UUID?
  @ObservationIgnored private(set) var activeQuote: ActiveQuoteFlight?

  /// Incremented at the exact moment a flying quote orb strikes the top edge of `Composer`,
  /// letting `Composer` respond with a tactile downward dip and spring recoil.
  private(set) var composerImpactNonce: Int = 0

  /// Incremented at the exact moment a message launches from `Composer`,
  /// giving `Composer` a subtle press-down launch recoil.
  private(set) var composerLaunchNonce: Int = 0

  /// Non-observed geometry cache updated by `Composer` / `ComposerInput` without causing view redraws.
  @ObservationIgnored var inputFrame: CGRect = .zero
  /// Frozen snapshot of `inputFrame` captured right when the user presses Send, so a StartPage -> ScrollView
  /// transition (where the composer slides from center to bottom) still launches from where the user typed.
  @ObservationIgnored private var capturedLaunchInputFrame: CGRect?
  @ObservationIgnored var composerFrame: CGRect = .zero
  @ObservationIgnored var conversationBounds: CGRect = .zero
  @ObservationIgnored var conversationGlobalFrame: CGRect = .zero
  @ObservationIgnored private var settleTask: Task<Void, Never>?
  @ObservationIgnored private var overlayTearDownTask: Task<Void, Never>?
  @ObservationIgnored private var quoteSettleTask: Task<Void, Never>?
  @ObservationIgnored private var quoteLandingTask: Task<Void, Never>?

  /// Converts an AppKit screen-space rect (bottom-left origin) into `"conversation"` coordinate space (top-left origin).
  func conversationRect(fromScreenRect screenRect: CGRect) -> CGRect? {
    guard let window = NSApp?.keyWindow
            ?? NSApp?.mainWindow
            ?? NSApp?.windows.first(where: { $0.isVisible && $0.canBecomeMain && $0.contentView != nil }),
          let contentHeight = window.contentView?.bounds.height, contentHeight > 0 else {
      return nil
    }
    let winRect = window.convertFromScreen(screenRect)
    let globalRect = CGRect(
      x: winRect.minX,
      y: contentHeight - winRect.maxY,
      width: winRect.width,
      height: winRect.height
    )
    return CGRect(
      x: globalRect.minX - conversationGlobalFrame.minX,
      y: globalRect.minY - conversationGlobalFrame.minY,
      width: globalRect.width,
      height: globalRect.height
    )
  }

  var isFlying: Bool { activeRequestId != nil }

  func isFlying(_ requestId: String?) -> Bool {
    guard let requestId, let activeRequestId else { return false }
    return activeRequestId == requestId
  }

  /// Snapshots the current composer input frame at the exact moment Send is triggered.
  func captureLaunchOrigin() {
    if inputFrame.width > 0, inputFrame.height > 0 {
      capturedLaunchInputFrame = inputFrame
    }
  }

  /// Launches a 3-stage GPU-composited `CALayer` jewel-orb send flight from the composer input rect to `targetFrame`.
  func launch(
    requestId: String,
    message: TranscriptItem.Message,
    targetFrame: CGRect
  ) {
    let originInputFrame = capturedLaunchInputFrame ?? inputFrame
    capturedLaunchInputFrame = nil
    guard !Motion.reduce, targetFrame.width > 0, targetFrame.height > 0 else {
      cancel()
      return
    }

    let startCenter: CGPoint
    let startSize: CGSize
    if originInputFrame.width > 0, originInputFrame.height > 0 {
      let width = min(max(originInputFrame.width, 120), max(120, targetFrame.width))
      let height = min(max(originInputFrame.height + 4, 22), 34)
      startSize = CGSize(width: width, height: height)
      // On StartPage (`roomy: true`, 3-line input), text sits on the first line near `minY`, not vertically centered.
      let startY = originInputFrame.height > 36
        ? originInputFrame.minY + height * 0.5
        : originInputFrame.midY
      startCenter = CGPoint(x: originInputFrame.minX + width * 0.5, y: startY)
    } else if composerFrame.width > 0, composerFrame.height > 0 {
      let width = min(max(composerFrame.width - 96, 140), max(140, targetFrame.width))
      startSize = CGSize(width: width, height: 24)
      let startX = min(targetFrame.midX, composerFrame.minX + 44 + width * 0.5)
      let startY = max(composerFrame.minY + 24, composerFrame.maxY - 54)
      startCenter = CGPoint(x: startX, y: startY)
    } else {
      startSize = CGSize(width: min(max(targetFrame.width, 140), 260), height: 24)
      startCenter = CGPoint(x: targetFrame.midX, y: targetFrame.midY + 68)
    }

    let distance = hypot(targetFrame.midX - startCenter.x, targetFrame.midY - startCenter.y)
    let baseDuration = 0.48 + min(0.08, max(0, (Double(distance) - 240.0) / 1800.0))
    let flightId = UUID()
    let duration = baseDuration * max(Motion.slow, 0.01)
    let flight = ActiveFlight(
      id: flightId,
      requestId: requestId,
      message: message,
      startCenter: startCenter,
      startSize: startSize,
      targetFrame: targetFrame,
      duration: duration
    )

    settleTask?.cancel()
    overlayTearDownTask?.cancel()
    active = flight
    activeRequestId = requestId
    activeFlightOverlayId = flightId
    composerLaunchNonce &+= 1

    // Safety timer in case the layer view is torn down before Core Animation completion fires.
    settleTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(Int((duration + 0.12) * 1000)))
      guard !Task.isCancelled, let self, self.active?.id == flightId else { return }
      self.finish(flightId: flightId)
    }
  }

  /// Called by `SendFlightOverlay` when the Core Animation finishes cleanly.
  /// Reveals the real bubble immediately, then tears down the overlay 1 frame later for zero flicker.
  func finish(flightId: UUID) {
    guard active?.id == flightId else { return }
    settleTask?.cancel()
    settleTask = nil
    activeRequestId = nil
    WivynSoundEngine.shared.trigger(.messageLand)
    overlayTearDownTask?.cancel()
    overlayTearDownTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(20))
      guard !Task.isCancelled, let self, self.active?.id == flightId else { return }
      self.active = nil
      self.activeFlightOverlayId = nil
    }
  }

  /// Launches a 3-stage GPU-composited `CALayer` morphing quote flight:
  /// 1. Condense selected text into a wisteria dot
  /// 2. Glide smoothly along a damped arc toward the composer top edge
  /// 3. Expand from the dot into the full-width quote bar right as `ComposerQuoteBar` opens to catch it
  func launchQuote(
    text: String,
    originRect: CGRect? = nil,
    originCenter: CGPoint? = nil,
    composerHasQuotes: Bool = false,
    onLanding: (@MainActor () -> Void)? = nil
  ) {
    let trimmed = text
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: #"\s*\n+\s*"#, with: " ", options: .regularExpression)
    guard !Motion.reduce, !trimmed.isEmpty, composerFrame.width > 0 else {
      WivynSoundEngine.shared.trigger(.quoteTuck)
      onLanding?()
      return
    }

    let targetWidth = max(220, composerFrame.width - 36)
    let targetHeight: CGFloat = 30
    let targetSize = CGSize(width: targetWidth, height: targetHeight)
    // Align directly with the real ComposerQuoteBar slot immediately above ComposerInput,
    // regardless of whether a docked todo bar is visible above the composer sheet.
    let barY = inputFrame.height > 0
      ? max(40, inputFrame.minY - 24)
      : max(40, composerFrame.minY + 18)
    let targetCenter = CGPoint(x: composerFrame.midX, y: barY)

    let startWidth: CGFloat
    let startHeight: CGFloat
    let rawOrigin: CGPoint?
    if let originRect, originRect.width > 0 {
      startWidth = min(max(originRect.width, 72), 260)
      startHeight = min(max(originRect.height, 22), 30)
      rawOrigin = CGPoint(x: originRect.midX, y: originRect.midY)
    } else {
      startWidth = min(max(CGFloat(trimmed.count) * 11, 96), 220)
      startHeight = 24
      rawOrigin = originCenter
    }
    let startSize = CGSize(width: startWidth, height: startHeight)

    var startCenter: CGPoint
    if let rawOrigin {
      let halfW = startWidth / 2
      let clampedX = min(max(rawOrigin.x, halfW + 12), max(halfW + 12, conversationBounds.width - halfW - 12))
      let clampedY = min(max(rawOrigin.y, 44), max(44, targetCenter.y - 44))
      startCenter = CGPoint(x: clampedX, y: clampedY)
    } else {
      startCenter = CGPoint(x: composerFrame.midX, y: max(80, targetCenter.y - 160))
      if let window = NSApp?.keyWindow, conversationBounds.height > 0 {
        let winPoint = window.mouseLocationOutsideOfEventStream
        let flippedY = window.frame.height - winPoint.y
        let clampedY = min(max(flippedY - 40, 72), max(72, targetCenter.y - 68))
        let clampedX = min(max(composerFrame.midX + (winPoint.x - window.frame.width * 0.55) * 0.35, composerFrame.minX + startWidth / 2), composerFrame.maxX - startWidth / 2)
        startCenter = CGPoint(x: clampedX, y: clampedY)
      }
    }

    let flightId = UUID()
    let duration = 0.62 * max(Motion.slow, 0.01)
    let quoteFlight = ActiveQuoteFlight(
      id: flightId,
      preview: trimmed,
      startCenter: startCenter,
      startSize: startSize,
      targetCenter: targetCenter,
      targetSize: targetSize,
      duration: duration
    )

    quoteSettleTask?.cancel()
    quoteLandingTask?.cancel()
    activeQuote = quoteFlight
    activeQuoteId = flightId

    // Stage 3 impact hits at p = 0.69: trigger Composer recoil & open ComposerQuoteBar right on impact.
    let impactMs = max(80, Int(duration * 0.68 * 1000))
    quoteLandingTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(impactMs))
      guard !Task.isCancelled, let self else { return }
      self.composerImpactNonce &+= 1
      WivynSoundEngine.shared.trigger(.quoteTuck)
      onLanding?()
    }

    quoteSettleTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(Int((duration * 0.96) * 1000)))
      guard !Task.isCancelled, let self, self.activeQuote?.id == flightId else { return }
      self.finishQuote(flightId: flightId)
    }
  }

  func finishQuote(flightId: UUID) {
    guard activeQuote?.id == flightId else { return }
    quoteSettleTask?.cancel()
    quoteSettleTask = nil
    activeQuote = nil
    activeQuoteId = nil
  }

  /// Immediately stops any in-flight overlay (e.g. when switching conversations).
  func cancel() {
    capturedLaunchInputFrame = nil
    settleTask?.cancel()
    settleTask = nil
    overlayTearDownTask?.cancel()
    overlayTearDownTask = nil
    active = nil
    activeRequestId = nil
    activeFlightOverlayId = nil
    quoteSettleTask?.cancel()
    quoteSettleTask = nil
    quoteLandingTask?.cancel()
    quoteLandingTask = nil
    activeQuote = nil
    activeQuoteId = nil
  }
}

/// GPU-composited 3-stage `CALayer` jewel-orb sending overlay (`SendFlight v3`) running inside
/// macOS `WindowServer` at locked 120fps with zero main-thread per-frame SwiftUI diffing:
/// 1. Condense: picks up seamlessly from the composer input rect -> liquid inward gather into a
///    faceted Wivyn wisteria arrow orb (`↑`).
/// 2. Ascent: glides upward along a silky arc with teardrop stretch and a 5-mote stardust ribbon trail.
/// 3. Bloom: dual-ring petal bloom halo expanding smoothly into the destination bubble with exact
///    final fill, 0.5pt border, and 1-frame deferred teardown for zero flicker.
