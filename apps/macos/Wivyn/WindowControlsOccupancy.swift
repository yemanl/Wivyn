import AppKit
import SwiftUI

/// The title strip is content, not an NSToolbar. Only the standard window buttons belong to AppKit.
/// Measure their occupied area in the strip's coordinates, including movements of their ancestors.
struct WindowControlsOccupancy: NSViewRepresentable {
  /// Where the buttons end, and the line through their middle. In full screen they leave the strip: nothing ends
  /// there, and the middle is unknown.
  struct Occupancy: Equatable {
    var end: CGFloat
    var middle: CGFloat?
  }

  var changed: (Occupancy) -> Void

  func makeNSView(context: Context) -> Probe { Probe(changed: changed) }

  func updateNSView(_ view: Probe, context: Context) {
    view.changed = changed
    if !view.hasMeasured {
      view.scheduleMeasurement()
    }
  }

  static func dismantleNSView(_ view: Probe, coordinator: ()) { view.stop() }

  final class Probe: NSView {
    var changed: (Occupancy) -> Void
    private var last: Occupancy?
    var hasMeasured: Bool { last != nil }
    private var scheduled = false
    private var changingFullScreen = false

    init(changed: @escaping (Occupancy) -> Void) {
      self.changed = changed
      super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      stop()
      guard let window else { return }
      let events: [Notification.Name] = [
        NSWindow.willEnterFullScreenNotification, NSWindow.didEnterFullScreenNotification,
        NSWindow.willExitFullScreenNotification, NSWindow.didExitFullScreenNotification,
        NSWindow.didResizeNotification, NSWindow.didEndLiveResizeNotification,
        NSWindow.didBecomeKeyNotification, NSWindow.didDeminiaturizeNotification,
        NSWindow.didChangeScreenNotification,
      ]
      for event in events {
        NotificationCenter.default.addObserver(self, selector: #selector(windowChanged), name: event, object: window)
      }
      observeControls()
      scheduleMeasurement()
    }

    override func layout() {
      super.layout()
      scheduleMeasurement()
    }

    func stop() { NotificationCenter.default.removeObserver(self) }

    @objc private func windowChanged(_ notification: Notification) {
      switch notification.name {
      case NSWindow.willEnterFullScreenNotification, NSWindow.willExitFullScreenNotification:
        // AppKit uses snapshots during its Space transition. Keep the old position in that snapshot;
        // moving now would finish offscreen and look like a jump when the live window returns.
        changingFullScreen = true
        return
      case NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification:
        changingFullScreen = false
      default: break
      }
      // Full screen can reparent or replace the system buttons; bind their current hierarchy again.
      observeControls()
      scheduleMeasurement()
    }

    private func observeControls() {
      let center = NotificationCenter.default
      center.removeObserver(self, name: NSView.frameDidChangeNotification, object: nil)
      center.removeObserver(self, name: NSView.boundsDidChangeNotification, object: nil)
      guard let window else { return }
      var seen = Set<ObjectIdentifier>()
      for button in controls(in: window) {
        var ancestor: NSView? = button
        while let view = ancestor {
          if seen.insert(ObjectIdentifier(view)).inserted {
            view.postsFrameChangedNotifications = true
            view.postsBoundsChangedNotifications = true
            center.addObserver(self, selector: #selector(scheduleMeasurement), name: NSView.frameDidChangeNotification, object: view)
            center.addObserver(self, selector: #selector(scheduleMeasurement), name: NSView.boundsDidChangeNotification, object: view)
          }
          ancestor = view.superview
        }
      }
    }

    @objc func scheduleMeasurement() {
      guard !scheduled, window != nil else { return }
      scheduled = true
      // Coalesce geometry events and never publish SwiftUI state from inside AppKit layout.
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.scheduled = false
        self.measure()
      }
    }

    private func controls(in window: NSWindow) -> [NSButton] {
      [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton]
        .compactMap { window.standardWindowButton($0) }
    }

    private func measure() {
      guard !changingFullScreen, let window, bounds.width > 0 else { return }
      // Full-screen controls live in the system's retracting bar. Revealing it must not push our strip around.
      let frames = window.styleMask.contains(.fullScreen) ? [] : controls(in: window)
        .filter { !$0.isHiddenOrHasHiddenAncestor && $0.alphaValue > 0 }
        .map { convert($0.bounds, from: $0) }
      let occupancy = Occupancy(end: frames.filter { $0.intersects(bounds) }.map(\.maxX).max() ?? 0, middle: frames.first?.midY)
      guard last != occupancy else { return }
      last = occupancy
      changed(occupancy)
    }
  }
}
