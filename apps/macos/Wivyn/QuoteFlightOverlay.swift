import AppKit
import QuartzCore
import SwiftUI
import WivynKit

struct QuoteFlightOverlay: View {
  let coordinator: FlightCoordinator

  var body: some View {
    if coordinator.activeQuoteId != nil, let flight = coordinator.activeQuote {
      QuoteFlightLayerHost(
        flight: flight,
        sourceSnapshot: renderSourceSnapshot(for: flight),
        emblemSnapshot: renderEmblemSnapshot(),
        barSnapshot: renderBarSnapshot(for: flight),
        onComplete: { coordinator.finishQuote(flightId: flight.id) }
      )
      .allowsHitTesting(false)
      .id(flight.id)
    }
  }

  private func renderSourceSnapshot(for flight: FlightCoordinator.ActiveQuoteFlight) -> CGImage? {
    let scale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
    let textView = Text(flight.preview)
      .font(.system(size: Metrics.body))
      .tracking(Metrics.bodyTracking)
      .foregroundStyle(Palette.ink)
      .lineLimit(1)
      .truncationMode(.tail)
      .padding(.horizontal, 6)
      .frame(width: flight.startSize.width, height: flight.startSize.height, alignment: .leading)
    let renderer = ImageRenderer(content: textView)
    renderer.scale = scale
    return renderer.cgImage
  }

  /// Wivyn signature flying emblem: crisp white opening quote mark with a soft specular dew glint.
  private func renderEmblemSnapshot() -> CGImage? {
    let scale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
    let emblem = ZStack {
      // Subtle upper-left specular sheen so the wisteria orb feels like a tactile translucent bead
      Circle()
        .fill(
          RadialGradient(
            colors: [Palette.pureWhite.opacity(0.42), Palette.pureWhite.opacity(0)],
            center: UnitPoint(x: 0.30, y: 0.24),
            startRadius: 0.5,
            endRadius: 11
          )
        )
      Image(systemName: "quote.opening")
        .font(Typeface.ui(9.5, weight: .bold))
        .foregroundStyle(Palette.pureWhite.opacity(0.96))
        .shadow(color: Palette.scrim.opacity(0.14), radius: 1, y: 0.5)
    }
    .frame(width: 24, height: 24)
    let renderer = ImageRenderer(content: emblem)
    renderer.scale = scale
    return renderer.cgImage
  }

  private func renderBarSnapshot(for flight: FlightCoordinator.ActiveQuoteFlight) -> CGImage? {
    let scale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
    let barContent = HStack(alignment: .center, spacing: 8) {
      RoundedRectangle(cornerRadius: 0.75)
        .fill(Palette.petal)
        .frame(width: 1.5, height: 16)
      Text(flight.preview)
        .font(.system(size: Metrics.ui))
        .tracking(Metrics.bodyTracking)
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
        .truncationMode(.tail)
      Spacer(minLength: 8)
      Image(systemName: "xmark")
        .font(Typeface.ui(9.5, weight: .semibold))
        .foregroundStyle(Palette.ink3)
        .frame(width: 18, height: 18)
    }
    .padding(.horizontal, 9)
    .frame(width: flight.targetSize.width, height: flight.targetSize.height)

    let renderer = ImageRenderer(content: barContent)
    renderer.scale = scale
    return renderer.cgImage
  }
}

private struct QuoteFlightLayerHost: NSViewRepresentable {
  let flight: FlightCoordinator.ActiveQuoteFlight
  let sourceSnapshot: CGImage?
  let emblemSnapshot: CGImage?
  let barSnapshot: CGImage?
  let onComplete: @MainActor () -> Void

  func makeNSView(context: Context) -> FlippedHostView {
    let view = FlippedHostView()
    view.wantsLayer = true
    view.layer?.masksToBounds = false
    return view
  }

  func updateNSView(_ nsView: FlippedHostView, context: Context) {
    guard !context.coordinator.started else { return }
    context.coordinator.started = true
    context.coordinator.startFlight(
      in: nsView,
      flight: flight,
      sourceSnapshot: sourceSnapshot,
      emblemSnapshot: emblemSnapshot,
      barSnapshot: barSnapshot,
      onComplete: onComplete
    )
  }

  func makeCoordinator() -> Coordinator { Coordinator() }

  final class FlippedHostView: NSView {
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
  }

  @MainActor final class Coordinator {
    var started = false

    private static func blendedColor(_ a: NSColor, _ b: NSColor, t: CGFloat) -> CGColor {
      Palette.blend(a, b, t: t)
    }

    func startFlight(
      in host: NSView,
      flight: FlightCoordinator.ActiveQuoteFlight,
      sourceSnapshot: CGImage?,
      emblemSnapshot: CGImage?,
      barSnapshot: CGImage?,
      onComplete: @escaping @MainActor () -> Void
    ) {
      guard let root = host.layer else {
        onComplete()
        return
      }

      let backingScale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
      let dotSize: CGFloat = 22

      // A) Origin pluck ripple ring: left behind at the transcript selection as text lifts off the page.
      let pluckRing = CALayer()
      pluckRing.position = flight.startCenter
      pluckRing.bounds = CGRect(origin: .zero, size: flight.startSize)
      pluckRing.cornerRadius = 7
      pluckRing.cornerCurve = .continuous
      pluckRing.borderWidth = 1.25
      pluckRing.borderColor = NSColor(Palette.wisteria).withAlphaComponent(0.55).cgColor
      pluckRing.backgroundColor = NSColor(Palette.wisteriaSoft).withAlphaComponent(0.35).cgColor
      pluckRing.opacity = 0
      root.addSublayer(pluckRing)

      // B) Composer impact ripple halo: bursts horizontally from the strike point when the orb hits composer.
      let impactRing = CALayer()
      impactRing.position = flight.targetCenter
      impactRing.bounds = CGRect(x: 0, y: 0, width: 24, height: 10)
      impactRing.cornerRadius = 5
      impactRing.cornerCurve = .continuous
      impactRing.borderWidth = 1.4
      impactRing.borderColor = NSColor(Palette.wisteria).withAlphaComponent(0.50).cgColor
      impactRing.backgroundColor = NSColor(Palette.wisteriaSoft).withAlphaComponent(0.28).cgColor
      impactRing.opacity = 0
      root.addSublayer(impactRing)

      // C) 3 trailing wisteria stardust motes behind the flying quote orb.
      let trailSpecs: [(size: CGFloat, lag: Int, maxAlpha: Double)] = [
        (8.0, 2, 0.44),
        (5.5, 4, 0.28),
        (3.5, 6, 0.16),
      ]
      let trailLayers: [CALayer] = trailSpecs.map { spec in
        let mote = CALayer()
        mote.bounds = CGRect(x: 0, y: 0, width: spec.size, height: spec.size)
        mote.cornerRadius = spec.size * 0.5
        mote.backgroundColor = NSColor(Palette.petal).cgColor
        mote.opacity = 0
        root.addSublayer(mote)
        return mote
      }

      // 1) Outer container layer: moves along the 3-stage trajectory with rotation and floating shadow.
      let containerLayer = CALayer()
      containerLayer.bounds = .zero
      containerLayer.position = flight.targetCenter
      containerLayer.opacity = 0
      containerLayer.masksToBounds = false
      containerLayer.shadowColor = NSColor(Palette.wisteriaInk).withAlphaComponent(0.45).cgColor
      containerLayer.shadowRadius = 11
      containerLayer.shadowOffset = CGSize(width: 0, height: 5)
      containerLayer.shadowOpacity = 0
      root.addSublayer(containerLayer)

      // 2) Morphing shell layer: lifts -> condenses into wisteria bead -> squashes & blooms into quote bar.
      let shellLayer = CALayer()
      shellLayer.position = .zero
      shellLayer.bounds = CGRect(origin: .zero, size: flight.targetSize)
      shellLayer.cornerRadius = Metrics.smallRadius
      shellLayer.cornerCurve = .continuous
      shellLayer.borderColor = Palette.nsPureWhite.withAlphaComponent(0.42).cgColor
      shellLayer.borderWidth = 0
      shellLayer.masksToBounds = true
      containerLayer.addSublayer(shellLayer)

      // 3) Source excerpt text layer (centered inside shell, lifts and fades out while condensing).
      let sourceLayer = CALayer()
      sourceLayer.bounds = CGRect(origin: .zero, size: flight.startSize)
      sourceLayer.position = CGPoint(x: flight.targetSize.width / 2, y: flight.targetSize.height / 2)
      sourceLayer.contents = sourceSnapshot
      sourceLayer.contentsGravity = .center
      sourceLayer.contentsScale = backingScale
      sourceLayer.opacity = 0
      shellLayer.addSublayer(sourceLayer)

      // 4) Custom Wivyn `❝` quote emblem + dew sheen centered inside the orb during Stage 1b & Stage 2.
      let emblemLayer = CALayer()
      emblemLayer.bounds = CGRect(x: 0, y: 0, width: 24, height: 24)
      emblemLayer.position = CGPoint(x: flight.targetSize.width / 2, y: flight.targetSize.height / 2)
      emblemLayer.contents = emblemSnapshot
      emblemLayer.contentsGravity = .center
      emblemLayer.contentsScale = backingScale
      emblemLayer.opacity = 0
      shellLayer.addSublayer(emblemLayer)

      // 5) Final quote bar content layer (centered inside shell, blooms in during Stage 3 expansion).
      let barLayer = CALayer()
      barLayer.bounds = CGRect(origin: .zero, size: flight.targetSize)
      barLayer.position = CGPoint(x: flight.targetSize.width / 2, y: flight.targetSize.height / 2)
      barLayer.contents = barSnapshot
      barLayer.contentsGravity = .center
      barLayer.contentsScale = backingScale
      barLayer.opacity = 0
      shellLayer.addSublayer(barLayer)

      let startSurface = NSColor(Palette.wisteriaSoft)
      let dotSurface = NSColor(Palette.wisteria)
      let endSurface = NSColor(Palette.well).withAlphaComponent(0.76)

      let steps = 64
      var keyTimes: [NSNumber] = []
      var positions: [NSValue] = []
      var rawPoints: [CGPoint] = []
      var rotations: [NSNumber] = []
      var opacities: [NSNumber] = []
      var shadows: [NSNumber] = []
      var shellBounds: [NSValue] = []
      var shellCorners: [NSNumber] = []
      var shellColors: [CGColor] = []
      var shellBorders: [NSNumber] = []
      var childCenters: [NSValue] = []
      var sourceOpacities: [NSNumber] = []
      var sourceScales: [NSNumber] = []
      var emblemOpacities: [NSNumber] = []
      var emblemScales: [NSNumber] = []
      var barOpacities: [NSNumber] = []
      var pluckRingBounds: [NSValue] = []
      var pluckRingOpacities: [NSNumber] = []
      var impactRingBounds: [NSValue] = []
      var impactRingCorners: [NSNumber] = []
      var impactRingOpacities: [NSNumber] = []
      var trailStrengths: [Double] = []

      for i in 0...steps {
        let p = Double(i) / Double(steps)
        let m = QuoteFlightMetrics.evaluate(
          progress: p,
          startWidth: flight.startSize.width,
          startHeight: flight.startSize.height,
          dotSize: dotSize,
          targetWidth: flight.targetSize.width,
          targetHeight: flight.targetSize.height,
          arcLift: 18
        )

        let x = flight.startCenter.x + (flight.targetCenter.x - flight.startCenter.x) * m.horizontalProgress
        let y = flight.startCenter.y + (flight.targetCenter.y - flight.startCenter.y) * m.verticalProgress + m.arcOffsetY
        let pt = CGPoint(x: x, y: y)
        rawPoints.append(pt)

        keyTimes.append(NSNumber(value: p))
        positions.append(NSValue(point: NSPoint(x: x, y: y)))
        rotations.append(NSNumber(value: m.rotationRadians))
        opacities.append(NSNumber(value: m.opacity))
        shadows.append(NSNumber(value: m.shadowOpacity))

        let rect = CGRect(x: 0, y: 0, width: m.width, height: m.height)
        shellBounds.append(NSValue(rect: rect))
        shellCorners.append(NSNumber(value: m.cornerRadius))
        shellBorders.append(NSNumber(value: 0.9 * m.dotColorMix))
        childCenters.append(NSValue(point: NSPoint(x: m.width * 0.5, y: m.height * 0.5)))

        let baseColor = m.stage == .expand ? endSurface : startSurface
        shellColors.append(Self.blendedColor(baseColor, dotSurface, t: CGFloat(m.dotColorMix)))

        sourceOpacities.append(NSNumber(value: m.sourceTextOpacity))
        sourceScales.append(NSNumber(value: 0.78 + 0.22 * m.sourceTextOpacity))

        emblemOpacities.append(NSNumber(value: m.emblemOpacity))
        emblemScales.append(NSNumber(value: m.emblemScale))
        barOpacities.append(NSNumber(value: m.barContentOpacity))
        trailStrengths.append(m.trailOpacity)

        // Pluck ripple ring at startCenter
        let pr = Easing.easeOutCubic.evaluate(m.pluckRippleProgress)
        let pluckW = flight.startSize.width + 18 * pr
        let pluckH = flight.startSize.height + 10 * pr
        pluckRingBounds.append(NSValue(rect: CGRect(x: 0, y: 0, width: pluckW, height: pluckH)))
        let pluckAlpha = m.pluckRippleProgress > 0 && m.pluckRippleProgress < 1
          ? sin(.pi * min(1, m.pluckRippleProgress * 1.15)) * (1.0 - pr) * 0.85
          : 0
        pluckRingOpacities.append(NSNumber(value: pluckAlpha))

        // Impact ripple halo at targetCenter
        let ir = Easing.easeOutQuint.evaluate(m.impactRippleProgress)
        let impactW = 24 + (flight.targetSize.width * 0.72) * ir
        let impactH = 10 + 26 * ir
        impactRingBounds.append(NSValue(rect: CGRect(x: 0, y: 0, width: impactW, height: impactH)))
        impactRingCorners.append(NSNumber(value: min(impactH * 0.5, 11)))
        let impactAlpha = m.impactRippleProgress > 0 && m.impactRippleProgress < 1
          ? (1.0 - ir) * 0.85
          : 0
        impactRingOpacities.append(NSNumber(value: impactAlpha))
      }

      let dur = flight.duration

      CATransaction.begin()
      CATransaction.setCompletionBlock { [weak containerLayer, weak pluckRing, weak impactRing] in
        containerLayer?.removeFromSuperlayer()
        pluckRing?.removeFromSuperlayer()
        impactRing?.removeFromSuperlayer()
        for mote in trailLayers { mote.removeFromSuperlayer() }
        Task { @MainActor in onComplete() }
      }

      func makeKeyframe(_ keyPath: String, values: [Any], holdFinal: Bool = false) -> CAKeyframeAnimation {
        let anim = CAKeyframeAnimation(keyPath: keyPath)
        anim.values = values
        anim.keyTimes = keyTimes
        anim.duration = dur
        if holdFinal {
          anim.fillMode = .forwards
          anim.isRemovedOnCompletion = false
        }
        return anim
      }

      pluckRing.add(makeKeyframe("bounds", values: pluckRingBounds), forKey: "quote.pluckBounds")
      pluckRing.add(makeKeyframe("opacity", values: pluckRingOpacities, holdFinal: true), forKey: "quote.pluckOpacity")

      impactRing.add(makeKeyframe("bounds", values: impactRingBounds), forKey: "quote.impactBounds")
      impactRing.add(makeKeyframe("cornerRadius", values: impactRingCorners), forKey: "quote.impactCorner")
      impactRing.add(makeKeyframe("opacity", values: impactRingOpacities, holdFinal: true), forKey: "quote.impactOpacity")

      for (idx, mote) in trailLayers.enumerated() {
        let spec = trailSpecs[idx]
        var motePositions: [NSValue] = []
        var moteOpacities: [NSNumber] = []
        for i in 0...steps {
          let lagged = rawPoints[max(0, i - spec.lag)]
          motePositions.append(NSValue(point: NSPoint(x: lagged.x, y: lagged.y)))
          moteOpacities.append(NSNumber(value: trailStrengths[i] * spec.maxAlpha))
        }
        mote.add(makeKeyframe("position", values: motePositions), forKey: "quote.trailPos.\(idx)")
        mote.add(makeKeyframe("opacity", values: moteOpacities, holdFinal: true), forKey: "quote.trailAlpha.\(idx)")
      }

      containerLayer.add(makeKeyframe("position", values: positions), forKey: "quote.pos")
      containerLayer.add(makeKeyframe("transform.rotation.z", values: rotations), forKey: "quote.rot")
      containerLayer.add(makeKeyframe("opacity", values: opacities, holdFinal: true), forKey: "quote.opacity")
      containerLayer.add(makeKeyframe("shadowOpacity", values: shadows), forKey: "quote.shadow")

      shellLayer.add(makeKeyframe("bounds", values: shellBounds, holdFinal: true), forKey: "quote.bounds")
      shellLayer.add(makeKeyframe("cornerRadius", values: shellCorners, holdFinal: true), forKey: "quote.corner")
      shellLayer.add(makeKeyframe("backgroundColor", values: shellColors, holdFinal: true), forKey: "quote.bg")
      shellLayer.add(makeKeyframe("borderWidth", values: shellBorders, holdFinal: true), forKey: "quote.border")

      sourceLayer.add(makeKeyframe("position", values: childCenters), forKey: "quote.srcPos")
      sourceLayer.add(makeKeyframe("opacity", values: sourceOpacities, holdFinal: true), forKey: "quote.srcOpacity")
      sourceLayer.add(makeKeyframe("transform.scale", values: sourceScales), forKey: "quote.srcScale")

      emblemLayer.add(makeKeyframe("position", values: childCenters), forKey: "quote.embPos")
      emblemLayer.add(makeKeyframe("opacity", values: emblemOpacities, holdFinal: true), forKey: "quote.embOpacity")
      emblemLayer.add(makeKeyframe("transform.scale", values: emblemScales), forKey: "quote.embScale")

      barLayer.add(makeKeyframe("position", values: childCenters, holdFinal: true), forKey: "quote.barPos")
      barLayer.add(makeKeyframe("opacity", values: barOpacities, holdFinal: true), forKey: "quote.barOpacity")

      CATransaction.commit()
    }
  }
}
