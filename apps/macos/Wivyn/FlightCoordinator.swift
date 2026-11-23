import AppKit
import Foundation
import Observation
import QuartzCore
import SwiftUI
import WivynKit

/// Environment key passing the active `FlightCoordinator` down to `Composer` so `ComposerInput`
/// can record its exact text-view rect into `@ObservationIgnored` storage without triggering
/// parent SwiftUI view invalidations or `PreferenceKey` layout churn.
private struct FlightCoordinatorKey: EnvironmentKey {
  static let defaultValue: FlightCoordinator? = nil
}

extension EnvironmentValues {
  var flightCoordinator: FlightCoordinator? {
    get { self[FlightCoordinatorKey.self] }
    set { self[FlightCoordinatorKey.self] = newValue }
  }
}

/// Layer-4 cross-control flight coordinator modeled after Telegram Desktop's
/// `MessageSendingAnimationController` + off-screen `QImage` snapshot pipeline.
///
/// Performance guarantee:
/// 1. `ConversationView.body` only observes `activeRequestId` (changes twice: launch & land).
/// 2. The flying text content is rasterized ONCE into a static `CGImage` before liftoff.
/// 3. Trajectory, parabolic arc, expanding bubble shell, and mid-air shadow are sampled from
///    `WivynKit.SendFlightMetrics` into native `CAKeyframeAnimation`s committed to `CALayer`s,
///    which run inside macOS `WindowServer` at locked 120fps — completely immune to main-thread
///    Core IPC, `Thinking` insertion, or `Sidebar` updates during send.
@MainActor @Observable final class FlightCoordinator {
  struct ActiveFlight: Equatable {
    let id: UUID
    let requestId: String
    let message: TranscriptItem.Message
    let startCenter: CGPoint
    let targetFrame: CGRect
    let duration: Double
  }

  struct ActiveQuoteFlight: Equatable {
    let id: UUID
    let preview: String
    let startCenter: CGPoint
    let startSize: CGSize
    let targetCenter: CGPoint
    let targetSize: CGSize
    let duration: Double
  }

  /// Observed by `ConversationView` ONLY to hide/reveal the destination transcript bubble.
  private(set) var activeRequestId: String?

  /// Observed ONLY by `SendFlightOverlay` to mount/run the Core Animation layer flight.
  @ObservationIgnored private(set) var active: ActiveFlight?

  /// Observed ONLY by `QuoteFlightOverlay` to run the quote-to-composer flight.
  private(set) var activeQuoteId: UUID?
  @ObservationIgnored private(set) var activeQuote: ActiveQuoteFlight?

  /// Incremented at the exact moment a flying quote orb strikes the top edge of `Composer`,
  /// letting `Composer` respond with a tactile downward dip and spring recoil.
  private(set) var composerImpactNonce: Int = 0

  /// Non-observed geometry cache updated by `Composer` / `ComposerInput` without causing view redraws.
  @ObservationIgnored var inputFrame: CGRect = .zero
  @ObservationIgnored var composerFrame: CGRect = .zero
  @ObservationIgnored var conversationBounds: CGRect = .zero
  @ObservationIgnored var conversationGlobalFrame: CGRect = .zero
  @ObservationIgnored private var settleTask: Task<Void, Never>?
  @ObservationIgnored private var quoteSettleTask: Task<Void, Never>?
  @ObservationIgnored private var quoteLandingTask: Task<Void, Never>?

  /// Converts an AppKit screen-space rect (bottom-left origin) into `"conversation"` coordinate space (top-left origin).
  func conversationRect(fromScreenRect screenRect: CGRect) -> CGRect? {
    guard let window = NSApp?.keyWindow ?? NSApp?.mainWindow,
          let contentHeight = window.contentView?.bounds.height, contentHeight > 0 else {
      return nil
    }
    let winRect = window.convertFromScreen(screenRect)
    let globalRect = CGRect(
      x: winRect.minX,
      y: contentHeight - winRect.maxY,
      width: winRect.width,
      height: winRect.height
    )
    return CGRect(
      x: globalRect.minX - conversationGlobalFrame.minX,
      y: globalRect.minY - conversationGlobalFrame.minY,
      width: globalRect.width,
      height: globalRect.height
    )
  }

  var isFlying: Bool { activeRequestId != nil }

  func isFlying(_ requestId: String?) -> Bool {
    guard let requestId, let activeRequestId else { return false }
    return activeRequestId == requestId
  }

  /// Launches a GPU-composited `CALayer` send flight from the real composer text rect to `targetFrame`.
  func launch(
    requestId: String,
    message: TranscriptItem.Message,
    targetFrame: CGRect
  ) {
    guard !Motion.reduce, targetFrame.width > 0, targetFrame.height > 0 else {
      cancel()
      return
    }

    let startCenter: CGPoint
    if inputFrame.width > 0, inputFrame.height > 0 {
      let textLeft = inputFrame.minX
      let desiredX = textLeft + min(targetFrame.width, inputFrame.width) / 2
      let startX = min(targetFrame.midX, max(textLeft + 12, desiredX))
      let startY = inputFrame.midY
      startCenter = CGPoint(x: startX, y: startY)
    } else if composerFrame.width > 0, composerFrame.height > 0 {
      let composerTextStartX = composerFrame.minX + 46 + targetFrame.width / 2
      let startX = min(targetFrame.midX, max(composerFrame.minX + targetFrame.width / 2 + 12, composerTextStartX))
      let startY = max(composerFrame.minY + 24, composerFrame.maxY - 54)
      startCenter = CGPoint(x: startX, y: startY)
    } else {
      startCenter = CGPoint(x: targetFrame.midX, y: targetFrame.midY + 68)
    }

    let flightId = UUID()
    let duration = 0.42 * max(Motion.slow, 0.01)
    let flight = ActiveFlight(
      id: flightId,
      requestId: requestId,
      message: message,
      startCenter: startCenter,
      targetFrame: targetFrame,
      duration: duration
    )

    settleTask?.cancel()
    active = flight
    activeRequestId = requestId

    // Safety timer in case the layer view is torn down before Core Animation completion fires.
    settleTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(Int((duration + 0.08) * 1000)))
      guard !Task.isCancelled, let self, self.active?.id == flightId else { return }
      self.finish(flightId: flightId)
    }
  }

  /// Called by `SendFlightOverlay` when the Core Animation finishes cleanly.
  func finish(flightId: UUID) {
    guard active?.id == flightId else { return }
    settleTask?.cancel()
    settleTask = nil
    active = nil
    activeRequestId = nil
  }

  /// Launches a 3-stage GPU-composited `CALayer` morphing quote flight:
  /// 1. Condense selected text into a wisteria dot
  /// 2. Glide smoothly along a damped arc toward the composer top edge
  /// 3. Expand from the dot into the full-width quote bar right as `ComposerQuoteBar` opens to catch it
  func launchQuote(
    text: String,
    originRect: CGRect? = nil,
    originCenter: CGPoint? = nil,
    composerHasQuotes: Bool = false,
    onLanding: (@MainActor () -> Void)? = nil
  ) {
    let trimmed = text
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: #"\s*\n+\s*"#, with: " ", options: .regularExpression)
    guard !Motion.reduce, !trimmed.isEmpty, composerFrame.width > 0 else {
      onLanding?()
      return
    }

    let targetWidth = max(220, composerFrame.width - 36)
    let targetHeight: CGFloat = 30
    let targetSize = CGSize(width: targetWidth, height: targetHeight)
    // Align directly with the real ComposerQuoteBar slot immediately above ComposerInput,
    // regardless of whether a docked todo bar is visible above the composer sheet.
    let barY: CGFloat
    if inputFrame.height > 0 {
      barY = composerHasQuotes
        ? max(40, inputFrame.minY - 24)
        : max(40, inputFrame.minY - 24)
    } else {
      barY = max(40, composerFrame.minY + 18)
    }
    let targetCenter = CGPoint(x: composerFrame.midX, y: barY)

    let startWidth: CGFloat
    let startHeight: CGFloat
    let rawOrigin: CGPoint?
    if let originRect, originRect.width > 0 {
      startWidth = min(max(originRect.width, 72), 260)
      startHeight = min(max(originRect.height, 22), 30)
      rawOrigin = CGPoint(x: originRect.midX, y: originRect.midY)
    } else {
      startWidth = min(max(CGFloat(trimmed.count) * 11, 96), 220)
      startHeight = 24
      rawOrigin = originCenter
    }
    let startSize = CGSize(width: startWidth, height: startHeight)

    var startCenter: CGPoint
    if let rawOrigin {
      let halfW = startWidth / 2
      let clampedX = min(max(rawOrigin.x, halfW + 12), max(halfW + 12, conversationBounds.width - halfW - 12))
      let clampedY = min(max(rawOrigin.y, 44), max(44, targetCenter.y - 44))
      startCenter = CGPoint(x: clampedX, y: clampedY)
    } else {
      startCenter = CGPoint(x: composerFrame.midX, y: max(80, targetCenter.y - 160))
      if let window = NSApp?.keyWindow, conversationBounds.height > 0 {
        let winPoint = window.mouseLocationOutsideOfEventStream
        let flippedY = window.frame.height - winPoint.y
        let clampedY = min(max(flippedY - 40, 72), max(72, targetCenter.y - 68))
        let clampedX = min(max(composerFrame.midX + (winPoint.x - window.frame.width * 0.55) * 0.35, composerFrame.minX + startWidth / 2), composerFrame.maxX - startWidth / 2)
        startCenter = CGPoint(x: clampedX, y: clampedY)
      }
    }

    let flightId = UUID()
    let duration = 0.62 * max(Motion.slow, 0.01)
    let quoteFlight = ActiveQuoteFlight(
      id: flightId,
      preview: trimmed,
      startCenter: startCenter,
      startSize: startSize,
      targetCenter: targetCenter,
      targetSize: targetSize,
      duration: duration
    )

    quoteSettleTask?.cancel()
    quoteLandingTask?.cancel()
    activeQuote = quoteFlight
    activeQuoteId = flightId

    // Stage 3 impact hits at p = 0.69: trigger Composer recoil & open ComposerQuoteBar right on impact.
    let impactMs = max(80, Int(duration * 0.68 * 1000))
    quoteLandingTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(impactMs))
      guard !Task.isCancelled, let self else { return }
      self.composerImpactNonce &+= 1
      onLanding?()
    }

    quoteSettleTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(Int((duration * 0.96) * 1000)))
      guard !Task.isCancelled, let self, self.activeQuote?.id == flightId else { return }
      self.finishQuote(flightId: flightId)
    }
  }

  func finishQuote(flightId: UUID) {
    guard activeQuote?.id == flightId else { return }
    quoteSettleTask?.cancel()
    quoteSettleTask = nil
    activeQuote = nil
    activeQuoteId = nil
  }

  /// Immediately stops any in-flight overlay (e.g. when switching conversations).
  func cancel() {
    settleTask?.cancel()
    settleTask = nil
    active = nil
    activeRequestId = nil
    quoteSettleTask?.cancel()
    quoteSettleTask = nil
    quoteLandingTask?.cancel()
    quoteLandingTask = nil
    activeQuote = nil
    activeQuoteId = nil
  }
}

/// GPU-composited `CALayer` flight overlay that runs inside macOS `WindowServer` at locked 120fps.
///
/// Rasterizes `bubbleContent` once into a static Retina `CGImage` before launch, then commits
/// `SendFlightMetrics`-sampled `CAKeyframeAnimation`s for trajectory, parabolic arc, expanding
/// bubble shell, and mid-air shadow — zero main-thread per-frame SwiftUI diffing.
struct SendFlightOverlay<BubbleContent: View>: View {
  let coordinator: FlightCoordinator
  @ViewBuilder let bubbleContent: (TranscriptItem.Message) -> BubbleContent

  var body: some View {
    if coordinator.activeRequestId != nil, let flight = coordinator.active {
      SendFlightLayerHost(
        flight: flight,
        snapshot: renderSnapshot(for: flight),
        onComplete: { coordinator.finish(flightId: flight.id) }
      )
      .allowsHitTesting(false)
      .id(flight.id)
    }
  }

  private func renderSnapshot(for flight: FlightCoordinator.ActiveFlight) -> CGImage? {
    let scale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
    let view = bubbleContent(flight.message)
      .frame(width: flight.targetFrame.width, height: flight.targetFrame.height, alignment: .trailing)
    let renderer = ImageRenderer(content: view)
    renderer.scale = scale
    return renderer.cgImage
  }
}

private struct SendFlightLayerHost: NSViewRepresentable {
  let flight: FlightCoordinator.ActiveFlight
  let snapshot: CGImage?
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
    context.coordinator.startFlight(in: nsView, flight: flight, snapshot: snapshot, onComplete: onComplete)
  }

  func makeCoordinator() -> Coordinator { Coordinator() }

  final class FlippedHostView: NSView {
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
  }

  @MainActor final class Coordinator {
    var started = false

    func startFlight(
      in host: NSView,
      flight: FlightCoordinator.ActiveFlight,
      snapshot: CGImage?,
      onComplete: @escaping @MainActor () -> Void
    ) {
      guard let root = host.layer else {
        onComplete()
        return
      }

      let size = flight.targetFrame.size
      let container = CALayer()
      container.bounds = CGRect(origin: .zero, size: size)
      container.position = CGPoint(x: flight.targetFrame.midX, y: flight.targetFrame.midY)
      container.masksToBounds = false

      // Layer 1: Expanding tinted bubble shell with fixed shadow path (only shadowOpacity animates on GPU).
      let shell = CALayer()
      shell.frame = CGRect(origin: .zero, size: size)
      shell.cornerRadius = Metrics.radius
      shell.cornerCurve = .continuous
      shell.backgroundColor = NSColor(Palette.wisteriaSoft).cgColor
      shell.borderColor = NSColor(Palette.line).withAlphaComponent(0.55).cgColor
      shell.borderWidth = 0.5
      shell.shadowColor = NSColor(Palette.shadow).cgColor
      shell.shadowRadius = 14
      shell.shadowOffset = CGSize(width: 0, height: 6)
      shell.shadowOpacity = 0
      shell.shadowPath = CGPath(roundedRect: shell.bounds, cornerWidth: Metrics.radius, cornerHeight: Metrics.radius, transform: nil)

      // Layer 2: Pre-rasterized static Retina CGImage of the owner's text/attachments.
      let contentLayer = CALayer()
      contentLayer.frame = CGRect(origin: .zero, size: size)
      contentLayer.contents = snapshot
      contentLayer.contentsGravity = .resizeAspect
      contentLayer.contentsScale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0

      container.addSublayer(shell)
      container.addSublayer(contentLayer)
      root.addSublayer(container)

      // Sample `SendFlightMetrics` into 36 keyframes so Core Animation executes our exact math in WindowServer.
      let steps = 36
      var keyTimes: [NSNumber] = []
      var positions: [NSValue] = []
      var shellOpacities: [NSNumber] = []
      var shellScales: [NSNumber] = []
      var shadowOpacities: [NSNumber] = []
      var textScales: [NSNumber] = []

      keyTimes.reserveCapacity(steps + 1)
      positions.reserveCapacity(steps + 1)
      shellOpacities.reserveCapacity(steps + 1)
      shellScales.reserveCapacity(steps + 1)
      shadowOpacities.reserveCapacity(steps + 1)
      textScales.reserveCapacity(steps + 1)

      let start = flight.startCenter
      let end = CGPoint(x: flight.targetFrame.midX, y: flight.targetFrame.midY)

      for i in 0...steps {
        let p = Double(i) / Double(steps)
        let m = SendFlightMetrics.evaluate(progress: p, arcHeight: 24)
        let x = start.x + (end.x - start.x) * m.horizontalProgress
        let y = start.y + (end.y - start.y) * m.verticalProgress + m.arcOffsetY

        keyTimes.append(NSNumber(value: p))
        positions.append(NSValue(point: NSPoint(x: x, y: y)))
        shellOpacities.append(NSNumber(value: m.bubbleSurfaceOpacity))
        shellScales.append(NSNumber(value: m.bubbleSurfaceScale))
        shadowOpacities.append(NSNumber(value: m.liftShadowOpacity))
        textScales.append(NSNumber(value: m.textScale))
      }

      let dur = flight.duration

      CATransaction.begin()
      CATransaction.setCompletionBlock { [weak container] in
        container?.removeFromSuperlayer()
        Task { @MainActor in
          onComplete()
        }
      }

      let posAnim = CAKeyframeAnimation(keyPath: "position")
      posAnim.values = positions
      posAnim.keyTimes = keyTimes
      posAnim.duration = dur
      posAnim.calculationMode = .linear
      container.add(posAnim, forKey: "flight.position")

      let shellOpacityAnim = CAKeyframeAnimation(keyPath: "opacity")
      shellOpacityAnim.values = shellOpacities
      shellOpacityAnim.keyTimes = keyTimes
      shellOpacityAnim.duration = dur
      shell.add(shellOpacityAnim, forKey: "flight.shellOpacity")

      let shellScaleAnim = CAKeyframeAnimation(keyPath: "transform.scale")
      shellScaleAnim.values = shellScales
      shellScaleAnim.keyTimes = keyTimes
      shellScaleAnim.duration = dur
      shell.add(shellScaleAnim, forKey: "flight.shellScale")

      let shadowAnim = CAKeyframeAnimation(keyPath: "shadowOpacity")
      shadowAnim.values = shadowOpacities
      shadowAnim.keyTimes = keyTimes
      shadowAnim.duration = dur
      shell.add(shadowAnim, forKey: "flight.shadow")

      let textScaleAnim = CAKeyframeAnimation(keyPath: "transform.scale")
      textScaleAnim.values = textScales
      textScaleAnim.keyTimes = keyTimes
      textScaleAnim.duration = dur
      contentLayer.add(textScaleAnim, forKey: "flight.textScale")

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
            colors: [Color.white.opacity(0.42), Color.white.opacity(0)],
            center: UnitPoint(x: 0.30, y: 0.24),
            startRadius: 0.5,
            endRadius: 11
          )
        )
      Image(systemName: "quote.opening")
        .font(.system(size: 9.5, weight: .bold))
        .foregroundStyle(Color.white.opacity(0.96))
        .shadow(color: Color.black.opacity(0.14), radius: 1, y: 0.5)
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
        .font(.system(size: 9.5, weight: .semibold))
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
      let c1 = a.usingColorSpace(.sRGB) ?? a
      let c2 = b.usingColorSpace(.sRGB) ?? b
      let clamped = min(max(t, 0), 1)
      let r = c1.redComponent + (c2.redComponent - c1.redComponent) * clamped
      let g = c1.greenComponent + (c2.greenComponent - c1.greenComponent) * clamped
      let bl = c1.blueComponent + (c2.blueComponent - c1.blueComponent) * clamped
      let al = c1.alphaComponent + (c2.alphaComponent - c1.alphaComponent) * clamped
      return NSColor(srgbRed: r, green: g, blue: bl, alpha: al).cgColor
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
      shellLayer.borderColor = NSColor.white.withAlphaComponent(0.42).cgColor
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
