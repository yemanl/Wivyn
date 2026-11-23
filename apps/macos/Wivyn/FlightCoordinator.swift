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
    let targetCenter: CGPoint
    let size: CGSize
    let duration: Double
  }

  /// Observed by `ConversationView` ONLY to hide/reveal the destination transcript bubble.
  private(set) var activeRequestId: String?

  /// Observed ONLY by `SendFlightOverlay` to mount/run the Core Animation layer flight.
  @ObservationIgnored private(set) var active: ActiveFlight?

  /// Observed ONLY by `QuoteFlightOverlay` to run the quote-to-composer flight.
  private(set) var activeQuoteId: UUID?
  @ObservationIgnored private(set) var activeQuote: ActiveQuoteFlight?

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

  /// Launches a GPU-composited `CALayer` quote card flight from the exact selection rect (or fallback pointer)
  /// down into `ComposerQuoteBar`, invoking `onLanding` right as the card arrives so the quote bar opens in sync.
  func launchQuote(
    text: String,
    originCenter: CGPoint? = nil,
    onLanding: (@MainActor () -> Void)? = nil
  ) {
    let trimmed = text
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: #"\s*\n+\s*"#, with: " ", options: .regularExpression)
    guard !Motion.reduce, !trimmed.isEmpty, composerFrame.width > 0 else {
      onLanding?()
      return
    }

    let cardWidth = min(max(composerFrame.width - 28, 220), 400)
    let cardSize = CGSize(width: cardWidth, height: 38)
    let targetCenter = CGPoint(x: composerFrame.midX, y: max(40, composerFrame.minY + 18))

    var startCenter: CGPoint
    if let originCenter {
      let clampedX = min(max(originCenter.x, cardWidth / 2 + 12), max(cardWidth / 2 + 12, conversationBounds.width - cardWidth / 2 - 12))
      let clampedY = min(max(originCenter.y, 44), max(44, targetCenter.y - 48))
      startCenter = CGPoint(x: clampedX, y: clampedY)
    } else {
      startCenter = CGPoint(x: composerFrame.midX, y: max(80, targetCenter.y - 160))
      if let window = NSApp?.keyWindow, conversationBounds.height > 0 {
        let winPoint = window.mouseLocationOutsideOfEventStream
        let flippedY = window.frame.height - winPoint.y
        let clampedY = min(max(flippedY - 40, 72), max(72, targetCenter.y - 68))
        let clampedX = min(max(composerFrame.midX + (winPoint.x - window.frame.width * 0.55) * 0.35, composerFrame.minX + cardWidth / 2), composerFrame.maxX - cardWidth / 2)
        startCenter = CGPoint(x: clampedX, y: clampedY)
      }
    }

    let flightId = UUID()
    let duration = 0.30 * max(Motion.slow, 0.01)
    let quoteFlight = ActiveQuoteFlight(
      id: flightId,
      preview: trimmed,
      startCenter: startCenter,
      targetCenter: targetCenter,
      size: cardSize,
      duration: duration
    )

    quoteSettleTask?.cancel()
    quoteLandingTask?.cancel()
    activeQuote = quoteFlight
    activeQuoteId = flightId

    if let onLanding {
      let handoffMs = max(60, Int(duration * 0.52 * 1000))
      quoteLandingTask = Task { @MainActor [weak self] in
        try? await Task.sleep(for: .milliseconds(handoffMs))
        guard !Task.isCancelled, self != nil else { return }
        onLanding()
      }
    }

    quoteSettleTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(Int((duration + 0.08) * 1000)))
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

/// GPU-composited `CALayer` overlay for flying a quoted excerpt down into `ComposerQuoteBar`.
struct QuoteFlightOverlay: View {
  let coordinator: FlightCoordinator

  var body: some View {
    if coordinator.activeQuoteId != nil, let flight = coordinator.activeQuote {
      QuoteFlightLayerHost(
        flight: flight,
        snapshot: renderSnapshot(for: flight),
        onComplete: { coordinator.finishQuote(flightId: flight.id) }
      )
      .allowsHitTesting(false)
      .id(flight.id)
    }
  }

  private func renderSnapshot(for flight: FlightCoordinator.ActiveQuoteFlight) -> CGImage? {
    let scale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
    let chip = HStack(alignment: .center, spacing: 8) {
      RoundedRectangle(cornerRadius: 1, style: .continuous)
        .fill(Palette.wisteria)
        .frame(width: 2.5, height: 18)
      Text(flight.preview)
        .font(.system(size: Metrics.ui))
        .tracking(Metrics.bodyTracking)
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
        .truncationMode(.tail)
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 11)
    .frame(width: flight.size.width, height: flight.size.height)
    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Palette.surface))
    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Palette.line2, lineWidth: 0.5))

    let renderer = ImageRenderer(content: chip)
    renderer.scale = scale
    return renderer.cgImage
  }
}

private struct QuoteFlightLayerHost: NSViewRepresentable {
  let flight: FlightCoordinator.ActiveQuoteFlight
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
      flight: FlightCoordinator.ActiveQuoteFlight,
      snapshot: CGImage?,
      onComplete: @escaping @MainActor () -> Void
    ) {
      guard let root = host.layer else {
        onComplete()
        return
      }

      let layer = CALayer()
      layer.bounds = CGRect(origin: .zero, size: flight.size)
      layer.position = flight.targetCenter
      layer.opacity = 0
      layer.contents = snapshot
      layer.contentsGravity = .resizeAspect
      layer.contentsScale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
      layer.shadowColor = NSColor(Palette.shadow).cgColor
      layer.shadowRadius = 12
      layer.shadowOffset = CGSize(width: 0, height: 5)
      layer.shadowOpacity = 0
      layer.shadowPath = CGPath(roundedRect: layer.bounds, cornerWidth: 8, cornerHeight: 8, transform: nil)
      root.addSublayer(layer)

      let steps = 30
      var keyTimes: [NSNumber] = []
      var positions: [NSValue] = []
      var scales: [NSNumber] = []
      var opacities: [NSNumber] = []
      var shadows: [NSNumber] = []

      for i in 0...steps {
        let p = Double(i) / Double(steps)
        let m = QuoteFlightMetrics.evaluate(progress: p, arcLift: 14)
        let x = flight.startCenter.x + (flight.targetCenter.x - flight.startCenter.x) * m.horizontalProgress
        let y = flight.startCenter.y + (flight.targetCenter.y - flight.startCenter.y) * m.verticalProgress + m.arcOffsetY
        keyTimes.append(NSNumber(value: p))
        positions.append(NSValue(point: NSPoint(x: x, y: y)))
        scales.append(NSNumber(value: m.scale))
        opacities.append(NSNumber(value: m.opacity))
        shadows.append(NSNumber(value: m.shadowOpacity))
      }

      let dur = flight.duration

      CATransaction.begin()
      CATransaction.setCompletionBlock { [weak layer] in
        layer?.removeFromSuperlayer()
        Task { @MainActor in onComplete() }
      }

      let posAnim = CAKeyframeAnimation(keyPath: "position")
      posAnim.values = positions
      posAnim.keyTimes = keyTimes
      posAnim.duration = dur
      layer.add(posAnim, forKey: "quote.position")

      let scaleAnim = CAKeyframeAnimation(keyPath: "transform.scale")
      scaleAnim.values = scales
      scaleAnim.keyTimes = keyTimes
      scaleAnim.duration = dur
      layer.add(scaleAnim, forKey: "quote.scale")

      let opacityAnim = CAKeyframeAnimation(keyPath: "opacity")
      opacityAnim.values = opacities
      opacityAnim.keyTimes = keyTimes
      opacityAnim.duration = dur
      opacityAnim.fillMode = .forwards
      opacityAnim.isRemovedOnCompletion = false
      layer.add(opacityAnim, forKey: "quote.opacity")

      let shadowAnim = CAKeyframeAnimation(keyPath: "shadowOpacity")
      shadowAnim.values = shadows
      shadowAnim.keyTimes = keyTimes
      shadowAnim.duration = dur
      layer.add(shadowAnim, forKey: "quote.shadow")

      CATransaction.commit()
    }
  }
}
