import AppKit
import QuartzCore
import SwiftUI
import Synchronization

enum AgentOptics {
  static let side = Metrics.agentMarkSide

  private struct MoodPaletteKey: Hashable, Sendable {
    let dark: Bool
    let warmthBucket: Int
  }

  private struct MoodPalette: @unchecked Sendable {
    let materials: [CGColor]
    let corona: CGGradient?
  }

  private static let moodCache = Mutex<[MoodPaletteKey: MoodPalette]>([:])

  static func blend(_ a: NSColor, _ b: NSColor, _ t: Double) -> CGColor {
    let a = a.usingColorSpace(.sRGB)!, b = b.usingColorSpace(.sRGB)!
    return CGColor(srgbRed: a.redComponent + (b.redComponent - a.redComponent) * t,
      green: a.greenComponent + (b.greenComponent - a.greenComponent) * t,
      blue: a.blueComponent + (b.blueComponent - a.blueComponent) * t, alpha: 1)
  }

  private static func moodPalette(dark: Bool, warmth: Double) -> MoodPalette {
    let bucket = Int((warmth * 100).rounded())
    let key = MoodPaletteKey(dark: dark, warmthBucket: bucket)
    if let hit = moodCache.withLock({ $0[key] }) { return hit }
    let w = Double(bucket) / 100.0
    let pearlMix = max(0, min(1, (w - 0.35) / 0.65))
    let hueShift = (w - 0.5) * 16.0
    let silverColor = NSColor.oklch((
      dark ? 0.985 : 0.945,
      dark ? 0.012 + pearlMix * 0.016 : 0.026 + pearlMix * 0.018,
      290.0 + pearlMix * 10.0
    ))
    let rimColor = NSColor.oklch((
      dark ? 0.88 : 0.58,
      dark ? 0.072 : 0.130,
      292.0 + hueShift
    ))
    let bodies: [NSColor] = (0..<3).map { layer in
      NSColor.oklch((
        dark ? 0.64 + Double(layer) * 0.078 : 0.365 + Double(layer) * 0.022,
        dark ? 0.105 : 0.138,
        293.0 + hueShift
      ))
    }
    let materials: [CGColor] = (0..<36).map { index in
      let s = Double(index % 12) / 11 * (dark ? 1.0 : 0.74)
      let body = bodies[index / 12]
      return s < 0.76
        ? blend(body, rimColor, s / 0.76)
        : blend(rimColor, silverColor, (s - 0.76) / 0.24)
    }
    let corona = CGGradient(
      colorsSpace: CGColorSpace(name: CGColorSpace.sRGB),
      colors: [
        silverColor.withAlphaComponent(0.82).cgColor,
        silverColor.withAlphaComponent(0.13).cgColor,
        silverColor.withAlphaComponent(0).cgColor,
      ] as CFArray,
      locations: [0, 0.3, 1]
    )
    let built = MoodPalette(materials: materials, corona: corona)
    moodCache.withLock { cache in
      if cache.count >= 64 { cache.removeAll(keepingCapacity: true) }
      cache[key] = built
    }
    return built
  }

  static func paint(
    _ ctx: CGContext,
    frame: AgentParticleGeometry.Frame,
    centre: CGPoint,
    side: CGFloat,
    dark: Bool,
    mood: MoodOpticsProfile = .neutral
  ) {
    ctx.saveGState()
    ctx.translateBy(x: centre.x, y: centre.y)
    ctx.scaleBy(x: side / Metrics.agentOpticalSide, y: side / Metrics.agentOpticalSide)
    let useMood = abs(mood.warmth - 0.5) > 0.04
    let materials: [CGColor]
    let coronaGradient: CGGradient?
    if !useMood {
      materials = dark ? darkMaterial : lightMaterial
      coronaGradient = dark ? darkCorona : lightCorona
    } else {
      let cached = moodPalette(dark: dark, warmth: mood.warmth)
      materials = cached.materials
      coronaGradient = cached.corona
    }
    for batch in frame.batches {
      let shade = min(11, max(0, Int((batch.silver * 11).rounded())))
      ctx.setFillColor(materials[batch.layer * 12 + shade])
      ctx.setAlpha(batch.alpha)
      ctx.addPath(batch.path)
      ctx.fillPath()
    }
    if let coronaGradient {
      for glint in frame.glints {
        ctx.setAlpha(glint.strength)
        ctx.drawRadialGradient(coronaGradient,
          startCenter: glint.position, startRadius: 0,
          endCenter: glint.position, endRadius: glint.radius, options: [])
      }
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
  var mood: MoodOpticsProfile = .neutral
  var body: some View {
    Canvas { context, size in
      context.withCGContext { ctx in
        AgentOptics.paint(ctx, frame: frame, centre: CGPoint(x: size.width / 2, y: size.height / 2), side: side, dark: dark, mood: mood)
      }
    }.frame(width: side, height: side).accessibilityHidden(true)
  }
}

/// The optical drawing stays centred in the original title slot when the trace opens.
/// Driven directly on an `NSView` via `AnimationEngine.shared` so 60fps particle animation never invalidates
/// SwiftUI's `AttributeGraph` or enclosing `ScrollView` layout.
struct AgentWorkIndicator: View {
  @Environment(Session.self) private var session
  @Environment(AgentWorkClock.self) private var clock
  @Environment(\.colorScheme) private var scheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    AgentWorkLayerView(
      clock: clock,
      running: clock.isRunning && !reduceMotion,
      reduced: reduceMotion,
      dark: scheme == .dark,
      mood: session.moodOptics
    )
    .frame(width: AgentOptics.side, height: AgentOptics.side)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Agent 运行中")
    .accessibilityIdentifier("trace.liveIndicator")
  }
}

private struct AgentWorkLayerView: NSViewRepresentable {
  let clock: AgentWorkClock
  let running: Bool
  let reduced: Bool
  let dark: Bool
  let mood: MoodOpticsProfile

  func makeNSView(context: Context) -> HostView { HostView() }

  func updateNSView(_ view: HostView, context: Context) {
    view.configure(clock: clock, running: running, reduced: reduced, dark: dark, mood: mood)
  }

  static func dismantleNSView(_ view: HostView, coordinator: ()) {
    view.stop()
  }

  @MainActor
  final class HostView: NSView {
    private var clock: AgentWorkClock?
    private var isRunning = false
    private var isReduced = false
    private var isDark = false
    private var mood: MoodOpticsProfile = .neutral
    private var engineToken: AnimationEngine.Token?
    private var lastDrawWall: CFTimeInterval = 0
    private var currentFrame: AgentParticleGeometry.Frame?

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override init(frame frameRect: NSRect) {
      super.init(frame: frameRect)
      wantsLayer = true
      layer?.backgroundColor = nil
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      syncSubscription()
    }

    func configure(
      clock: AgentWorkClock,
      running: Bool,
      reduced: Bool,
      dark: Bool,
      mood: MoodOpticsProfile
    ) {
      let visualChanged = self.clock !== clock
        || self.isReduced != reduced
        || self.isDark != dark
        || self.mood != mood
      self.clock = clock
      self.isRunning = running
      self.isReduced = reduced
      self.isDark = dark
      self.mood = mood
      syncSubscription()
      if visualChanged || currentFrame == nil {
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
          // Cap at 60fps (16ms) to preserve smooth grain motion without redundant 120Hz CPU geometry work.
          guard now - self.lastDrawWall >= 0.0155 else { return true }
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

    override func draw(_ dirtyRect: NSRect) {
      guard let ctx = NSGraphicsContext.current?.cgContext, let frame = currentFrame else { return }
      AgentOptics.paint(
        ctx,
        frame: frame,
        centre: CGPoint(x: bounds.midX, y: bounds.midY),
        side: min(bounds.width, bounds.height),
        dark: isDark,
        mood: mood
      )
    }
  }
}
