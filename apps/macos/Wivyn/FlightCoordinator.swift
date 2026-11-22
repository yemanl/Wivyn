import Foundation
import Observation
import SwiftUI
import WivynKit

/// Bubbles the exact `ComposerInput` text-view frame in `"conversation"` coordinates so
/// `FlightCoordinator` launches directly from where the owner was typing.
struct ComposerInputFrameKey: PreferenceKey {
  static var defaultValue: CGRect { .zero }
  static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
    let next = nextValue()
    if next.width > 0, next.height > 0 {
      value = next
    }
  }
}

/// Layer-4 cross-control flight coordinator modeled after Telegram Desktop's
/// `MessageSendingAnimationController`.
///
/// Captures the real composer text rect, hides the destination transcript bubble while driving a
/// single-clock `AnimationEngine` overlay along curved `SendFlightMetrics` channels (staggered X/Y
/// trajectory, bubble surface reveal, mid-air lift shadow), tracks live target-frame updates during
/// scroll, and swaps seamlessly back to the real transcript bubble upon landing.
@MainActor @Observable final class FlightCoordinator {
  struct ActiveFlight: Equatable {
    let requestId: String
    let message: TranscriptItem.Message
    let startCenter: CGPoint
    var targetFrame: CGRect
  }

  private(set) var active: ActiveFlight?
  private let animator = ScalarAnimator(0)

  /// Normalized flight progress (`0...1`), driven by `AnimationEngine.shared`.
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
    inputFrame: CGRect,
    composerFrame: CGRect,
    targetFrame: CGRect
  ) {
    guard !Motion.reduce, targetFrame.width > 0, targetFrame.height > 0 else {
      cancel()
      return
    }

    let startCenter: CGPoint
    if inputFrame.width > 0, inputFrame.height > 0 {
      // Launch from the exact NSTextView typing region, horizontally aligned with the text start.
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
      startCenter = CGPoint(x: targetFrame.midX, y: targetFrame.midY + 64)
    }

    active = ActiveFlight(
      requestId: requestId,
      message: message,
      startCenter: startCenter,
      targetFrame: targetFrame
    )

    animator.snap(to: 0)
    // Drive normalized linear time 0 -> 1; `SendFlightMetrics` applies distinct per-channel easing.
    animator.animate(to: 1, duration: 0.36, easing: .linear, proportionalSpan: nil) { [weak self] in
      guard let self, self.active?.requestId == requestId else { return }
      self.active = nil
    }
  }

  /// Updates the live destination rect if the transcript scrolls or re-layouts mid-flight.
  func updateTargetFrame(_ rect: CGRect, for requestId: String) {
    guard active?.requestId == requestId, rect.width > 0, rect.height > 0 else { return }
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
    let metrics = SendFlightMetrics.evaluate(progress: progress)
    let x = active.startCenter.x + (active.targetFrame.midX - active.startCenter.x) * metrics.horizontalProgress
    let y = active.startCenter.y + (active.targetFrame.midY - active.startCenter.y) * metrics.verticalProgress
    return (CGPoint(x: x, y: y), metrics)
  }
}
