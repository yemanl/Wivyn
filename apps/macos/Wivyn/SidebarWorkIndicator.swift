import SwiftUI

/// One clock for all sidebar marks. Only the small canvases redraw on a display tick; the sidebar's rows and
/// text do not. Backgrounding or hiding the sidebar freezes the clock, so returning resumes the same gesture.
@MainActor @Observable
final class SidebarWorkClock {
  private(set) var isRunning = false
  @ObservationIgnored private var elapsed = 0.0
  @ObservationIgnored private var started = Date.now
  @ObservationIgnored private var cachedTime: TimeInterval?
  @ObservationIgnored private var cachedReduced = false
  @ObservationIgnored private var cachedFrame: SidebarWorkGeometry.Frame?

  func setRunning(_ running: Bool, at date: Date = .now) {
    guard running != isRunning else { return }
    if isRunning { elapsed += max(0, date.timeIntervalSince(started)) }
    started = date
    isRunning = running
  }

  func frame(at date: Date, reduced: Bool) -> SidebarWorkGeometry.Frame {
    let time = reduced ? 0 : elapsed + (isRunning ? max(0, date.timeIntervalSince(started)) : 0)
    if time == cachedTime, reduced == cachedReduced, let cachedFrame { return cachedFrame }
    let frame = SidebarWorkGeometry.frame(at: time, scale: Metrics.sidebarWorkScale,
      minimumWidth: Metrics.sidebarWorkHairline, sheenLength: reduced ? 0 : Metrics.sidebarWorkSheenLength)
    cachedTime = time
    cachedReduced = reduced
    cachedFrame = frame
    return frame
  }
}

/// A W unthreads into the app's vine and returns, with pointed petals, tapered ends and a reinforced hairline for
/// 24 × 28 pt. Ended unseen keeps the existing still O. Reduced motion holds the W instead of deforming it.
struct SidebarWorkIndicator: View {
  var open = false
  @Environment(SidebarWorkClock.self) private var clock
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.appearsActive) private var appearsActive
  @State private var visible = false

  var body: some View {
    ZStack {
      if open {
        Text("O")
          .font(.system(size: Metrics.ui, weight: .semibold))
          .foregroundStyle(Palette.petal)
          .transition(.opacity)
      } else {
        TimelineView(.animation(minimumInterval: 1.0 / 60.0, paused: !visible || !appearsActive || !clock.isRunning || reduceMotion)) { timeline in
          let frame = clock.frame(at: timeline.date, reduced: reduceMotion)
          Canvas { context, size in
            context.translateBy(x: size.width / 2, y: size.height / 2 + Metrics.sidebarWorkBaseline)
            context.fill(Path(frame.path), with: .color(Palette.wisteriaInk))
            for light in frame.sheen {
              let shading = GraphicsContext.Shading.linearGradient(Self.sheen, startPoint: light.start, endPoint: light.end)
              context.drawLayer { halo in
                halo.opacity = light.opacity * 0.38
                halo.addFilter(.blur(radius: Metrics.sidebarWorkSheenBlur))
                halo.fill(Path(light.path), with: shading)
              }
              var ink = context
              ink.opacity = light.opacity
              ink.fill(Path(light.path), with: shading)
            }
          }
        }
        .transition(.opacity)
      }
    }
    .frame(width: Metrics.sidebarWorkWidth, height: Metrics.sidebarRow)
    .fixedSize()
    .animation(Motion.leave, value: open)
    .onAppear { visible = true }
    .onDisappear { visible = false }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(open ? "等你看" : "进行中")
  }

  private static let sheen = Gradient(stops: [
    .init(color: Palette.sidebarWorkLight.opacity(0), location: 0),
    .init(color: Palette.sidebarWorkLight.opacity(0.55), location: 0.32),
    .init(color: Palette.sidebarWorkLight, location: 0.64),
    .init(color: Palette.sidebarWorkSilver, location: 0.78),
    .init(color: Palette.sidebarWorkLight.opacity(0.85), location: 0.90),
    .init(color: Palette.sidebarWorkLight.opacity(0), location: 1),
  ])
}
