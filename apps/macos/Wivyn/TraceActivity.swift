import AppKit
import QuartzCore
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
  @State private var scrolling = false
  @State private var scrollToken: UUID?

  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: !clock.isRunning || systemReduced || scrolling)) { timeline in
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
    .onAppear {
      guard scrollToken == nil else { return }
      scrollToken = ScrollActivity.addObserver { active in
        if scrolling != active { scrolling = active }
      }
    }
    .onDisappear {
      if let token = scrollToken {
        ScrollActivity.removeObserver(token)
        scrollToken = nil
      }
    }
  }
}

/// A reflection crosses the running tool's symbol, composited on Core Animation's Render Server
/// (`CAGradientLayer` + `CAKeyframeAnimation`) with zero per-frame main-thread work.
struct TraceToolSheen: View {
  @Environment(\.accessibilityReduceMotion) private var systemReduced
  @Environment(AgentWorkClock.self) private var clock

  var body: some View {
    SheenSweepLayerView(
      isRunning: clock.isRunning && !systemReduced,
      period: Metrics.traceFlowPeriod,
      sweepDuration: 1.1,
      bandWidth: nil,
      silverOpacity: 1.0
    )
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

/// GPU-composited horizontal sheen band driven by `CAKeyframeAnimation` on `CAGradientLayer`.
/// Runs entirely on macOS's Render Server so shimmer & sheen effects consume 0% main-thread CPU.
struct SheenSweepLayerView: NSViewRepresentable {
  let isRunning: Bool
  let period: Double
  let sweepDuration: Double
  let bandWidth: CGFloat?
  let silverOpacity: Double

  func makeNSView(context: Context) -> SheenLayerHostView {
    SheenLayerHostView()
  }

  func updateNSView(_ view: SheenLayerHostView, context: Context) {
    view.configure(
      isRunning: isRunning,
      period: period * max(Motion.slow, 0.01),
      sweepDuration: sweepDuration * max(Motion.slow, 0.01),
      bandWidth: bandWidth,
      silverOpacity: silverOpacity
    )
  }

  static func dismantleNSView(_ view: SheenLayerHostView, coordinator: ()) {
    view.stop()
  }

  @MainActor
  final class SheenLayerHostView: NSView {
    private static let animKey = "wivyn.sheen.sweep"
    private let bandLayer = CAGradientLayer()

    private var isRunning = false
    private var period: Double = Metrics.traceFlowPeriod
    private var sweepDuration: Double = Metrics.traceFlowPeriod
    private var fixedBandWidth: CGFloat?
    private var silverOpacity: Double = 0.60
    private var lastBoundsSize: CGSize = .zero
    private var activeConfigSignature: String = ""

    override var isFlipped: Bool { true }

    override init(frame frameRect: NSRect) {
      super.init(frame: frameRect)
      wantsLayer = true
      layer?.masksToBounds = true
      layer?.backgroundColor = nil
      bandLayer.startPoint = CGPoint(x: 0, y: 0.5)
      bandLayer.endPoint = CGPoint(x: 1, y: 0.5)
      bandLayer.locations = [0, 0.5, 1]
      bandLayer.isHidden = true
      layer?.addSublayer(bandLayer)
      updateColors()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidChangeEffectiveAppearance() {
      super.viewDidChangeEffectiveAppearance()
      updateColors()
    }

    override func layout() {
      super.layout()
      if lastBoundsSize != bounds.size {
        lastBoundsSize = bounds.size
        syncAnimation(force: true)
      }
    }

    func configure(
      isRunning: Bool,
      period: Double,
      sweepDuration: Double,
      bandWidth: CGFloat?,
      silverOpacity: Double
    ) {
      let colorChanged = abs(self.silverOpacity - silverOpacity) > 0.001
      self.isRunning = isRunning
      self.period = max(0.1, period)
      self.sweepDuration = min(max(0.05, sweepDuration), self.period)
      self.fixedBandWidth = bandWidth
      self.silverOpacity = silverOpacity
      if colorChanged {
        updateColors()
      }
      syncAnimation(force: false)
    }

    func stop() {
      bandLayer.removeAnimation(forKey: Self.animKey)
      bandLayer.isHidden = true
      activeConfigSignature = ""
    }

    private func updateColors() {
      effectiveAppearance.performAsCurrentDrawingAppearance {
        let silver = NSColor(Palette.agentFlowSilver).withAlphaComponent(silverOpacity).cgColor
        let clear = NSColor(Palette.agentFlowSilver).withAlphaComponent(0).cgColor
        bandLayer.colors = [clear, silver, clear]
      }
    }

    private func syncAnimation(force: Bool) {
      guard isRunning, bounds.width > 0.5, bounds.height > 0.5 else {
        if !bandLayer.isHidden || bandLayer.animation(forKey: Self.animKey) != nil {
          CATransaction.begin()
          CATransaction.setDisableActions(true)
          bandLayer.removeAnimation(forKey: Self.animKey)
          bandLayer.isHidden = true
          CATransaction.commit()
          activeConfigSignature = ""
        }
        return
      }

      let width = fixedBandWidth ?? max(4, bounds.width * 0.6)
      let signature = "\(Int(bounds.width.rounded()))x\(Int(bounds.height.rounded()))-\(Int(width.rounded()))-\(period)-\(sweepDuration)"
      guard force || signature != activeConfigSignature || bandLayer.animation(forKey: Self.animKey) == nil else {
        return
      }
      activeConfigSignature = signature

      let startX = -width * 0.5
      let endX = bounds.width + width * 0.5

      CATransaction.begin()
      CATransaction.setDisableActions(true)
      bandLayer.isHidden = false
      bandLayer.frame = CGRect(x: startX - width * 0.5, y: 0, width: width, height: bounds.height)
      bandLayer.position = CGPoint(x: startX, y: bounds.height * 0.5)
      CATransaction.commit()

      let sweepFraction = min(max(sweepDuration / period, 0.01), 1.0)
      let anim = CAKeyframeAnimation(keyPath: "position.x")
      if sweepFraction >= 0.999 {
        anim.values = [startX, endX]
        anim.keyTimes = [0, 1]
      } else {
        anim.values = [startX, endX, endX]
        anim.keyTimes = [0, NSNumber(value: sweepFraction), 1]
      }
      anim.duration = period
      anim.repeatCount = .infinity
      anim.calculationMode = .linear
      anim.isRemovedOnCompletion = false

      bandLayer.removeAnimation(forKey: Self.animKey)
      bandLayer.add(anim, forKey: Self.animKey)
    }
  }
}
