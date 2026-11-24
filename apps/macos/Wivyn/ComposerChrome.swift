import SwiftUI

/// Architectural chrome for the Composer dock: crisp well surface, neutral depth shadow, and a razor-thin
/// top-edge focus hairline light echoing `ConversationTitle`'s horizontal mist beam.
struct ComposerFrameBackground: View {
  let focused: Bool
  let showFocusBeam: Bool
  @Environment(\.colorScheme) private var colorScheme

  var body: some View {
    let dark = colorScheme == .dark
    ZStack {
      RoundedRectangle(cornerRadius: 18)
        .fill(Palette.well)
        .shadow(
          color: Palette.shadow.opacity(dark ? (focused ? 0.24 : 0.16) : (focused ? 0.06 : 0.035)),
          radius: focused ? 14 : 8,
          y: focused ? 4 : 2
        )
      RoundedRectangle(cornerRadius: 18)
        .strokeBorder(
          focused ? Palette.wisteria.opacity(dark ? 0.24 : 0.22) : Palette.line,
          lineWidth: 0.5
        )
      if showFocusBeam {
        VStack(spacing: 0) {
          LinearGradient(
            stops: [
              .init(color: .clear, location: 0.10),
              .init(color: Palette.wisteria.opacity(dark ? 0.42 : 0.34), location: 0.34),
              .init(color: Palette.glow.opacity(dark ? 0.62 : 0.48), location: 0.50),
              .init(color: Palette.wisteria.opacity(dark ? 0.42 : 0.34), location: 0.66),
              .init(color: .clear, location: 0.90),
            ],
            startPoint: .leading,
            endPoint: .trailing
          )
          .frame(height: 1)
          Spacer(minLength: 0)
        }
        .clipShape(.rect(cornerRadius: 18))
        .transition(.opacity)
      }
    }
  }
}

/// Lays out the sheet's three parts: the attach key, the text, the seal. One line of text sits between the keys. Text
/// that needs more takes the sheet's full width, and the keys move to a row of their own under it, so nothing is left
/// empty beside a long draft. Which of the two it is follows from the text and the width alone.
struct SheetLayout: Layout {
  private let key: CGFloat = 28, pad: CGFloat = 8, gap: CGFloat = 6, margin: CGFloat = 10

  /// The text's height when the text has the full width, or nil while one line fits between the keys.
  private func stacked(_ text: LayoutSubview, width: CGFloat) -> CGFloat? {
    let between = text.sizeThatFits(ProposedViewSize(width: width - (pad + key + gap) * 2, height: nil)).height
    if between <= Prose.lineHeight + 0.5 { return nil }
    return text.sizeThatFits(ProposedViewSize(width: width - margin * 2, height: nil)).height
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? 480
    guard subviews.count == 3 else { return CGSize(width: width, height: key + pad * 2) }
    if let height = stacked(subviews[1], width: width) { return CGSize(width: width, height: margin + height + gap + key + pad) }
    return CGSize(width: width, height: key + pad * 2)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    guard subviews.count == 3 else { return }
    let square = ProposedViewSize(width: key, height: key)
    let keys = bounds.maxY - pad - key
    subviews[0].place(at: CGPoint(x: bounds.minX + pad, y: keys), proposal: square)
    subviews[2].place(at: CGPoint(x: bounds.maxX - pad - key, y: keys), proposal: square)
    if let height = stacked(subviews[1], width: bounds.width) {
      subviews[1].place(at: CGPoint(x: bounds.minX + margin, y: bounds.minY + margin), proposal: ProposedViewSize(width: bounds.width - margin * 2, height: height))
    } else {
      subviews[1].place(at: CGPoint(x: bounds.minX + pad + key + gap, y: bounds.midY - Prose.lineHeight / 2),
        proposal: ProposedViewSize(width: bounds.width - (pad + key + gap) * 2, height: Prose.lineHeight))
    }
  }
}
