import AppKit
import QuartzCore
import SwiftUI

// MARK: - Zero-Overdraw AppKit Core (ScrollLab Mode 3 Winner)

/// Telegram `TGClipView`-style clip view: `wantsUpdateLayer = true` + `layerContentsRedrawPolicy = .never`
/// so AppKit never allocates a viewport-sized backing store or redraws the clip view on scroll.
@MainActor
final class ZeroOverdrawClipView: NSClipView {
  override var wantsUpdateLayer: Bool { true }
  override var mouseDownCanMoveWindow: Bool { false }
  override func updateLayer() {}

  override func updateTrackingAreas() { guard !ScrollActivity.isScrolling else { return }; super.updateTrackingAreas() }
  override func resetCursorRects() { guard !ScrollActivity.isScrolling else { return }; super.resetCursorRects() }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    drawsBackground = false
    layerContentsRedrawPolicy = .never
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }
}

/// High-refresh-rate AppKit `NSScrollView` with zero clip overdraw, disabled macOS 26/27 `NSScrollPocket`
/// compositing overlays, and scroll-only 160Hz `CADisplayLink` rate-hold (zero idle power).
@MainActor
final class ZeroOverdrawScrollView: NSScrollView {
  struct ScrollGeometry: Equatable {
    let distanceFromTop: CGFloat
    let distanceFromBottom: CGFloat
    let visibleHeight: Int
  }

  var onGeometryChange: ((ScrollGeometry) -> Void)?
  var onScrollingChange: ((Bool) -> Void)?
  var onWindowAttached: (() -> Void)?
  var onLayout: (() -> Void)?
  var forwardVerticalWheelToOuter: Bool = false
  var usesVSyncResampling: Bool = true
  var telemetryTag: String = "native-scroll"
  var opaqueBackdropColor: Color? {
    didSet { refreshBackdropColor() }
  }

  private static weak var activeWheelTarget: ZeroOverdrawScrollView?
  private static weak var activeVSyncTarget: ZeroOverdrawScrollView?
  private static var wheelFastPathInstalled = false
  private var vsyncEngine: VSyncScrollEngine?
  private var rateHoldLink: CADisplayLink?
  private var releaseTask: Task<Void, Never>?
  private var liveScrolling = false
  private var lastGeometry: ScrollGeometry?
  private var observerTokens: [NSObjectProtocol] = []
  private var activeNestedScroll: (any HorizontalScrollable)?
  private var pendingNestedScroll: (any HorizontalScrollable)?

  // Opt-in telemetry (`WIVYN_SCROLL_TELEMETRY=1`) for real-app 160Hz verification.
  private static let telemetryEnabled = ProcessInfo.processInfo.environment["WIVYN_SCROLL_TELEMETRY"] == "1"
  private var telLastTick: CFTimeInterval = 0
  private var telFrames: [(t: CFTimeInterval, dtMs: Double, y: Double)] = []

  override var wantsUpdateLayer: Bool { true }
  override var isOpaque: Bool { opaqueBackdropColor != nil }
  override var mouseDownCanMoveWindow: Bool { false }
  override func updateLayer() { refreshBackdropColor() }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    refreshBackdropColor()
  }

  private func refreshBackdropColor() {
    guard let color = opaqueBackdropColor else {
      layer?.backgroundColor = nil
      layer?.isOpaque = false
      return
    }
    effectiveAppearance.performAsCurrentDrawingAppearance {
      layer?.backgroundColor = NSColor(color).cgColor
      layer?.isOpaque = true
    }
  }

  private static func installWheelFastPathIfNeeded() {
    guard !wheelFastPathInstalled else { return }
    wheelFastPathInstalled = true
    NSEvent.addLocalMonitorForEvents(matching: [.scrollWheel, .mouseMoved, .leftMouseDown, .rightMouseDown]) { event in
      if event.type != .scrollWheel {
        activeWheelTarget = nil
        if event.type == .leftMouseDown || event.type == .rightMouseDown {
          if let activeScroll = activeVSyncTarget, activeScroll.window === event.window {
            activeScroll.interruptScrollForClick()
          } else {
            ScrollActivity.interruptForClick()
          }
        }
        return event
      }
      if event.phase == .began || event.phase == .mayBegin {
        activeWheelTarget = nil
        return event
      }
      if let target = activeWheelTarget,
         !target.forwardVerticalWheelToOuter,
         let win = target.window, win === event.window
      {
        let isContinuation = event.phase == .changed || event.phase == .ended || event.phase == .cancelled
          || event.momentumPhase == .began || event.momentumPhase == .changed
          || event.momentumPhase == .ended || event.momentumPhase == .cancelled
        if isContinuation, target.bounds.contains(target.convert(event.locationInWindow, from: nil)) {
          ScrollActivity.noteWheelEvent(event)
          target.scrollWheel(with: event)
          if event.momentumPhase == .ended || event.momentumPhase == .cancelled { activeWheelTarget = nil }
          return nil
        }
      }
      if event.momentumPhase == .ended || event.momentumPhase == .cancelled {
        activeWheelTarget = nil
      }
      return event
    }
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    // Only short-circuit hit-testing for scrollWheel events so AppKit never traverses nested
    // NSHostingController / NSTextView responder trees at 160Hz while scrolling, without ever
    // swallowing mouseDown/mouseUp clicks during momentum glide or settle windows.
    let isWheel = NSApp?.currentEvent?.type == .scrollWheel
    if !forwardVerticalWheelToOuter && isWheel {
      let local = superview?.convert(point, to: self) ?? point
      return bounds.contains(local) ? self : nil
    }
    return super.hitTest(point)
  }

  override func updateTrackingAreas() { guard !liveScrolling && !ScrollActivity.isScrolling else { return }; super.updateTrackingAreas() }
  override func resetCursorRects() { guard !liveScrolling && !ScrollActivity.isScrolling else { return }; super.resetCursorRects() }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    contentView = ZeroOverdrawClipView(frame: frameRect)
    wantsLayer = true
    drawsBackground = false
    borderType = .noBorder
    hasVerticalScroller = true
    hasHorizontalScroller = false
    autohidesScrollers = true
    scrollerStyle = .overlay
    automaticallyAdjustsContentInsets = false
    layerContentsRedrawPolicy = .never
    disableSystemScrollPockets()
    Self.installWheelFastPathIfNeeded()
    let engine = VSyncScrollEngine(scrollView: self)
    if Self.telemetryEnabled {
      engine.onVSyncSample = { [weak self] t, dtMs, y in
        self?.recordTelemetrySample(t: t, dtMs: dtMs, y: y)
      }
    }
    self.vsyncEngine = engine
    installObservers()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

  func teardown() {
    for token in observerTokens {
      NotificationCenter.default.removeObserver(token)
    }
    observerTokens.removeAll()
    vsyncEngine?.teardown()
    releaseRateHold()
  }

  func syncExternalScrollOriginY(_ y: CGFloat) {
    vsyncEngine?.syncExternalOriginY(y)
  }

  func interruptScrollForClick() {
    vsyncEngine?.stopImmediately()
    if liveScrolling {
      liveScrolling = false
      onScrollingChange?(false)
    }
    if Self.activeVSyncTarget === self {
      Self.activeVSyncTarget = nil
    }
    ScrollActivity.interruptForClick()
  }

  func notifyVSyncScrollStateChanged(_ scrolling: Bool) {
    if scrolling {
      Self.activeVSyncTarget = self
      liveScrolling = true
      onScrollingChange?(true)
      if Self.telemetryEnabled {
        telFrames.removeAll(keepingCapacity: true)
      }
    } else {
      if Self.activeVSyncTarget === self {
        Self.activeVSyncTarget = nil
      }
      liveScrolling = false
      onScrollingChange?(false)
      if Self.telemetryEnabled && telFrames.count >= 6 {
        flushTelemetry()
      }
      telFrames.removeAll(keepingCapacity: true)
    }
  }

  private func recordTelemetrySample(t: CFTimeInterval, dtMs: Double, y: Double) {
    if dtMs > 0.5 && dtMs < 250 {
      telFrames.append((t, dtMs, y))
    }
  }

  private func installObservers() {
    let center = NotificationCenter.default
    contentView.postsBoundsChangedNotifications = true
    contentView.postsFrameChangedNotifications = true

    observerTokens.append(
      center.addObserver(forName: NSScrollView.willStartLiveScrollNotification, object: self, queue: nil) { [weak self] _ in
        MainActor.assumeIsolated { self?.handleLiveScrollStart() }
      }
    )
    observerTokens.append(
      center.addObserver(forName: NSScrollView.didEndLiveScrollNotification, object: self, queue: nil) { [weak self] _ in
        MainActor.assumeIsolated { self?.handleLiveScrollEnd() }
      }
    )
    observerTokens.append(
      center.addObserver(forName: NSView.boundsDidChangeNotification, object: contentView, queue: nil) { [weak self] _ in
        MainActor.assumeIsolated { self?.emitGeometryIfChanged() }
      }
    )
    observerTokens.append(
      center.addObserver(forName: NSView.frameDidChangeNotification, object: contentView, queue: nil) { [weak self] _ in
        MainActor.assumeIsolated { self?.emitGeometryIfChanged() }
      }
    )
  }

  override func scrollWheel(with event: NSEvent) {
    if !forwardVerticalWheelToOuter, routeNestedHorizontalWheel(event, at: event.locationInWindow) {
      return
    }
    if forwardVerticalWheelToOuter {
      let dx = abs(event.scrollingDeltaX)
      let dy = abs(event.scrollingDeltaY)
      let canScrollX = (documentView?.bounds.width ?? 0) > contentView.bounds.width + 1
      if !canScrollX || dy > dx {
        if let outer = enclosingVerticalScrollView() {
          outer.scrollWheel(with: event)
          return
        }
      }
    }
    if !forwardVerticalWheelToOuter && (event.phase == .began || event.phase == .changed || event.momentumPhase == .began) {
      Self.activeWheelTarget = self
    } else if event.momentumPhase == .ended || event.momentumPhase == .cancelled {
      if Self.activeWheelTarget === self { Self.activeWheelTarget = nil }
    }
    if usesVSyncResampling && !forwardVerticalWheelToOuter, let engine = vsyncEngine, engine.handleScrollWheel(event) {
      return
    }
    engageRateHold()
    super.scrollWheel(with: event)
    if event.momentumPhase == .ended || event.momentumPhase == .cancelled {
      scheduleRateHoldRelease(after: 0.14)
    } else if event.phase == .ended || event.phase == .cancelled {
      scheduleRateHoldRelease(after: 0.28)
    } else if event.phase.isEmpty && event.momentumPhase.isEmpty {
      scheduleRateHoldRelease(after: 0.22)
    }
  }

  /// Yields horizontal-dominant gestures over a wide code block, table, diff or formula to its own scroll view,
  /// while vertical gestures keep the 160Hz VSync path of this page. Returns `true` when the event was consumed.
  func routeNestedHorizontalWheel(_ event: NSEvent, at windowPoint: NSPoint) -> Bool {
    let phase = event.phase
    let momentum = event.momentumPhase
    let dx = abs(event.scrollingDeltaX)
    let dy = abs(event.scrollingDeltaY)

    if phase == .mayBegin { return false }
    if phase.isEmpty && momentum.isEmpty {
      activeNestedScroll = nil
      pendingNestedScroll = nil
      guard let target = HorizontalScrollRegistry.scrollable(at: windowPoint, in: window),
            dx > dy * 1.15, dx > 0.01 else { return false }
      target.scrollView.scrollWheel(with: event)
      return true
    }
    if phase == .began {
      activeNestedScroll = nil
      pendingNestedScroll = HorizontalScrollRegistry.scrollable(at: windowPoint, in: window)
    }
    if let target = activeNestedScroll {
      target.scrollView.scrollWheel(with: event)
      if momentum == .ended || momentum == .cancelled || phase == .cancelled { activeNestedScroll = nil }
      return true
    }
    if momentum == .began || momentum == .changed {
      return false
    }
    guard pendingNestedScroll != nil else { return false }
    if phase == .ended || phase == .cancelled {
      pendingNestedScroll = nil
      return false
    }
    if dx <= 0.001 && dy <= 0.001 {
      return true
    }
    guard let target = pendingNestedScroll else { return false }
    pendingNestedScroll = nil
    guard dx > dy else { return false }
    activeNestedScroll = target
    target.scrollView.scrollWheel(with: event)
    if phase == .cancelled { activeNestedScroll = nil }
    return true
  }

  override func layout() {
    super.layout()
    onLayout?()
    emitGeometryIfChanged()
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if window == nil {
      releaseRateHold()
    } else {
      onWindowAttached?()
      emitGeometryIfChanged()
    }
  }

  func emitGeometryIfChanged() {
    guard let onGeometryChange else { return }
    let docHeight = documentView?.bounds.height ?? 0
    let clipHeight = contentView.bounds.height
    let rawTop = max(0, contentView.bounds.origin.y + contentInsets.top)
    let maxOffset = max(0, docHeight + contentInsets.top + contentInsets.bottom - clipHeight)
    let rawBottom = max(0, maxOffset - rawTop)
    let top = rawTop >= 64 ? 64 : rawTop.rounded()
    let bottom = rawBottom >= 64 ? 64 : rawBottom.rounded()
    let sample = ScrollGeometry(
      distanceFromTop: top,
      distanceFromBottom: bottom,
      visibleHeight: Int(clipHeight.rounded())
    )
    if sample != lastGeometry {
      lastGeometry = sample
      onGeometryChange(sample)
    }
  }

  private func handleLiveScrollStart() {
    liveScrolling = true
    onScrollingChange?(true)
    engageRateHold()
  }

  private func handleLiveScrollEnd() {
    liveScrolling = false
    onScrollingChange?(false)
    scheduleRateHoldRelease(after: 0.15)
  }

  private func engageRateHold() {
    releaseTask?.cancel()
    releaseTask = nil
    guard rateHoldLink == nil, window != nil else { return }
    let maxHz = max(60, window?.screen?.maximumFramesPerSecond ?? NSScreen.main?.maximumFramesPerSecond ?? 120)
    let link = displayLink(target: self, selector: #selector(rateHoldTick(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(
      minimum: Float(min(120, maxHz)),
      maximum: Float(maxHz),
      preferred: Float(maxHz)
    )
    link.add(to: .main, forMode: .common)
    rateHoldLink = link

    if Self.telemetryEnabled {
      telLastTick = CACurrentMediaTime()
      telFrames.removeAll(keepingCapacity: true)
    }
  }

  private func scheduleRateHoldRelease(after seconds: Double) {
    releaseTask?.cancel()
    releaseTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .seconds(seconds))
      guard !Task.isCancelled, let self, !self.liveScrolling else { return }
      self.releaseRateHold()
    }
  }

  private func releaseRateHold() {
    releaseTask?.cancel()
    releaseTask = nil
    if Self.telemetryEnabled && telFrames.count >= 6 {
      flushTelemetry()
    }
    telFrames.removeAll(keepingCapacity: true)
    rateHoldLink?.invalidate()
    rateHoldLink = nil
  }

  @objc private func rateHoldTick(_ link: CADisplayLink) {
    guard Self.telemetryEnabled else { return }
    let now = CACurrentMediaTime()
    let dtMs = (now - telLastTick) * 1000.0
    telLastTick = now
    if dtMs > 0.5 && dtMs < 250 {
      let y = Double(contentView.layer?.presentation()?.bounds.origin.y ?? contentView.bounds.origin.y)
      telFrames.append((now, dtMs, y))
    }
  }

  private func flushTelemetry() {
    let samples = telFrames
    telFrames.removeAll(keepingCapacity: true)
    guard samples.count >= 6 else { return }
    var firstMove = 0
    while firstMove + 1 < samples.count && abs(samples[firstMove + 1].y - samples[firstMove].y) < 0.05 { firstMove += 1 }
    var lastMove = samples.count - 1
    while lastMove > firstMove && abs(samples[lastMove].y - samples[lastMove - 1].y) < 0.05 { lastMove -= 1 }
    guard lastMove > firstMove + 2 else { return }

    var dts: [Double] = []
    var moved = 0
    var dup = 0
    for i in (firstMove + 1)...lastMove {
      dts.append(samples[i].dtMs)
      if abs(samples[i].y - samples[i - 1].y) >= 0.05 { moved += 1 } else { dup += 1 }
    }
    let dur = max(0.001, samples[lastMove].t - samples[firstMove].t)
    let hz = max(60, window?.screen?.maximumFramesPerSecond ?? 120)
    let budget = 1000.0 / Double(hz)
    let sorted = dts.sorted()
    let p95 = sorted[min(sorted.count - 1, Int(Double(sorted.count - 1) * 0.95))]
    let maxDt = sorted.last ?? 0
    let hitches = dts.filter { $0 > budget * 1.55 }.count
    let active = moved + dup
    let dupPct = active > 0 ? Double(dup) / Double(active) * 100.0 : 0
    let rec: [String: Any] = [
      "tag": telemetryTag,
      "screen_hz": hz,
      "frames": active,
      "vsync_fps": ((Double(active) / dur) * 10).rounded() / 10,
      "effective_scroll_fps": ((Double(moved) / dur) * 10).rounded() / 10,
      "dup_pct": (dupPct * 10).rounded() / 10,
      "p95_ms": (p95 * 100).rounded() / 100,
      "max_ms": (maxDt * 100).rounded() / 100,
      "hitches": hitches,
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: rec, options: [.sortedKeys]),
          var line = String(data: data, encoding: .utf8)
    else { return }
    line.append("\n")
    let url = URL(fileURLWithPath: "/tmp/wivyn-scroll-telemetry.jsonl")
    let bytes = Data(line.utf8)
    if FileManager.default.fileExists(atPath: url.path),
       let fh = try? FileHandle(forWritingTo: url) {
      defer { try? fh.close() }
      _ = try? fh.seekToEnd()
      try? fh.write(contentsOf: bytes)
    } else {
      try? bytes.write(to: url, options: .atomic)
    }
  }

  private func enclosingVerticalScrollView() -> NSScrollView? {
    var cursor = superview
    while let view = cursor {
      if let scroll = view as? NSScrollView,
         scroll.hasVerticalScroller || (scroll.documentView?.bounds.height ?? 0) > scroll.contentView.bounds.height + 1 {
        return scroll
      }
      cursor = view.superview
    }
    return nil
  }

  /// Disables macOS 26/27 system `NSScrollPocket` compositing overlays (proven in ScrollLab Mode 3).
  func disableSystemScrollPockets() {
    let selector = NSSelectorFromString("setAllowedPocketEdges:")
    guard responds(to: selector) else { return }
    typealias Fn = @convention(c) (AnyObject, Selector, Int) -> Void
    let fn = unsafeBitCast(method(for: selector), to: Fn.self)
    fn(self, selector, 0)
  }
}

// MARK: - Programmatic Scroll Proxy

/// Unified scroll controller shared by `NativeScrollView` and `NativeTableScrollView`.
@MainActor
final class NativeScrollProxy {
  var onScrollToId: ((String, UnitPoint, Bool) -> Void)?
  var onScrollToTop: ((Bool) -> Void)?
  var onScrollToBottom: ((Bool) -> Void)?

  func scrollTo(_ id: String, anchor: UnitPoint = .center, animated: Bool = false) {
    onScrollToId?(id, anchor, animated)
  }

  func scrollToTop(animated: Bool = false) {
    onScrollToTop?(animated)
  }

  func scrollToBottom(animated: Bool = false) {
    onScrollToBottom?(animated)
  }
}

// MARK: - Zero-Overdraw Table & Hosting Cell

@MainActor
final class ZeroOverdrawTableView: NSTableView {
  override var wantsUpdateLayer: Bool { true }
  override var mouseDownCanMoveWindow: Bool { false }
  override func updateLayer() {}
  override func drawBackground(inClipRect clipRect: NSRect) {}
  override func drawGrid(inClipRect clipRect: NSRect) {}
  override func prepareContent(in rect: NSRect) {
    // Keep a generous ±2400pt overdraw band attached in the window so scrolling up/down never
    // detaches rows or purges CALayer glyph backing stores (`CABackingStoreUpdate_` / `ripc_DrawGlyphs`).
    let pad = max(2400, rect.height * 2.5)
    let expanded = rect.insetBy(dx: 0, dy: -pad).intersection(bounds)
    super.prepareContent(in: expanded.isNull ? rect : expanded)
  }
  override func updateTrackingAreas() { guard !ScrollActivity.isScrolling else { return }; super.updateTrackingAreas() }
  override func resetCursorRects() { guard !ScrollActivity.isScrolling else { return }; super.resetCursorRects() }
}
