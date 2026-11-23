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
    let startSize: CGSize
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

  /// Observed ONLY by `SendFlightOverlay` so the overlay can remain mounted for 1 extra frame
  /// after `activeRequestId` clears (revealing the real bubble underneath with zero flicker).
  private(set) var activeFlightOverlayId: UUID?
  @ObservationIgnored private(set) var active: ActiveFlight?

  /// Observed ONLY by `QuoteFlightOverlay` to run the quote-to-composer flight.
  private(set) var activeQuoteId: UUID?
  @ObservationIgnored private(set) var activeQuote: ActiveQuoteFlight?

  /// Incremented at the exact moment a flying quote orb strikes the top edge of `Composer`,
  /// letting `Composer` respond with a tactile downward dip and spring recoil.
  private(set) var composerImpactNonce: Int = 0

  /// Incremented at the exact moment a message launches from `Composer`,
  /// giving `Composer` a subtle press-down launch recoil.
  private(set) var composerLaunchNonce: Int = 0

  /// Non-observed geometry cache updated by `Composer` / `ComposerInput` without causing view redraws.
  @ObservationIgnored var inputFrame: CGRect = .zero
  /// Frozen snapshot of `inputFrame` captured right when the user presses Send, so a StartPage -> ScrollView
  /// transition (where the composer slides from center to bottom) still launches from where the user typed.
  @ObservationIgnored private var capturedLaunchInputFrame: CGRect?
  @ObservationIgnored var composerFrame: CGRect = .zero
  @ObservationIgnored var conversationBounds: CGRect = .zero
  @ObservationIgnored var conversationGlobalFrame: CGRect = .zero
  @ObservationIgnored private var settleTask: Task<Void, Never>?
  @ObservationIgnored private var overlayTearDownTask: Task<Void, Never>?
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

  /// Snapshots the current composer input frame at the exact moment Send is triggered.
  func captureLaunchOrigin() {
    if inputFrame.width > 0, inputFrame.height > 0 {
      capturedLaunchInputFrame = inputFrame
    }
  }

  /// Launches a 3-stage GPU-composited `CALayer` jewel-orb send flight from the composer input rect to `targetFrame`.
  func launch(
    requestId: String,
    message: TranscriptItem.Message,
    targetFrame: CGRect
  ) {
    let originInputFrame = capturedLaunchInputFrame ?? inputFrame
    capturedLaunchInputFrame = nil
    guard !Motion.reduce, targetFrame.width > 0, targetFrame.height > 0 else {
      cancel()
      return
    }

    let startCenter: CGPoint
    let startSize: CGSize
    if originInputFrame.width > 0, originInputFrame.height > 0 {
      let width = min(max(originInputFrame.width, 120), max(120, targetFrame.width))
      let height = min(max(originInputFrame.height + 4, 22), 34)
      startSize = CGSize(width: width, height: height)
      // On StartPage (`roomy: true`, 3-line input), text sits on the first line near `minY`, not vertically centered.
      let startY = originInputFrame.height > 36
        ? originInputFrame.minY + height * 0.5
        : originInputFrame.midY
      startCenter = CGPoint(x: originInputFrame.minX + width * 0.5, y: startY)
    } else if composerFrame.width > 0, composerFrame.height > 0 {
      let width = min(max(composerFrame.width - 96, 140), max(140, targetFrame.width))
      startSize = CGSize(width: width, height: 24)
      let startX = min(targetFrame.midX, composerFrame.minX + 44 + width * 0.5)
      let startY = max(composerFrame.minY + 24, composerFrame.maxY - 54)
      startCenter = CGPoint(x: startX, y: startY)
    } else {
      startSize = CGSize(width: min(max(targetFrame.width, 140), 260), height: 24)
      startCenter = CGPoint(x: targetFrame.midX, y: targetFrame.midY + 68)
    }

    let distance = hypot(targetFrame.midX - startCenter.x, targetFrame.midY - startCenter.y)
    let baseDuration = 0.48 + min(0.08, max(0, (Double(distance) - 240.0) / 1800.0))
    let flightId = UUID()
    let duration = baseDuration * max(Motion.slow, 0.01)
    let flight = ActiveFlight(
      id: flightId,
      requestId: requestId,
      message: message,
      startCenter: startCenter,
      startSize: startSize,
      targetFrame: targetFrame,
      duration: duration
    )

    settleTask?.cancel()
    overlayTearDownTask?.cancel()
    active = flight
    activeRequestId = requestId
    activeFlightOverlayId = flightId
    composerLaunchNonce &+= 1

    // Safety timer in case the layer view is torn down before Core Animation completion fires.
    settleTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(Int((duration + 0.12) * 1000)))
      guard !Task.isCancelled, let self, self.active?.id == flightId else { return }
      self.finish(flightId: flightId)
    }
  }

  /// Called by `SendFlightOverlay` when the Core Animation finishes cleanly.
  /// Reveals the real bubble immediately, then tears down the overlay 1 frame later for zero flicker.
  func finish(flightId: UUID) {
    guard active?.id == flightId else { return }
    settleTask?.cancel()
    settleTask = nil
    activeRequestId = nil
    overlayTearDownTask?.cancel()
    overlayTearDownTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(20))
      guard !Task.isCancelled, let self, self.active?.id == flightId else { return }
      self.active = nil
      self.activeFlightOverlayId = nil
    }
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
    capturedLaunchInputFrame = nil
    settleTask?.cancel()
    settleTask = nil
    overlayTearDownTask?.cancel()
    overlayTearDownTask = nil
    active = nil
    activeRequestId = nil
    activeFlightOverlayId = nil
    quoteSettleTask?.cancel()
    quoteSettleTask = nil
    quoteLandingTask?.cancel()
    quoteLandingTask = nil
    activeQuote = nil
    activeQuoteId = nil
  }
}

/// GPU-composited 3-stage `CALayer` jewel-orb sending overlay (`SendFlight v3`) running inside
/// macOS `WindowServer` at locked 120fps with zero main-thread per-frame SwiftUI diffing:
/// 1. Condense: picks up seamlessly from the composer input rect -> liquid inward gather into a
///    faceted Wivyn wisteria arrow orb (`↑`).
/// 2. Ascent: glides upward along a silky arc with teardrop stretch and a 5-mote stardust ribbon trail.
/// 3. Bloom: dual-ring petal bloom halo expanding smoothly into the destination bubble with exact
///    final fill, 0.5pt border, and 1-frame deferred teardown for zero flicker.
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
      .foregroundStyle(Palette.ink)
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
              Color.white.opacity(0.32),
              Palette.wisteria.opacity(0.0),
              Palette.wisteriaInk.opacity(0.32),
            ],
            center: UnitPoint(x: 0.32, y: 0.24),
            startRadius: 1,
            endRadius: 13
          )
        )
      Ellipse()
        .fill(Color.white.opacity(0.46))
        .frame(width: 8, height: 4.5)
        .rotationEffect(.degrees(-28))
        .offset(x: -4, y: -6)
        .blur(radius: 0.8)
      Circle()
        .strokeBorder(
          LinearGradient(
            colors: [Color.white.opacity(0.55), Color.white.opacity(0.08), Palette.petal.opacity(0.45)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
          ),
          lineWidth: 0.85
        )
      Image(systemName: "arrow.up")
        .font(.system(size: 10.5, weight: .bold))
        .foregroundStyle(Color.white.opacity(0.98))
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
      let orbRimColor = NSColor.white.withAlphaComponent(0.45)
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
