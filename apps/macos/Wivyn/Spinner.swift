import SwiftUI

/// Work in progress: a thin wisteria arc that turns. The system's mini spinner is grey and too faint on these grounds.
/// Under reduced motion it breathes instead of turning.
struct Spinner: View {
  var size: CGFloat = 11
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var turning = false

  var body: some View {
    ZStack {
      Circle().stroke(Palette.wisteria.opacity(0.18), lineWidth: 1.6)
      Circle()
        .trim(from: 0, to: 0.3)
        .stroke(Palette.wisteria, style: StrokeStyle(lineWidth: 1.6, lineCap: .round))
        .rotationEffect(.degrees(reduceMotion ? -90 : turning ? 270 : -90))
    }
    .frame(width: size, height: size)
    .opacity(reduceMotion && turning ? 0.45 : 1)
    .animation(reduceMotion ? .easeInOut(duration: 1).repeatForever() : .linear(duration: 0.9).repeatForever(autoreverses: false), value: turning)
    .onAppear { turning = true }
    .accessibilityLabel("进行中")
  }
}
