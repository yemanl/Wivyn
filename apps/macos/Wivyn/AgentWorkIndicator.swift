import AppKit
import SwiftUI

enum AgentOptics {
  static let side = Metrics.agentMarkSide
  static func blend(_ a: NSColor, _ b: NSColor, _ t: Double) -> CGColor {
    let a = a.usingColorSpace(.sRGB)!, b = b.usingColorSpace(.sRGB)!
    return CGColor(srgbRed: a.redComponent + (b.redComponent - a.redComponent) * t,
      green: a.greenComponent + (b.greenComponent - a.greenComponent) * t,
      blue: a.blueComponent + (b.blueComponent - a.blueComponent) * t, alpha: 1)
  }
  static func paint(_ ctx: CGContext, frame: AgentParticleGeometry.Frame, centre: CGPoint, side: CGFloat, dark: Bool) {
    ctx.saveGState()
    ctx.translateBy(x: centre.x, y: centre.y)
    ctx.scaleBy(x: side / Metrics.agentOpticalSide, y: side / Metrics.agentOpticalSide)
    for batch in frame.batches {
      let shade = min(11, max(0, Int((batch.silver * 11).rounded())))
      ctx.setFillColor((dark ? darkMaterial : lightMaterial)[batch.layer * 12 + shade])
      ctx.setAlpha(batch.alpha)
      ctx.addPath(batch.path)
      ctx.fillPath()
    }
    for glint in frame.glints {
      ctx.setAlpha(glint.strength)
      ctx.drawRadialGradient(dark ? darkCorona : lightCorona,
        startCenter: glint.position, startRadius: 0,
        endCenter: glint.position, endRadius: glint.radius, options: [])
    }
    ctx.restoreGState()
  }
  private static func material(dark: Bool) -> [CGColor] {
    (0..<36).map { index in
      let s = Double(index % 12) / 11 * (dark ? 1 : 0.74)
      let body = Palette.agentBody(dark: dark, layer: index / 12)
      let rim = Palette.agentRim(dark: dark), silver = Palette.agentSilver(dark: dark)
      return s < 0.76 ? blend(body, rim, s / 0.76) : blend(rim, silver, (s - 0.76) / 0.24)
    }
  }
  private static let lightMaterial = material(dark: false)
  private static let darkMaterial = material(dark: true)
  private static func corona(dark: Bool) -> CGGradient {
    let silver = Palette.agentSilver(dark: dark)
    return CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: [
      silver.withAlphaComponent(0.8).cgColor, silver.withAlphaComponent(0.12).cgColor,
      silver.withAlphaComponent(0).cgColor,
    ] as CFArray, locations: [0, 0.3, 1])!
  }
  // CGGradient is immutable after construction; the canvases only read these cached gradients.
  nonisolated(unsafe) private static let lightCorona = corona(dark: false)
  nonisolated(unsafe) private static let darkCorona = corona(dark: true)
}

struct AgentParticleCanvas: View {
  let frame: AgentParticleGeometry.Frame
  let dark: Bool
  var side = AgentOptics.side
  var body: some View {
    Canvas { context, size in
      context.withCGContext { ctx in
        AgentOptics.paint(ctx, frame: frame, centre: CGPoint(x: size.width / 2, y: size.height / 2), side: side, dark: dark)
      }
    }.frame(width: side, height: side).accessibilityHidden(true)
  }
}

/// The optical drawing stays centred in the original title slot when the trace opens.
struct AgentWorkIndicator: View {
  @Environment(AgentWorkClock.self) private var clock
  @Environment(\.colorScheme) private var scheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 60.0, paused: !clock.isRunning || reduceMotion)) { timeline in
      AgentParticleCanvas(frame: clock.frame(at: timeline.date, reduced: reduceMotion), dark: scheme == .dark)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Agent 运行中")
    .accessibilityIdentifier("trace.liveIndicator")
  }
}
