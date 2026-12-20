import SwiftUI
import WivynKit

/// In-context Mind drill-in view rendered directly inside Wivyn's personal conversation sheet:
/// keeps the left sidebar anchored on Wivyn, renders the full native `MindPage`, and returns on `Esc` or button click.
struct WivynMindDrillInView: View {
  @Environment(Session.self) private var session
  @Environment(\.colorScheme) private var colorScheme
  let onReturnToChat: () -> Void
  @State private var backHovered = false

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 10) {
        Button(action: onReturnToChat) {
          HStack(spacing: 6) {
            WivynIcon(
              .chevronLeft,
              size: 13,
              color: backHovered ? Palette.wisteriaInk : Palette.ink3,
              background: backHovered ? (colorScheme == .dark ? Palette.hover : Palette.well) : Palette.paper,
              active: backHovered
            )
            Text("返回对话")
              .font(Typeface.ui(Metrics.ui, weight: .medium))
              .foregroundStyle(backHovered ? Palette.wisteriaInk : Palette.ink2)
            Keycap(text: "Esc")
              .padding(.leading, 2)
          }
          .padding(.horizontal, 9)
          .padding(.vertical, 5)
          .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
              .fill(backHovered ? (colorScheme == .dark ? Palette.hover : Palette.well) : .clear)
          )
          .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .keyboardShortcut(session.mind.form == nil ? .cancelAction : nil)
        .onHover { backHovered = $0 }
        .animation(Motion.hoverIn, value: backHovered)
        .accessibilityIdentifier("wivyn.mindDrillIn.back")
        .accessibilityLabel("返回对话")

        Spacer(minLength: 8)

        Text("Wivyn · \(session.mind.facet.title)")
          .font(Typeface.italic(12.5))
          .foregroundStyle(Palette.ink3)
      }
      .frame(maxWidth: MindLayout.maxWidth)
      .padding(.horizontal, MindLayout.outerPadding)
      .padding(.top, 12)
      .padding(.bottom, 4)
      .frame(maxWidth: .infinity)

      MindPage()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}
