import SwiftUI

/// The dark theme's one piece of atmosphere: a faint wisteria light falling on the top of the page, as moonlight on a
/// trellis. Only a gradient, so it stays code-native; nothing in the light theme.
struct Moonlight: View {
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    if scheme == .dark {
      GeometryReader { geometry in
        RadialGradient(
          colors: [Palette.moonlight.opacity(0.22), Palette.moonlight.opacity(0.07), .clear],
          center: .init(x: 0.5, y: -0.08),
          startRadius: 0,
          endRadius: max(geometry.size.width * 0.55, 420)
        )
      }
      .allowsHitTesting(false)
    }
  }
}
