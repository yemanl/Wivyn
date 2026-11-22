import Observation
import SwiftUI
import WivynKit

/// Isolated observable model for transcript scroll-edge shadows so momentum scrolling updates ONLY
/// `ScrollEdgeShadowOverlay` without ever invalidating `ConversationView.body`.
@MainActor @Observable final class ScrollEdgeModel {
  private(set) var metrics = ScrollEdgeMetrics.zero

  func update(_ next: ScrollEdgeMetrics) {
    if abs(next.topOpacity - metrics.topOpacity) > 0.02
      || abs(next.bottomOpacity - metrics.bottomOpacity) > 0.02
      || (next.topOpacity == 0 && metrics.topOpacity != 0)
      || (next.bottomOpacity == 0 && metrics.bottomOpacity != 0)
    {
      metrics = next
    }
  }

  func reset() {
    if metrics != .zero {
      metrics = .zero
    }
  }
}

/// Telegram `scroll_content_shadow`-inspired top/bottom soft edge fades for long transcripts.
///
/// Opacity responds smoothly to the real scroll distance from each edge, giving reading columns
/// depth when content scrolls past the header or composer without harsh hard cuts.
struct ScrollEdgeShadowOverlay: View {
  let model: ScrollEdgeModel

  var body: some View {
    let metrics = model.metrics
    VStack(spacing: 0) {
      if metrics.topOpacity > 0.005 {
        ZStack(alignment: .top) {
          LinearGradient(
            colors: [Palette.paper.opacity(0.92), Palette.paper.opacity(0)],
            startPoint: .top,
            endPoint: .bottom
          )
          .frame(height: 18)
          Rectangle()
            .fill(Palette.line.opacity(0.55))
            .frame(height: 0.5)
        }
        .opacity(metrics.topOpacity)
      }
      Spacer(minLength: 0)
      if metrics.bottomOpacity > 0.005 {
        LinearGradient(
          colors: [Palette.paper.opacity(0), Palette.paper.opacity(0.94)],
          startPoint: .top,
          endPoint: .bottom
        )
        .frame(height: 20)
        .opacity(metrics.bottomOpacity)
      }
    }
    .allowsHitTesting(false)
  }
}
