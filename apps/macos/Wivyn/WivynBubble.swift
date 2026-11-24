import SwiftUI
import WivynKit

/// Wivyn's left-aligned chat bubble. Fits tightly around short conversational lines and expands smoothly up to
/// `Metrics.wivynBubbleMaxWidth` for longer prose, code blocks, and tables. Consecutive bubbles tighten their
/// leading-edge corners to read as one natural chat cluster.
struct WivynMessageBubble: View {
  let text: String
  let live: Bool
  let joinedTop: Bool
  let joinedBottom: Bool

  private var shape: UnevenRoundedRectangle {
    UnevenRoundedRectangle(
      topLeadingRadius: joinedTop ? Metrics.bubbleGroupCorner : Metrics.radius,
      bottomLeadingRadius: joinedBottom ? Metrics.bubbleGroupCorner : Metrics.radius,
      bottomTrailingRadius: Metrics.radius,
      topTrailingRadius: Metrics.radius,
      style: .continuous
    )
  }

  var body: some View {
    let horizontalPad = max(0, 13 - Prose.bleed)
    HStack(alignment: .top, spacing: 0) {
      Prose(
        text: text,
        live: live,
        maxBubbleWidth: Metrics.wivynBubbleMaxWidth - horizontalPad * 2
      )
      .equatable()
      .padding(.horizontal, horizontalPad)
      .padding(.top, 6)
      .padding(.bottom, 8)
      .background {
        shape
          .fill(Palette.wivynBubble)
          .overlay(shape.strokeBorder(Palette.wivynBubbleBorder.opacity(0.65), lineWidth: 0.5))
          .shadow(color: Palette.shadow.opacity(0.025), radius: 2, y: 1)
      }
      Spacer(minLength: 0)
    }
  }
}
