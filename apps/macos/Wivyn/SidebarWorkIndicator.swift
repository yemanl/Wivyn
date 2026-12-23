import AppKit
import QuartzCore
import SwiftUI

/// One clock for all sidebar marks. Only the small indicators redraw on a display tick; the sidebar's rows and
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
    if let cachedTime, abs(time - cachedTime) < 0.008, reduced == cachedReduced, let cachedFrame { return cachedFrame }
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
///
/// Drawn on a lightweight `NSView` driven by `AnimationEngine.shared` (zero SwiftUI `TimelineView` invalidations
/// and zero per-frame offscreen Metal blur textures), preserving the exact vine morph and luminous sheen halo.
struct SidebarWorkIndicator: View {
  var open = false
  var compact = false
  var baselineOffset: CGFloat = Metrics.sidebarWorkBaseline
  @Environment(SidebarWorkClock.self) private var clock
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.appearsActive) private var appearsActive

  private var width: CGFloat {
    compact && open ? 14 : Metrics.sidebarWorkWidth
  }

  private var height: CGFloat {
    compact ? 18 : Metrics.sidebarRow
  }

  var body: some View {
    ZStack {
      if open {
        Text("O")
          .font(Typeface.ui(Metrics.ui, weight: .semibold))
          .foregroundStyle(Palette.petal)
          .transition(.opacity)
      } else {
        SidebarWorkLayerView(
          clock: clock,
          running: clock.isRunning && appearsActive && !reduceMotion,
          reduced: reduceMotion,
          baselineOffset: baselineOffset
        )
        .transition(.opacity)
      }
    }
    .frame(width: width, height: height)
    .fixedSize()
    .animation(Motion.leave, value: open)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(open ? "等你看" : "进行中")
  }
}

private struct SidebarWorkLayerView: NSViewRepresentable {
  let clock: SidebarWorkClock
  let running: Bool
  let reduced: Bool
  let baselineOffset: CGFloat

  func makeNSView(context: Context) -> HostView { HostView() }

  func updateNSView(_ view: HostView, context: Context) {
    view.configure(clock: clock, running: running, reduced: reduced, baselineOffset: baselineOffset)
  }

  static func dismantleNSView(_ view: HostView, coordinator: ()) {
    view.stop()
  }

  @MainActor
  final class HostView: NSView {
    private var clock: SidebarWorkClock?
    private var isRunning = false
    private var isReduced = false
    private var baselineOffset: CGFloat = Metrics.sidebarWorkBaseline
    private var engineToken: AnimationEngine.Token?
    private var lastDrawWall: CFTimeInterval = 0
    private var currentFrame: SidebarWorkGeometry.Frame?
    private var inkColor: CGColor = NSColor(Palette.wisteriaInk).cgColor
    private var haloColor: CGColor = NSColor(Palette.sidebarWorkLight).cgColor
    private var sheenGradient: CGGradient?

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override init(frame frameRect: NSRect) {
      super.init(frame: frameRect)
      wantsLayer = true
      layer?.backgroundColor = nil
      rebuildPalette()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidChangeEffectiveAppearance() {
      super.viewDidChangeEffectiveAppearance()
      rebuildPalette()
      needsDisplay = true
    }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      syncSubscription()
    }

    func configure(clock: SidebarWorkClock, running: Bool, reduced: Bool, baselineOffset: CGFloat) {
      let changed = self.clock !== clock || self.isReduced != reduced || abs(self.baselineOffset - baselineOffset) > 0.01
      self.clock = clock
      self.isRunning = running
      self.isReduced = reduced
      self.baselineOffset = baselineOffset
      syncSubscription()
      if changed || currentFrame == nil {
        currentFrame = clock.frame(at: .now, reduced: reduced)
        needsDisplay = true
      }
    }

    func stop() {
      if let token = engineToken {
        AnimationEngine.shared.unregister(token)
        engineToken = nil
      }
    }

    private func syncSubscription() {
      let shouldRun = isRunning && window != nil && !isReduced
      if shouldRun {
        guard engineToken == nil else { return }
        lastDrawWall = 0
        engineToken = AnimationEngine.shared.register { [weak self] _ in
          guard let self, self.isRunning, self.window != nil else { return false }
          let now = CACurrentMediaTime()
          // 45fps gives silky motion for a 10.8s vine loop while keeping CPU negligible even with multiple rows.
          guard now - self.lastDrawWall >= 0.021 else { return true }
          self.lastDrawWall = now
          guard !ScrollActivity.isScrolling, !self.visibleRect.isEmpty else { return true }
          self.currentFrame = self.clock?.frame(at: .now, reduced: self.isReduced)
          self.needsDisplay = true
          return true
        }
      } else {
        stop()
      }
    }

    private func rebuildPalette() {
      effectiveAppearance.performAsCurrentDrawingAppearance {
        inkColor = NSColor(Palette.wisteriaInk).cgColor
        let light = NSColor(Palette.sidebarWorkLight)
        let silver = NSColor(Palette.sidebarWorkSilver)
        haloColor = light.cgColor
        sheenGradient = CGGradient(
          colorsSpace: CGColorSpace(name: CGColorSpace.sRGB),
          colors: [
            light.withAlphaComponent(0).cgColor,
            light.withAlphaComponent(0.55).cgColor,
            light.cgColor,
            silver.cgColor,
            light.withAlphaComponent(0.85).cgColor,
            light.withAlphaComponent(0).cgColor,
          ] as CFArray,
          locations: [0, 0.32, 0.64, 0.78, 0.90, 1]
        )
      }
    }

    override func draw(_ dirtyRect: NSRect) {
      guard let ctx = NSGraphicsContext.current?.cgContext, let frame = currentFrame else { return }
      ctx.saveGState()
      ctx.translateBy(x: bounds.midX, y: bounds.midY + baselineOffset)

      ctx.setFillColor(inkColor)
      ctx.addPath(frame.path)
      ctx.fillPath()

      if let sheenGradient {
        let haloWidth = Metrics.sidebarWorkSheenBlur * 1.15
        ctx.setStrokeColor(haloColor)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        ctx.setLineWidth(haloWidth)
        for light in frame.sheen {
          ctx.setAlpha(light.opacity * 0.24)
          ctx.addPath(light.path)
          ctx.strokePath()

          ctx.saveGState()
          ctx.setAlpha(light.opacity)
          ctx.addPath(light.path)
          ctx.clip()
          ctx.drawLinearGradient(sheenGradient, start: light.start, end: light.end, options: [])
          ctx.restoreGState()
        }
      }

      ctx.restoreGState()
    }
  }
}
