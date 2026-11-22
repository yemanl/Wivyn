import Foundation
import Observation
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
/// `MessageSendingAnimationController`.
///
/// Key performance invariant: `ConversationView.body` must ONLY observe `active?.requestId`
/// (which changes twice: launch and landing). Per-frame `progress` ticks from `AnimationEngine`
/// are observed exclusively inside the lightweight `SendFlightOverlay` subview so the transcript
/// `ScrollView`, `ForEach`, `Prose`, and `Composer` perform ZERO body re-evaluations during flight.
@MainActor @Observable final class FlightCoordinator {
  struct ActiveFlight: Equatable {
    let requestId: String
    let message: TranscriptItem.Message
    let startCenter: CGPoint
    var targetFrame: CGRect
  }

  private(set) var active: ActiveFlight?
  private let animator = ScalarAnimator(0)

  /// Non-observed geometry cache updated by `Composer` / `ComposerInput` without causing view redraws.
  @ObservationIgnored var inputFrame: CGRect = .zero
  @ObservationIgnored var composerFrame: CGRect = .zero

  /// Normalized flight progress (`0...1`), driven by `AnimationEngine.shared`.
  /// Read ONLY inside `SendFlightOverlay` to keep observation strictly isolated.
  var progress: Double { animator.value }

  /// Whether any message flight is currently in progress.
  var isFlying: Bool { active != nil }

  func isFlying(_ requestId: String?) -> Bool {
    guard let requestId, let active else { return false }
    return active.requestId == requestId
  }

  /// Launches a send flight from the composer's real input frame to the destination bubble frame.
  func launch(
    requestId: String,
    message: TranscriptItem.Message,
    targetFrame: CGRect
  ) {
    guard !Motion.reduce, targetFrame.width > 0, targetFrame.height > 0 else {
      cancel()
      return
    }

    let startCenter: CGPoint
    if inputFrame.width > 0, inputFrame.height > 0 {
      // Launch from the exact NSTextView typing region, horizontally aligned with text start.
      let textLeft = inputFrame.minX
      let desiredX = textLeft + min(targetFrame.width, inputFrame.width) / 2
      let startX = min(targetFrame.midX, max(textLeft + 12, desiredX))
      let startY = inputFrame.midY
      startCenter = CGPoint(x: startX, y: startY)
    } else if composerFrame.width > 0, composerFrame.height > 0 {
      let composerTextStartX = composerFrame.minX + 46 + targetFrame.width / 2
      let startX = min(targetFrame.midX, max(composerFrame.minX + targetFrame.width / 2 + 12, composerTextStartX))
      let startY = max(composerFrame.minY + 24, composerFrame.maxY - 54)
      startCenter = CGPoint(x: startX, y: startY)
    } else {
      startCenter = CGPoint(x: targetFrame.midX, y: targetFrame.midY + 68)
    }

    active = ActiveFlight(
      requestId: requestId,
      message: message,
      startCenter: startCenter,
      targetFrame: targetFrame
    )

    animator.snap(to: 0)
    // Drive normalized linear time 0 -> 1 over 0.42s; `SendFlightMetrics` applies per-channel curves.
    animator.animate(to: 1, duration: 0.42, easing: .linear, proportionalSpan: nil) { [weak self] in
      guard let self, self.active?.requestId == requestId else { return }
      self.active = nil
    }
  }

  /// Updates the live destination rect if the transcript scrolls or re-layouts mid-flight.
  func updateTargetFrame(_ rect: CGRect, for requestId: String) {
    guard active?.requestId == requestId, rect.width > 0, rect.height > 0 else { return }
    // Avoid redundant observable writes when geometry hasn't meaningfully moved.
    if let existing = active?.targetFrame,
       abs(existing.minX - rect.minX) < 0.5,
       abs(existing.minY - rect.minY) < 0.5,
       abs(existing.width - rect.width) < 0.5,
       abs(existing.height - rect.height) < 0.5
    {
      return
    }
    active?.targetFrame = rect
  }

  /// Immediately stops any in-flight overlay (e.g. when switching conversations).
  func cancel() {
    animator.stop()
    active = nil
  }

  /// Computes the current frame position and visual channels for the active flight overlay.
  func currentGeometry() -> (center: CGPoint, metrics: SendFlightMetrics)? {
    guard let active else { return nil }
    let metrics = SendFlightMetrics.evaluate(progress: progress, arcHeight: 24)
    let x = active.startCenter.x + (active.targetFrame.midX - active.startCenter.x) * metrics.horizontalProgress
    let y = active.startCenter.y + (active.targetFrame.midY - active.startCenter.y) * metrics.verticalProgress + metrics.arcOffsetY
    return (CGPoint(x: x, y: y), metrics)
  }
}

/// Isolated overlay view that observes `FlightCoordinator.progress` at 120fps without invalidating
/// the parent `ConversationView` or transcript `ScrollView`.
struct SendFlightOverlay<BubbleContent: View>: View {
  let coordinator: FlightCoordinator
  @ViewBuilder let bubbleContent: (TranscriptItem.Message) -> BubbleContent

  var body: some View {
    if let active = coordinator.active, let geom = coordinator.currentGeometry() {
      ZStack {
        // Layer 1: Expanding tinted bubble shell with subtle settle bounce and mid-air shadow.
        RoundedRectangle(cornerRadius: Metrics.radius)
          .fill(Palette.wisteriaSoft.opacity(geom.metrics.bubbleSurfaceOpacity))
          .overlay(
            RoundedRectangle(cornerRadius: Metrics.radius)
              .strokeBorder(Palette.line.opacity(0.55 * geom.metrics.bubbleSurfaceOpacity), lineWidth: 0.5)
          )
          .scaleEffect(geom.metrics.bubbleSurfaceScale, anchor: .center)
          .shadow(
            color: Palette.shadow.opacity(geom.metrics.liftShadowOpacity),
            radius: 16 * (0.6 + 0.4 * geom.metrics.bubbleSurfaceOpacity),
            y: 7
          )

        // Layer 2: Crisp flying text/attachments that lift immediately from the composer.
        bubbleContent(active.message)
          .scaleEffect(geom.metrics.textScale, anchor: .center)
      }
      .frame(width: active.targetFrame.width, height: active.targetFrame.height, alignment: .trailing)
      .drawingGroup(opaque: false)
      .position(geom.center)
      .allowsHitTesting(false)
    }
  }
}
