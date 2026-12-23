import AppKit
import QuartzCore
import SwiftUI

/* ══ Wivyn Brand Pet — 露珠星轨 (Wisteria Dew Orbit) ═════════════════════════
   Wivyn's native flat geometric brand companion, built on the 3D spherical
   eye-tracking and frame-rate-independent spring physics of Bencho's
   EyeTracker (MIT — bencho.dev/licence).

   - Pure flat vector craft in Wivyn's OKLCH palette (藤雾 light / 漆夜 dark):
     a variable-width open ink orbit (`Palette.ink` by day, moonlit
     `Palette.thumb` by night) framing a calm face cushion, with three
     graduating wisteria dew beads (`O · o` — `Palette.wisteria` & `petal`)
     floating across the open upper-right gap.
   - Eyes on the sphere: one yaw/pitch spring drives both eyes on the unit
     sphere so they foreshorten and tilt in unison. Width and height are
     written directly (never scaled) so corner radii stay uniform through
     blinks and rim turns.
   - Drawn directly to CoreGraphics via `AnimationEngine.shared`, never
     through SwiftUI state, and paused automatically when inactive or under
     Reduce Motion. */

enum WivynPetExpression: String, CaseIterable {
  case awake
  case happy
  case wink
  case sleeping
}

struct WivynPetView: View {
  var follow: Double = 64
  var bounce: Double = 30
  var size: CGFloat = 56
  var working: Bool = false
  var sleeping: Bool = false
  var active: Bool = true
  var previewGaze: CGPoint? = nil
  var previewExpression: WivynPetExpression? = nil
  var onPoke: (() -> Void)? = nil

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.appearsActive) private var appearsActive
  @State private var poked = false
  @State private var pokeNonce = 0

  var body: some View {
    WivynPetCanvas(
      follow: follow,
      bounce: bounce,
      working: working,
      sleeping: sleeping,
      active: appearsActive && active,
      reduced: reduceMotion,
      previewGaze: previewGaze,
      previewExpression: previewExpression,
      pokeNonce: pokeNonce
    )
    .frame(width: size, height: size)
    .scaleEffect(poked ? 0.93 : 1)
    .contentShape(Circle())
    .onTapGesture { triggerPoke() }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(sleeping ? "Wivyn 正在小睡" : working ? "Wivyn 正在思考" : "Wivyn")
  }

  private func triggerPoke() {
    pokeNonce &+= 1
    withAnimation(Motion.pressIn) { poked = true }
    Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(95))
      withAnimation(Motion.spring(0.34, bounce: 0.26) ?? Motion.leave) { poked = false }
    }
    onPoke?()
  }
}

// MARK: - Native AppKit + CoreGraphics Renderer

private struct WivynPetCanvas: NSViewRepresentable {
  let follow: Double
  let bounce: Double
  let working: Bool
  let sleeping: Bool
  let active: Bool
  let reduced: Bool
  let previewGaze: CGPoint?
  let previewExpression: WivynPetExpression?
  let pokeNonce: Int

  func makeNSView(context: Context) -> HostView { HostView() }

  func updateNSView(_ view: HostView, context: Context) {
    view.configure(
      follow: follow,
      bounce: bounce,
      working: working,
      sleeping: sleeping,
      active: active,
      reduced: reduced,
      previewGaze: previewGaze,
      previewExpression: previewExpression,
      pokeNonce: pokeNonce
    )
  }

  static func dismantleNSView(_ view: HostView, coordinator: ()) { view.stop() }

  @MainActor
  final class HostView: NSView {
    // 100×100 logical viewBox calibrated to the 露珠星轨 proportions.
    private static let ringRadius: CGFloat = 39.0
    private static let cushionRadius: CGFloat = 34.2
    private static let restGapAngle: Double = -0.24 * .pi
    private static let gapHalfSpan: Double = 0.66
    private static let eyeCenterY: CGFloat = 52.4
    private static let sphereRadius: CGFloat = 28.5
    private static let eyeGap: Double = 0.365
    private static let tiltDegrees: Double = 46
    private static let baseEyeW: CGFloat = 9.0
    private static let baseEyeH: CGFloat = 16.4
    private static let baseEyeR: CGFloat = 4.5

    private var follow: Double = 64, bounce: Double = 30
    private var working = false, sleeping = false, isActive = true, isReduced = false
    private var previewGaze: CGPoint?
    private var previewExpression: WivynPetExpression?
    private var lastPokeNonce = 0

    // Bencho 3D sphere spring state + orbital dewdrop spring.
    private var x: Double = 0, y: Double = 0, vx: Double = 0, vy: Double = 0, tx: Double = 0, ty: Double = 0
    private var orbitOffset: Double = 0, orbLift: Double = 1.0, orbLiftVel: Double = 0
    private var blinkStart: Double = -10, nextBlink: Double = 2.6, reactionUntil: Double = -10
    private var reactionIsWink = false
    private var engineToken: AnimationEngine.Token?
    private var prevTime: Double = 0

    // Strictly Palette-derived colors, rebuilt cleanly on appearance changes.
    private var ringFill: CGColor = NSColor(Palette.ink).cgColor
    private var eyeFill: CGColor = NSColor(Palette.ink).cgColor
    private var cushionFill: CGColor = NSColor(Palette.surface).cgColor
    private var orbFill: CGColor = NSColor(Palette.wisteria).cgColor
    private var bead1Fill: CGColor = NSColor(Palette.petal).cgColor
    private var bead2Fill: CGColor = NSColor(Palette.petal).cgColor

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
      syncDriver()
    }

    func configure(
      follow: Double, bounce: Double, working: Bool, sleeping: Bool,
      active: Bool, reduced: Bool, previewGaze: CGPoint?,
      previewExpression: WivynPetExpression?, pokeNonce: Int
    ) {
      self.follow = follow; self.bounce = bounce
      self.working = working; self.sleeping = sleeping
      self.isActive = active; self.isReduced = reduced
      self.previewGaze = previewGaze; self.previewExpression = previewExpression

      if pokeNonce != lastPokeNonce {
        lastPokeNonce = pokeNonce
        let now = AnimationEngine.shared.now
        reactionIsWink = (pokeNonce % 2 == 0)
        reactionUntil = now + 1.05
        orbLiftVel = 0.055
      }

      if let preview = previewGaze {
        x = sleeping ? 0 : Double(preview.x); y = sleeping ? 0 : Double(preview.y)
        tx = x; ty = y; vx = 0; vy = 0
        orbitOffset = working ? -0.50 * .pi : 0
        orbLift = (previewExpression == .happy) ? 1.08 : (previewExpression == .wink ? 0.92 : 1.01)
      }

      syncDriver()
      needsDisplay = true
    }

    func stop() {
      if let token = engineToken {
        AnimationEngine.shared.unregister(token)
        engineToken = nil
      }
    }

    private func rebuildPalette() {
      effectiveAppearance.performAsCurrentDrawingAppearance {
        let dark = effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        if dark {
          ringFill = NSColor(Palette.thumb).cgColor
          eyeFill = NSColor(Palette.thumb).cgColor
          cushionFill = NSColor(Palette.wisteriaSoft).cgColor
          orbFill = NSColor(Palette.wisteria).cgColor
          bead1Fill = NSColor(Palette.petal).withAlphaComponent(0.76).cgColor
          bead2Fill = NSColor(Palette.petal).withAlphaComponent(0.36).cgColor
        } else {
          ringFill = NSColor(Palette.ink).cgColor
          eyeFill = NSColor(Palette.ink).cgColor
          cushionFill = NSColor(Palette.surface).cgColor
          orbFill = NSColor(Palette.wisteria).cgColor
          bead1Fill = NSColor(Palette.petal).cgColor
          bead2Fill = NSColor(Palette.petal).withAlphaComponent(0.45).cgColor
        }
      }
    }

    private func syncDriver() {
      let shouldRun = window != nil && isActive && !isReduced && previewGaze == nil && previewExpression == nil
      if shouldRun {
        guard engineToken == nil else { return }
        prevTime = AnimationEngine.shared.now
        nextBlink = prevTime + Double.random(in: 2.4...4.2)
        engineToken = AnimationEngine.shared.register { [weak self] now in
          guard let self, self.window != nil, self.isActive, !self.isReduced else { return false }
          self.step(now: now)
          return true
        }
      } else {
        stop()
        needsDisplay = true
      }
    }

    private func updateTarget(now: Double) {
      if sleeping {
        tx = 0
        ty = 0.04
        return
      }
      guard let window else {
        tx = 0.16
        ty = -0.06
        return
      }
      let screenPt = NSEvent.mouseLocation
      let windowFrame = window.frame
      guard windowFrame.contains(screenPt) else {
        if working {
          let angle = Self.restGapAngle + orbitOffset - 0.16
          tx = cos(angle) * 0.34
          ty = sin(angle) * 0.34
        } else {
          tx = 0.20 + sin(now * 0.7) * 0.04
          ty = -0.09 + cos(now * 0.55) * 0.03
        }
        return
      }
      let winPt = window.convertPoint(fromScreen: screenPt)
      let localPt = convert(winPt, from: nil)
      let dx = Double(localPt.x - bounds.midX)
      let dy = Double(localPt.y - bounds.midY)
      let dist = hypot(dx, dy)
      let safeDist = dist > 0.001 ? dist : 1.0
      let reach = max(72.0, Double(min(windowFrame.width, windowFrame.height)) * 0.24)
      let clampedFollow = min(100.0, max(0.0, follow)) / 100.0
      let far = min(0.76, tanh(dist / reach) * clampedFollow * 1.42)
      tx = (dx / safeDist) * far
      ty = (dy / safeDist) * far
    }

    private func step(now: Double) {
      updateTarget(now: now)
      let rawDt = prevTime > 0 ? (now - prevTime) * 60.0 : 1.0
      let dt = min(2.5, max(0.05, rawDt))
      prevTime = now

      let k = 0.065
      let clampedBounce = min(100.0, max(0.0, bounce)) / 100.0
      let d = 0.34 - clampedBounce * 0.21
      vx += ((tx - x) * k - vx * d) * dt
      vy += ((ty - y) * k - vy * d) * dt
      x += vx * dt
      y += vy * dt

      if working && !sleeping {
        orbitOffset -= 0.018 * dt
        if orbitOffset < -2.0 * .pi { orbitOffset += 2.0 * .pi }
      } else {
        let wrapped = atan2(sin(orbitOffset), cos(orbitOffset))
        orbitOffset = wrapped * pow(0.88, dt)
      }

      let reacting = now < reactionUntil && !sleeping
      let targetLift = reacting ? (reactionIsWink ? 0.93 : 1.09) : 1.01
      orbLiftVel += ((targetLift - orbLift) * 0.14 - orbLiftVel * 0.26) * dt
      orbLift += orbLiftVel * dt

      if !sleeping && !reacting, now > nextBlink {
        blinkStart = now
        nextBlink = now + Double.random(in: 2.6...5.4)
      }

      needsDisplay = true
    }

    private func activeExpression(now: Double) -> WivynPetExpression {
      if let previewExpression { return previewExpression }
      if sleeping { return .sleeping }
      if now < reactionUntil { return reactionIsWink ? .wink : .happy }
      return .awake
    }

    override func draw(_ dirtyRect: NSRect) {
      guard let ctx = NSGraphicsContext.current?.cgContext, bounds.width > 0, bounds.height > 0 else { return }
      let now = AnimationEngine.shared.now
      let expr = activeExpression(now: now)

      let scale = min(bounds.width, bounds.height) / 100.0
      let originX = (bounds.width - 100.0 * scale) * 0.5
      let originY = (bounds.height - 100.0 * scale) * 0.5

      ctx.saveGState()
      ctx.translateBy(x: originX, y: originY)
      ctx.scaleBy(x: scale, y: scale)

      let center = CGPoint(x: 50, y: 50)

      ctx.saveGState()
      ctx.setFillColor(cushionFill)
      let cr = Self.cushionRadius
      ctx.fillEllipse(in: CGRect(x: 50 - cr, y: 50 - cr, width: cr * 2, height: cr * 2))
      ctx.restoreGState()

      let subtleBreath = (previewGaze == nil && !working && !sleeping && !isReduced) ? sin(now * 1.2) * 0.028 : 0
      let gapAngle = Self.restGapAngle + orbitOffset + subtleBreath
      drawTaperedOrbit(
        in: ctx,
        center: center,
        radius: Self.ringRadius,
        gapAngle: gapAngle,
        gapHalfSpan: Self.gapHalfSpan,
        thickMax: 14.0,
        thickMin: 6.8
      )
      drawDewBeads(in: ctx, center: center, gapAngle: gapAngle, expression: expr, now: now)
      drawEyes(in: ctx, expression: expr, now: now)
      ctx.restoreGState()
    }

    private func drawTaperedOrbit(
      in ctx: CGContext, center: CGPoint, radius: CGFloat,
      gapAngle: Double, gapHalfSpan: Double, thickMax: CGFloat, thickMin: CGFloat
    ) {
      let startA = gapAngle + gapHalfSpan, endA = gapAngle + 2.0 * .pi - gapHalfSpan
      let sweep = endA - startA, steps = 96
      var outerPts: [CGPoint] = [], innerPts: [CGPoint] = []
      outerPts.reserveCapacity(steps + 1); innerPts.reserveCapacity(steps + 1)
      for i in 0...steps {
        let u = Double(i) / Double(steps), angle = startA + u * sweep
        let halfT = 0.5 * (thickMin + (thickMax - thickMin) * CGFloat(pow(sin(u * .pi), 0.62)))
        let ca = CGFloat(cos(angle)), sa = CGFloat(sin(angle))
        outerPts.append(CGPoint(x: center.x + (radius + halfT) * ca, y: center.y + (radius + halfT) * sa))
        innerPts.append(CGPoint(x: center.x + (radius - halfT) * ca, y: center.y + (radius - halfT) * sa))
      }
      let path = CGMutablePath()
      path.move(to: outerPts[0])
      for pt in outerPts.dropFirst() { path.addLine(to: pt) }
      let endCenter = CGPoint(x: center.x + radius * CGFloat(cos(endA)), y: center.y + radius * CGFloat(sin(endA)))
      path.addArc(center: endCenter, radius: thickMin * 0.5, startAngle: CGFloat(endA), endAngle: CGFloat(endA + .pi), clockwise: false)
      for pt in innerPts.reversed() { path.addLine(to: pt) }
      let startCenter = CGPoint(x: center.x + radius * CGFloat(cos(startA)), y: center.y + radius * CGFloat(sin(startA)))
      path.addArc(center: startCenter, radius: thickMin * 0.5, startAngle: CGFloat(startA + .pi), endAngle: CGFloat(startA), clockwise: false)
      path.closeSubpath()
      ctx.saveGState()
      ctx.addPath(path)
      ctx.setFillColor(ringFill)
      ctx.fillPath()
      ctx.restoreGState()
    }

    private func drawDewBeads(
      in ctx: CGContext,
      center: CGPoint,
      gapAngle: Double,
      expression: WivynPetExpression,
      now: Double
    ) {
      let r = Self.ringRadius
      let isNap = expression == .sleeping
      let breath = isNap ? CGFloat(0.68 + 0.16 * sin(now * 1.4)) : 1.0
      let orbAngle = gapAngle - 0.16
      let orbR: CGFloat = isNap ? 7.2 : 8.8
      let orbDist = r * CGFloat(isNap ? 1.0 : orbLift)
      let orbPt = CGPoint(x: center.x + CGFloat(cos(orbAngle)) * orbDist, y: center.y + CGFloat(sin(orbAngle)) * orbDist)
      let b1A = orbAngle + 0.39
      let b1R: CGFloat = 3.8
      let b1Pt = CGPoint(x: center.x + CGFloat(cos(b1A)) * r, y: center.y + CGFloat(sin(b1A)) * r)
      let b2A = orbAngle + 0.62
      let b2R: CGFloat = 2.0
      let b2Pt = CGPoint(x: center.x + CGFloat(cos(b2A)) * r, y: center.y + CGFloat(sin(b2A)) * r)
      ctx.saveGState()
      ctx.setFillColor(isNap ? (bead2Fill.copy(alpha: breath) ?? bead2Fill) : orbFill)
      ctx.fillEllipse(in: CGRect(x: orbPt.x - orbR, y: orbPt.y - orbR, width: orbR * 2, height: orbR * 2))
      ctx.setFillColor(bead1Fill.copy(alpha: breath) ?? bead1Fill)
      ctx.fillEllipse(in: CGRect(x: b1Pt.x - b1R, y: b1Pt.y - b1R, width: b1R * 2, height: b1R * 2))
      ctx.setFillColor(bead2Fill.copy(alpha: breath) ?? bead2Fill)
      ctx.fillEllipse(in: CGRect(x: b2Pt.x - b2R, y: b2Pt.y - b2R, width: b2R * 2, height: b2R * 2))
      ctx.restoreGState()
    }

    private func drawEyes(in ctx: CGContext, expression: WivynPetExpression, now: Double) {
      let cx = min(0.86, max(-0.86, x))
      let cyVal = min(0.86, max(-0.86, y))
      let yaw = asin(cx)
      let pitch = -asin(cyVal)
      let cosY = cos(yaw)
      let sinY = sin(yaw)
      let cosP = cos(pitch)
      let sinP = sin(pitch)
      let tiltRad = (Self.tiltDegrees * x * y) * .pi / 180.0

      switch expression {
      case .happy:
        ctx.saveGState()
        ctx.setStrokeColor(eyeFill)
        ctx.setLineWidth(5.2)
        ctx.setLineCap(.round)
        let arcR: CGFloat = 6.4
        let shiftX = CGFloat(x) * 4.5
        let shiftY = CGFloat(y) * 3.0
        for sign in [-1.0, 1.0] {
          let ex = 50.0 + CGFloat(sign) * 11.2 + shiftX
          let ey = Self.eyeCenterY + 2.2 + shiftY
          let arc = CGMutablePath()
          arc.addArc(center: CGPoint(x: ex, y: ey), radius: arcR, startAngle: .pi * 1.14, endAngle: .pi * 1.86, clockwise: false)
          ctx.addPath(arc)
          ctx.strokePath()
        }
        ctx.restoreGState()

      case .sleeping:
        let alpha = CGFloat(0.68 + 0.16 * sin(now * 1.4))
        ctx.saveGState()
        ctx.setStrokeColor(eyeFill.copy(alpha: alpha) ?? eyeFill)
        ctx.setLineWidth(4.4)
        ctx.setLineCap(.round)
        let arcR: CGFloat = 6.0
        for sign in [-1.0, 1.0] {
          let ex = 50.0 + CGFloat(sign) * 11.0
          let ey = Self.eyeCenterY - 2.0
          let arc = CGMutablePath()
          arc.addArc(center: CGPoint(x: ex, y: ey), radius: arcR, startAngle: .pi * 0.15, endAngle: .pi * 0.85, clockwise: false)
          ctx.addPath(arc)
          ctx.strokePath()
        }
        ctx.restoreGState()

      case .awake, .wink:
        var lid = 1.0
        if expression == .awake {
          let since = now - blinkStart
          if since >= 0 && since < 0.15 {
            lid = 1.0 - 0.9 * sin((since / 0.15) * .pi)
          }
        }

        ctx.saveGState()
        ctx.setFillColor(eyeFill)
        ctx.setStrokeColor(eyeFill)

        for (index, x0) in [-Self.eyeGap, Self.eyeGap].enumerated() {
          let z0 = sqrt(max(0, 1.0 - x0 * x0))
          let x1 = x0 * cosY + z0 * sinY
          let z1 = -x0 * sinY + z0 * cosY
          let y2 = -z1 * sinP
          let z2 = z1 * cosP
          guard z2 >= 0.08 else { continue }

          let near = min(1.0, max(0.0, z2))
          let k = 0.56 + 0.44 * near
          let sx = k * (0.76 + 0.24 * near)

          let px = 50.0 + CGFloat(x1) * Self.sphereRadius
          let py = Self.eyeCenterY + CGFloat(y2) * Self.sphereRadius

          if expression == .wink && index == 1 {
            ctx.saveGState()
            ctx.setLineWidth(5.0)
            ctx.setLineCap(.round)
            let wr: CGFloat = 6.0
            let wink = CGMutablePath()
            wink.addArc(center: CGPoint(x: px + 0.8, y: py + 2.2), radius: wr, startAngle: .pi * 1.14, endAngle: .pi * 1.86, clockwise: false)
            ctx.addPath(wink)
            ctx.strokePath()
            ctx.restoreGState()
          } else {
            let w = Self.baseEyeW * CGFloat(sx)
            let h = max(2.2, Self.baseEyeH * CGFloat(k * lid))
            let r = min(Self.baseEyeR, w * 0.5, h * 0.5)

            ctx.saveGState()
            ctx.translateBy(x: px, y: py)
            ctx.rotate(by: CGFloat(tiltRad))
            let rect = CGRect(x: -w * 0.5, y: -h * 0.5, width: w, height: h)
            ctx.addPath(CGPath(roundedRect: rect, cornerWidth: r, cornerHeight: r, transform: nil))
            ctx.fillPath()
            ctx.restoreGState()
          }
        }
        ctx.restoreGState()
      }
    }
  }
}
