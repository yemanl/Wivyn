import SwiftUI

/// Anchors follow measured content, including wrapped thoughts and opened tool output.
struct TraceActivityAnchors: PreferenceKey {
  static let defaultValue: [String: Anchor<CGRect>] = [:]
  static func reduce(value: inout [String: Anchor<CGRect>], nextValue: () -> [String: Anchor<CGRect>]) {
    value.merge(nextValue(), uniquingKeysWith: { _, new in new })
  }
}

/// A fine thread of grains carries the header's light to the tool that is working now.
/// The particle mark itself stays in the header, with the same view identity in both layouts.
struct TraceActivityFlow: View {
  let source: CGRect
  let destination: CGRect
  @Environment(\.accessibilityReduceMotion) private var systemReduced
  @Environment(AgentWorkClock.self) private var clock

  var body: some View {
    TimelineView(.animation(paused: !clock.isRunning || systemReduced)) { timeline in
      let reduced = systemReduced
      let time = clock.time(at: timeline.date)
      Canvas { context, _ in
        let start = CGPoint(x: source.midX, y: source.maxY + 2)
        let end = CGPoint(x: destination.midX, y: destination.minY - 3)
        let distance = end.y - start.y
        if distance > 4 {
          var thread = Path()
          thread.move(to: start)
          thread.addCurve(to: end,
            control1: CGPoint(x: start.x + 0.8, y: start.y + distance / 3),
            control2: CGPoint(x: end.x - 0.8, y: end.y - distance / 3))
          context.stroke(thread, with: .linearGradient(Gradient(stops: [
            .init(color: Palette.petal.opacity(0), location: 0),
            .init(color: Palette.petal.opacity(0.38), location: 0.18),
            .init(color: Palette.petal.opacity(0.28), location: 0.85),
            .init(color: Palette.petal.opacity(0), location: 1),
          ]), startPoint: start, endPoint: end), lineWidth: Metrics.traceFlowHairline)

          if !reduced {
            let phase = AgentParticleGeometry.wrap(time - Metrics.traceFlowDelay,
              duration: Metrics.traceFlowPeriod) / Metrics.traceFlowPeriod
            let head = phase * phase * (3 - 2 * phase)
            for i in 0..<Metrics.traceFlowGrains {
              let tail = Double(i) / Double(Metrics.traceFlowGrains)
              let u = head - tail * 0.30
              if u > 0 && u < 1 {
                // Both ends fade before wrapping, so no visible grain jumps back to the source.
                let alpha = pow(sin(.pi * u), 0.7) * pow(1 - tail, 1.5)
                let seed = Double(i) * 2.399963
                let centre = CGPoint(x: start.x + (end.x - start.x) * u
                  + 2.4 * u * (1 - u) * (1 - 2 * u) + sin(seed + u * 4) * 0.65,
                  y: start.y + distance * u)
                let radius = 0.22 + 0.30 * (0.5 + 0.5 * sin(seed))
                context.fill(Path(ellipseIn: CGRect(x: centre.x - radius, y: centre.y - radius,
                  width: radius * 2, height: radius * 2)),
                  with: .color((i < 4 ? Palette.agentFlowSilver : Palette.agentFlowLight).opacity(alpha)))
              }
            }
          }
        }
      }
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

/// A reflection crosses the running tool's symbol.
struct TraceToolSheen: View {
  @Environment(\.accessibilityReduceMotion) private var systemReduced
  @Environment(AgentWorkClock.self) private var clock
  var body: some View {
    TimelineView(.animation(paused: !clock.isRunning || systemReduced)) { timeline in
      let phase = AgentParticleGeometry.wrap(clock.time(at: timeline.date) - 4.4,
        duration: Metrics.traceFlowPeriod)
      GeometryReader { area in
        if !systemReduced && phase < 1.1 {
          LinearGradient(colors: [.clear, Palette.agentFlowSilver, .clear], startPoint: .leading, endPoint: .trailing)
            .frame(width: area.size.width * 0.6)
            .offset(x: (area.size.width * 1.6) * phase / 1.1 - area.size.width * 0.6)
        }
      }
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}
