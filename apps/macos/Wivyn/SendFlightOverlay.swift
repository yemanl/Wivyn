import AppKit
import QuartzCore
import SwiftUI
import WivynKit

struct SendFlightOverlay<BubbleContent: View>: View {
  let coordinator: FlightCoordinator
  @ViewBuilder let bubbleContent: (TranscriptItem.Message) -> BubbleContent

  var body: some View {
    if coordinator.activeFlightOverlayId != nil, let flight = coordinator.active {
      SendFlightLayerHost(
        flight: flight,
        bubbleSnapshot: renderBubbleSnapshot(for: flight),
        sourceSnapshot: renderSourceSnapshot(for: flight),
        emblemSnapshot: renderArrowEmblem(),
        onComplete: { coordinator.finish(flightId: flight.id) }
      )
      .allowsHitTesting(false)
      .id(flight.id)
    }
  }

  private func renderBubbleSnapshot(for flight: FlightCoordinator.ActiveFlight) -> CGImage? {
    let scale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
    let view = bubbleContent(flight.message)
      .frame(width: flight.targetFrame.width, height: flight.targetFrame.height, alignment: .trailing)
    let renderer = ImageRenderer(content: view)
    renderer.scale = scale
    return renderer.cgImage
  }

  private func renderSourceSnapshot(for flight: FlightCoordinator.ActiveFlight) -> CGImage? {
    let trimmed = flight.message.text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    let singleLine = trimmed.replacingOccurrences(of: #"\s*\n+\s*"#, with: " ", options: .regularExpression)
    let scale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
    let view = Text(singleLine)
      .font(.system(size: Metrics.body))
      .tracking(Metrics.bodyTracking)
      .foregroundStyle(Palette.inkBody)
      .lineLimit(1)
      .truncationMode(.tail)
      .frame(width: flight.startSize.width, height: flight.startSize.height, alignment: .leading)
    let renderer = ImageRenderer(content: view)
    renderer.scale = scale
    return renderer.cgImage
  }

  /// Faceted Wivyn jewel-like wisteria orb emblem: radial depth + specular dew glint + rim light + crisp upward arrow.
  private func renderArrowEmblem() -> CGImage? {
    let scale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
    let emblem = ZStack {
      Circle()
        .fill(
          RadialGradient(
            colors: [
              Palette.pureWhite.opacity(0.32),
              Palette.wisteria.opacity(0.0),
              Palette.wisteriaInk.opacity(0.32),
            ],
            center: UnitPoint(x: 0.32, y: 0.24),
            startRadius: 1,
            endRadius: 13
          )
        )
      Ellipse()
        .fill(Palette.pureWhite.opacity(0.46))
        .frame(width: 8, height: 4.5)
        .rotationEffect(.degrees(-28))
        .offset(x: -4, y: -6)
        .blur(radius: 0.8)
      Circle()
        .strokeBorder(
          LinearGradient(
            colors: [Palette.pureWhite.opacity(0.55), Palette.pureWhite.opacity(0.08), Palette.petal.opacity(0.45)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
          ),
          lineWidth: 0.85
        )
      Image(systemName: "arrow.up")
        .font(Typeface.ui(10.5, weight: .bold))
        .foregroundStyle(Palette.pureWhite.opacity(0.98))
        .shadow(color: Palette.wisteriaInk.opacity(0.38), radius: 1.5, y: 0.8)
    }
    .frame(width: 24, height: 24)
    let renderer = ImageRenderer(content: emblem)
    renderer.scale = scale
    return renderer.cgImage
  }
}

private struct SendFlightLayerHost: NSViewRepresentable {
  let flight: FlightCoordinator.ActiveFlight
  let bubbleSnapshot: CGImage?
  let sourceSnapshot: CGImage?
  let emblemSnapshot: CGImage?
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
      bubbleSnapshot: bubbleSnapshot,
      sourceSnapshot: sourceSnapshot,
      emblemSnapshot: emblemSnapshot,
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

    private static func blendedColor(_ a: NSColor, _ b: NSColor, t: CGFloat, colorSpace: NSColorSpace) -> CGColor {
      let clamped = min(max(t, 0), 1)
      if clamped <= 0.001 { return a.cgColor }
      if clamped >= 0.999 { return b.cgColor }
      let c1 = a.usingColorSpace(colorSpace) ?? a.usingColorSpace(.sRGB) ?? a
      let c2 = b.usingColorSpace(colorSpace) ?? b.usingColorSpace(.sRGB) ?? b
      let r = c1.redComponent + (c2.redComponent - c1.redComponent) * clamped
      let g = c1.greenComponent + (c2.greenComponent - c1.greenComponent) * clamped
      let bl = c1.blueComponent + (c2.blueComponent - c1.blueComponent) * clamped
      let al = c1.alphaComponent + (c2.alphaComponent - c1.alphaComponent) * clamped
      return NSColor(colorSpace: colorSpace, components: [r, g, bl, al], count: 4).cgColor
    }

    func startFlight(
      in host: NSView,
      flight: FlightCoordinator.ActiveFlight,
      bubbleSnapshot: CGImage?,
      sourceSnapshot: CGImage?,
      emblemSnapshot: CGImage?,
      onComplete: @escaping @MainActor () -> Void
    ) {
      guard let root = host.layer else {
        onComplete()
        return
      }

      let window = NSApp?.keyWindow ?? NSApp?.mainWindow
      let backingScale = window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
      let colorSpace = window?.colorSpace ?? .displayP3
      let start = flight.startCenter
      let end = CGPoint(x: flight.targetFrame.midX, y: flight.targetFrame.midY)
      let startSize = flight.startSize
      let targetSize = flight.targetFrame.size
      let dotSize: CGFloat = 24

      // A) Departure mist ring left inside the composer
      let launchRing = CALayer()
      launchRing.position = start
      launchRing.bounds = CGRect(origin: .zero, size: startSize)
      launchRing.cornerRadius = 8
      launchRing.cornerCurve = .continuous
      launchRing.borderWidth = 1.0
      launchRing.borderColor = NSColor(Palette.wisteria).withAlphaComponent(0.38).cgColor
      launchRing.backgroundColor = NSColor(Palette.wisteriaSoft).withAlphaComponent(0.22).cgColor
      launchRing.opacity = 0
      root.addSublayer(launchRing)

      // B1) Inner petal-contour bloom ring at destination
      let innerBloomRing = CALayer()
      innerBloomRing.position = end
      innerBloomRing.bounds = CGRect(x: 0, y: 0, width: 26, height: 18)
      innerBloomRing.cornerRadius = 9
      innerBloomRing.cornerCurve = .continuous
      innerBloomRing.borderWidth = 1.3
      innerBloomRing.borderColor = NSColor(Palette.wisteria).withAlphaComponent(0.45).cgColor
      innerBloomRing.opacity = 0
      root.addSublayer(innerBloomRing)

      // B2) Outer soft atmospheric halo ring at destination
      let outerBloomRing = CALayer()
      outerBloomRing.position = end
      outerBloomRing.bounds = CGRect(x: 0, y: 0, width: 28, height: 20)
      outerBloomRing.cornerRadius = 10
      outerBloomRing.cornerCurve = .continuous
      outerBloomRing.borderWidth = 0.9
      outerBloomRing.borderColor = NSColor(Palette.petal).withAlphaComponent(0.35).cgColor
      outerBloomRing.backgroundColor = NSColor(Palette.wisteriaSoft).withAlphaComponent(0.18).cgColor
      outerBloomRing.opacity = 0
      root.addSublayer(outerBloomRing)

      // C) 5 tight silky stardust ribbon motes trailing the orb
      let trailSpecs: [(size: CGFloat, lag: Int, maxAlpha: Double)] = [
        (8.5, 1, 0.42),
        (6.5, 2, 0.32),
        (4.8, 3, 0.22),
        (3.3, 4, 0.14),
        (2.0, 5, 0.08),
      ]
      let trailLayers: [CALayer] = trailSpecs.map { spec in
        let mote = CALayer()
        mote.bounds = CGRect(x: 0, y: 0, width: spec.size, height: spec.size)
        mote.cornerRadius = spec.size * 0.5
        mote.backgroundColor = NSColor(Palette.petal).cgColor
        mote.shadowColor = NSColor(Palette.wisteria).cgColor
        mote.shadowRadius = 4
        mote.shadowOffset = .zero
        mote.shadowOpacity = 0.45
        mote.opacity = 0
        root.addSublayer(mote)
        return mote
      }

      // 1) Container layer (stays opacity = 1.0 end-to-end for zero start/end flicker)
      let container = CALayer()
      container.bounds = .zero
      container.position = end
      container.opacity = 1
      container.masksToBounds = false
      container.shadowColor = NSColor(Palette.wisteriaInk).withAlphaComponent(0.38).cgColor
      container.shadowRadius = 12
      container.shadowOffset = CGSize(width: 0, height: 5)
      container.shadowOpacity = 0
      root.addSublayer(container)

      // 2) Morphing shell layer (exact final fill + 0.5pt border matching OwnerBubble)
      let shell = CALayer()
      shell.position = .zero
      shell.bounds = CGRect(origin: .zero, size: targetSize)
      shell.cornerRadius = Metrics.radius
      shell.cornerCurve = .continuous
      shell.backgroundColor = NSColor(Palette.wisteriaSoft).cgColor
      shell.borderColor = NSColor(Palette.line).withAlphaComponent(0.55).cgColor
      shell.borderWidth = 0.5
      shell.masksToBounds = true
      container.addSublayer(shell)

      // 3) Source text layer (starts at exact inputFrame position on frame 0)
      let sourceLayer = CALayer()
      sourceLayer.bounds = CGRect(origin: .zero, size: startSize)
      sourceLayer.position = CGPoint(x: targetSize.width * 0.5, y: targetSize.height * 0.5)
      sourceLayer.contents = sourceSnapshot
      sourceLayer.contentsGravity = .center
      sourceLayer.contentsScale = backingScale
      sourceLayer.opacity = 0
      shell.addSublayer(sourceLayer)

      // 4) Faceted Wivyn jewel-like wisteria arrow emblem
      let emblemLayer = CALayer()
      emblemLayer.bounds = CGRect(x: 0, y: 0, width: 24, height: 24)
      emblemLayer.position = CGPoint(x: targetSize.width * 0.5, y: targetSize.height * 0.5)
      emblemLayer.contents = emblemSnapshot
      emblemLayer.contentsGravity = .center
      emblemLayer.contentsScale = backingScale
      emblemLayer.opacity = 0
      shell.addSublayer(emblemLayer)

      // 5) Final bubble content layer (text + any inline images/files, blooms with gentle breathing scale)
      let bubbleContentLayer = CALayer()
      bubbleContentLayer.bounds = CGRect(origin: .zero, size: targetSize)
      bubbleContentLayer.position = CGPoint(x: targetSize.width * 0.5, y: targetSize.height * 0.5)
      bubbleContentLayer.contents = bubbleSnapshot
      bubbleContentLayer.contentsGravity = .center
      bubbleContentLayer.contentsScale = backingScale
      bubbleContentLayer.opacity = 1
      shell.addSublayer(bubbleContentLayer)

      let transparentStart = NSColor(Palette.wisteriaSoft).withAlphaComponent(0.0)
      let softBubbleColor = NSColor(Palette.wisteriaSoft)
      let orbColor = NSColor(Palette.wisteria)
      let orbRimColor = Palette.nsPureWhite.withAlphaComponent(0.45)
      let finalBorderColor = NSColor(Palette.line).withAlphaComponent(0.55)

      let steps = 72
      var keyTimes: [NSNumber] = []
      var positions: [NSValue] = []
      var rawPoints: [CGPoint] = []
      var rotations: [NSNumber] = []
      var shadows: [NSNumber] = []
      var shellBounds: [NSValue] = []
      var shellCorners: [NSNumber] = []
      var shellColors: [CGColor] = []
      var shellBorderColors: [CGColor] = []
      var shellBorderWidths: [NSNumber] = []
      var childCenters: [NSValue] = []
      var sourceOpacities: [NSNumber] = []
      var sourceScales: [NSNumber] = []
      var emblemOpacities: [NSNumber] = []
      var emblemScales: [NSNumber] = []
      var contentOpacities: [NSNumber] = []
      var contentScales: [NSNumber] = []
      var launchRingBounds: [NSValue] = []
      var launchRingAlphas: [NSNumber] = []
      var innerRingBounds: [NSValue] = []
      var innerRingCorners: [NSNumber] = []
      var innerRingAlphas: [NSNumber] = []
      var outerRingBounds: [NSValue] = []
      var outerRingCorners: [NSNumber] = []
      var outerRingAlphas: [NSNumber] = []
      var trailStrengths: [Double] = []

      for i in 0...steps {
        let p = Double(i) / Double(steps)
        let m = SendFlightMetrics.evaluate(
          progress: p,
          startWidth: startSize.width,
          startHeight: startSize.height,
          dotSize: dotSize,
          targetWidth: targetSize.width,
          targetHeight: targetSize.height,
          targetCornerRadius: Metrics.radius,
          arcHeight: 14
        )

        let x = start.x + (end.x - start.x) * m.horizontalProgress
        let y = start.y + (end.y - start.y) * m.verticalProgress + m.arcOffsetY
        rawPoints.append(CGPoint(x: x, y: y))

        keyTimes.append(NSNumber(value: p))
        positions.append(NSValue(point: NSPoint(x: x, y: y)))
        rotations.append(NSNumber(value: m.rotationRadians))
        shadows.append(NSNumber(value: m.liftShadowOpacity))

        shellBounds.append(NSValue(rect: CGRect(x: 0, y: 0, width: m.width, height: m.height)))
        shellCorners.append(NSNumber(value: m.cornerRadius))
        shellBorderWidths.append(NSNumber(value: m.borderWidth))
        childCenters.append(NSValue(point: NSPoint(x: m.width * 0.5, y: m.height * 0.5)))

        let fillColor: CGColor
        let borderColor: CGColor
        if m.stage == .condense && m.orbColorMix <= 0.001 {
          fillColor = Self.blendedColor(transparentStart, softBubbleColor, t: CGFloat(m.startSurfaceAlpha), colorSpace: colorSpace)
          borderColor = NSColor.clear.cgColor
        } else {
          fillColor = Self.blendedColor(softBubbleColor, orbColor, t: CGFloat(m.orbColorMix), colorSpace: colorSpace)
          if m.stage == .bloom {
            borderColor = Self.blendedColor(finalBorderColor, orbRimColor, t: CGFloat(m.orbColorMix), colorSpace: colorSpace)
          } else {
            borderColor = orbRimColor.cgColor
          }
        }
        shellColors.append(fillColor)
        shellBorderColors.append(borderColor)

        sourceOpacities.append(NSNumber(value: sourceSnapshot == nil ? 0 : m.sourceTextOpacity))
        sourceScales.append(NSNumber(value: 0.84 + 0.16 * m.sourceTextOpacity))
        emblemOpacities.append(NSNumber(value: m.emblemOpacity))
        emblemScales.append(NSNumber(value: m.emblemScale))
        contentOpacities.append(NSNumber(value: m.bubbleContentOpacity))
        contentScales.append(NSNumber(value: m.bubbleContentScale))
        trailStrengths.append(m.trailOpacity)

        // Departure mist ring
        let prE = Easing.easeOutCubic.evaluate(m.launchRingProgress)
        launchRingBounds.append(NSValue(rect: CGRect(x: 0, y: 0, width: startSize.width + 14 * prE, height: startSize.height + 8 * prE)))
        let lrAlpha = m.launchRingProgress > 0 && m.launchRingProgress < 1
          ? sin(.pi * min(1, m.launchRingProgress * 1.15)) * (1.0 - prE) * 0.72
          : 0
        launchRingAlphas.append(NSNumber(value: lrAlpha))

        // Inner contour bloom ring
        let irE = Easing.easeOutQuint.evaluate(m.innerBloomProgress)
        let iw = 26 + max(0, targetSize.width - 14) * irE
        let ih = 18 + max(0, targetSize.height - 10) * irE
        innerRingBounds.append(NSValue(rect: CGRect(x: 0, y: 0, width: iw, height: ih)))
        innerRingCorners.append(NSNumber(value: min(ih * 0.5, Metrics.radius + 1)))
        innerRingAlphas.append(NSNumber(value: m.innerBloomProgress > 0 && m.innerBloomProgress < 1 ? (1.0 - irE) * 0.78 : 0))

        // Outer soft atmospheric halo ring
        let orE = Easing.easeOutCubic.evaluate(m.outerBloomProgress)
        let ow = 28 + (targetSize.width + 18) * orE
        let oh = 20 + (targetSize.height + 10) * orE
        outerRingBounds.append(NSValue(rect: CGRect(x: 0, y: 0, width: ow, height: oh)))
        outerRingCorners.append(NSNumber(value: min(oh * 0.5, Metrics.radius + 4)))
        outerRingAlphas.append(NSNumber(value: m.outerBloomProgress > 0 && m.outerBloomProgress < 1 ? (1.0 - orE) * 0.52 : 0))
      }

      let dur = flight.duration

      CATransaction.begin()
      CATransaction.setCompletionBlock {
        // Keep the settled final frame held until FlightCoordinator reveals the real bubble & removes this overlay 1 frame later.
        Task { @MainActor in onComplete() }
      }

      func kf(_ keyPath: String, _ values: [Any], hold: Bool = false) -> CAKeyframeAnimation {
        let anim = CAKeyframeAnimation(keyPath: keyPath)
        anim.values = values
        anim.keyTimes = keyTimes
        anim.duration = dur
        if hold {
          anim.fillMode = .forwards
          anim.isRemovedOnCompletion = false
        }
        return anim
      }

      launchRing.add(kf("bounds", launchRingBounds), forKey: "send.lrBounds")
      launchRing.add(kf("opacity", launchRingAlphas, hold: true), forKey: "send.lrAlpha")

      innerBloomRing.add(kf("bounds", innerRingBounds), forKey: "send.irBounds")
      innerBloomRing.add(kf("cornerRadius", innerRingCorners), forKey: "send.irCorner")
      innerBloomRing.add(kf("opacity", innerRingAlphas, hold: true), forKey: "send.irAlpha")

      outerBloomRing.add(kf("bounds", outerRingBounds), forKey: "send.orBounds")
      outerBloomRing.add(kf("cornerRadius", outerRingCorners), forKey: "send.orCorner")
      outerBloomRing.add(kf("opacity", outerRingAlphas, hold: true), forKey: "send.orAlpha")

      for (idx, mote) in trailLayers.enumerated() {
        let spec = trailSpecs[idx]
        var pts: [NSValue] = []
        var alphas: [NSNumber] = []
        for i in 0...steps {
          let pt = rawPoints[max(0, i - spec.lag)]
          pts.append(NSValue(point: NSPoint(x: pt.x, y: pt.y)))
          alphas.append(NSNumber(value: trailStrengths[i] * spec.maxAlpha))
        }
        mote.add(kf("position", pts), forKey: "send.motePos.\(idx)")
        mote.add(kf("opacity", alphas, hold: true), forKey: "send.moteAlpha.\(idx)")
      }

      container.add(kf("position", positions, hold: true), forKey: "send.pos")
      container.add(kf("transform.rotation.z", rotations, hold: true), forKey: "send.rot")
      container.add(kf("shadowOpacity", shadows, hold: true), forKey: "send.shadow")

      shell.add(kf("bounds", shellBounds, hold: true), forKey: "send.bounds")
      shell.add(kf("cornerRadius", shellCorners, hold: true), forKey: "send.corner")
      shell.add(kf("backgroundColor", shellColors, hold: true), forKey: "send.bg")
      shell.add(kf("borderColor", shellBorderColors, hold: true), forKey: "send.borderColor")
      shell.add(kf("borderWidth", shellBorderWidths, hold: true), forKey: "send.borderWidth")

      sourceLayer.add(kf("position", childCenters), forKey: "send.srcPos")
      sourceLayer.add(kf("opacity", sourceOpacities, hold: true), forKey: "send.srcAlpha")
      sourceLayer.add(kf("transform.scale", sourceScales), forKey: "send.srcScale")

      emblemLayer.add(kf("position", childCenters), forKey: "send.embPos")
      emblemLayer.add(kf("opacity", emblemOpacities, hold: true), forKey: "send.embAlpha")
      emblemLayer.add(kf("transform.scale", emblemScales), forKey: "send.embScale")

      bubbleContentLayer.add(kf("position", childCenters, hold: true), forKey: "send.txtPos")
      bubbleContentLayer.add(kf("opacity", contentOpacities, hold: true), forKey: "send.txtAlpha")
      bubbleContentLayer.add(kf("transform.scale", contentScales, hold: true), forKey: "send.txtScale")

      CATransaction.commit()
    }
  }
}

/// GPU-composited 3-stage tactile `CALayer` morph overlay:
/// Stage 1 (Pluck & Condense): lifts off the transcript with a crisp pluck ring and condenses into a
///   custom Wivyn wisteria quote-emblem orb (`❝`).
/// Stage 2 (Glide & Dive): accelerates toward the composer with subtle teardrop stretch and 3 stardust
///   comet-trail motes.
/// Stage 3 (Impact & Bloom): squashes on contact with an expanding impact halo, then blooms into the
///   full-width quote bar seamlessly handing off to `ComposerQuoteBar`.
