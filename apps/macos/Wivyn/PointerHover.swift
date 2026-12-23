import AppKit
import QuartzCore
import SwiftUI

// MARK: Pointer Hover Coordinator

private struct HoverScopeKey: EnvironmentKey {
  static let defaultValue: Int = 0
}

extension EnvironmentValues {
  var hoverScope: Int {
    get { self[HoverScopeKey.self] }
    set { self[HoverScopeKey.self] = newValue }
  }
}

/// Single window-level pointer coordinator driving all `Haze` radial mist layers and `.scrollSafeHover` sensors.
/// Replaces 100+ per-row SwiftUI `HoverResponder`s with one lightweight local event monitor that pauses in O(1)
/// during scrolling, updates `Haze`'s `CAGradientLayer` directly on Core Animation with zero SwiftUI invalidation,
/// and re-evaluates hover once when momentum settles.
@MainActor final class PointerHoverCoordinator {
  static let shared = PointerHoverCoordinator()

  private struct WeakHaze {
    weak var view: HazeHostView?
    let id: ObjectIdentifier
    let order: UInt64
  }

  private struct WeakSensor {
    weak var view: HoverSensorView?
    let id: ObjectIdentifier
  }

  private struct ModalScope {
    let windowId: ObjectIdentifier
    let scope: Int
  }

  private var hazes: [ObjectIdentifier: [WeakHaze]] = [:]
  private var sensors: [ObjectIdentifier: [WeakSensor]] = [:]
  private var modalScopes: [ModalScope] = []
  private var nextOrder: UInt64 = 1
  private var nextScopeId: Int = 1
  private weak var activeHazeVisual: HazeHostView?
  private var hoveredHazes: Set<ObjectIdentifier> = []
  private var hoveredSensors: Set<ObjectIdentifier> = []
  private var installed = false
  private var reevaluateScheduled = false
  private var eventMonitor: Any?
  private var scrollObserverId: UUID?
  private var windowObservers: [NSObjectProtocol] = []

  private init() {}

  func allocateScope() -> Int {
    let id = nextScopeId
    nextScopeId += 1
    return id
  }

  func pushModalScope(_ scope: Int, in window: NSWindow) {
    let wid = ObjectIdentifier(window)
    modalScopes.removeAll { $0.windowId == wid && $0.scope == scope }
    modalScopes.append(ModalScope(windowId: wid, scope: scope))
    clearHover(in: wid)
  }

  func popModalScope(_ scope: Int) {
    let affected = Set(modalScopes.filter { $0.scope == scope }.map(\.windowId))
    modalScopes.removeAll { $0.scope == scope }
    for wid in affected {
      clearHover(in: wid)
    }
  }

  func register(_ view: HazeHostView, in window: NSWindow) {
    installIfNeeded()
    let wid = ObjectIdentifier(window)
    let id = ObjectIdentifier(view)
    var list = hazes[wid] ?? []
    list.removeAll { $0.view == nil || $0.id == id }
    list.append(WeakHaze(view: view, id: id, order: nextOrder))
    nextOrder &+= 1
    hazes[wid] = list
  }

  func unregister(_ view: HazeHostView, from window: NSWindow?) {
    let id = ObjectIdentifier(view)
    if activeHazeVisual === view {
      view.setVisualHover(false, at: nil)
      activeHazeVisual = nil
    }
    if hoveredHazes.remove(id) != nil {
      view.setPointerInside(false)
    }
    if let window {
      let wid = ObjectIdentifier(window)
      hazes[wid]?.removeAll { $0.view == nil || $0.id == id }
      if hazes[wid]?.isEmpty == true { hazes.removeValue(forKey: wid) }
    } else {
      for wid in Array(hazes.keys) {
        hazes[wid]?.removeAll { $0.view == nil || $0.id == id }
        if hazes[wid]?.isEmpty == true { hazes.removeValue(forKey: wid) }
      }
    }
  }

  func register(_ view: HoverSensorView, in window: NSWindow) {
    installIfNeeded()
    let wid = ObjectIdentifier(window)
    let id = ObjectIdentifier(view)
    var list = sensors[wid] ?? []
    list.removeAll { $0.view == nil || $0.id == id }
    list.append(WeakSensor(view: view, id: id))
    sensors[wid] = list
  }

  func unregister(_ view: HoverSensorView, from window: NSWindow?) {
    let id = ObjectIdentifier(view)
    if hoveredSensors.remove(id) != nil {
      view.setHovered(false)
    }
    if let window {
      let wid = ObjectIdentifier(window)
      sensors[wid]?.removeAll { $0.view == nil || $0.id == id }
      if sensors[wid]?.isEmpty == true { sensors.removeValue(forKey: wid) }
    } else {
      for wid in Array(sensors.keys) {
        sensors[wid]?.removeAll { $0.view == nil || $0.id == id }
        if sensors[wid]?.isEmpty == true { sensors.removeValue(forKey: wid) }
      }
    }
  }

  private func installIfNeeded() {
    guard !installed else { return }
    installed = true
    ScrollActivity.ensureInstalled()

    eventMonitor = NSEvent.addLocalMonitorForEvents(
      matching: [.mouseMoved, .leftMouseDragged, .mouseExited, .leftMouseUp, .rightMouseUp]
    ) { [weak self] event in
      guard let self else { return event }
      if ScrollActivity.isScrolling {
        return event
      }
      if event.type == .leftMouseUp || event.type == .rightMouseUp {
        // Clicks can expand/collapse rows or change layout under a stationary cursor.
        self.scheduleReevaluate()
      } else if event.type == .mouseExited {
        self.reevaluateAtCurrentMouseLocation()
      } else {
        self.handlePointerEvent(event)
      }
      return event
    }

    scrollObserverId = ScrollActivity.addObserver { [weak self] scrolling in
      guard let self else { return }
      if scrolling {
        self.clearAllHover()
      } else {
        self.reevaluateAtCurrentMouseLocation()
      }
    }

    let center = NotificationCenter.default
    let clearNames: [Notification.Name] = [
      NSApplication.didResignActiveNotification,
      NSWindow.didResignKeyNotification,
      NSMenu.didBeginTrackingNotification,
    ]
    for name in clearNames {
      windowObservers.append(center.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in
        if Thread.isMainThread {
          MainActor.assumeIsolated { self?.clearAllHover() }
        } else {
          Task { @MainActor in self?.clearAllHover() }
        }
      })
    }
  }

  private func handlePointerEvent(_ event: NSEvent) {
    if let window = event.window, window.isVisible {
      evaluate(in: window, locationInWindow: event.locationInWindow)
    } else {
      reevaluateAtCurrentMouseLocation()
    }
  }

  func scheduleReevaluate() {
    guard !ScrollActivity.isScrolling, !reevaluateScheduled else { return }
    reevaluateScheduled = true
    Task { @MainActor [weak self] in
      await Task.yield()
      guard let self else { return }
      self.reevaluateScheduled = false
      self.reevaluateAtCurrentMouseLocation()
    }
  }

  func hasActiveHover(in window: NSWindow) -> Bool {
    guard !hoveredSensors.isEmpty || !hoveredHazes.isEmpty || activeHazeVisual != nil else { return false }
    let wid = ObjectIdentifier(window)
    return sensors[wid] != nil || hazes[wid] != nil
  }

  func reevaluateAtCurrentMouseLocation() {
    guard !ScrollActivity.isScrolling else {
      clearAllHover()
      return
    }
    let screenPoint = NSEvent.mouseLocation
    // Check ordered visible windows front-to-back so popovers / MenuBarExtra / floating panels win over main window.
    for window in NSApp.orderedWindows where window.isVisible && window.alphaValue > 0.01 {
      let wid = ObjectIdentifier(window)
      guard hazes[wid] != nil || sensors[wid] != nil else { continue }
      guard window.frame.contains(screenPoint) else { continue }
      guard NSApp.isActive || window.isKeyWindow else { continue }
      let pt = window.convertPoint(fromScreen: screenPoint)
      evaluate(in: window, locationInWindow: pt)
      return
    }
    clearAllHover()
  }

  private func evaluate(in window: NSWindow, locationInWindow: NSPoint) {
    guard window.isVisible, NSApp.isActive || window.isKeyWindow else {
      clearAllHover()
      return
    }
    let wid = ObjectIdentifier(window)

    // Clear hover in any other windows if pointer moved between windows.
    for otherWid in Set(hazes.keys).union(sensors.keys) where otherWid != wid {
      clearHover(in: otherWid)
    }

    if let content = window.contentView, !content.bounds.contains(content.convert(locationInWindow, from: nil)) {
      clearHover(in: wid)
      return
    }

    // Determine topmost covering panel (AnchoredPanel) or in-window modal scope (Sheet / QuickSwitcher / peek).
    let coveringPanel = PanelCover.panels.last { panel in
      panel.window === window
        && !panel.isHiddenOrHasHiddenAncestor
        && panel.bounds.contains(panel.convert(locationInWindow, from: nil))
    }
    let requiredScope: Int? = coveringPanel == nil
      ? modalScopes.last(where: { $0.windowId == wid })?.scope
      : nil

    func isEligible(_ view: NSView, scope: Int) -> Bool {
      guard !view.isHiddenOrHasHiddenAncestor, view.alphaValue > 0.01 else { return false }
      if let coveringPanel {
        guard view.isDescendant(of: coveringPanel) else { return false }
      } else if let requiredScope {
        guard scope == requiredScope else { return false }
      }
      return true
    }

    // 1. Evaluate HazeHostViews
    var nextHoveredHazes = Set<ObjectIdentifier>()
    var bestVisual: (view: HazeHostView, point: CGPoint, order: UInt64)?
    if var entries = hazes[wid] {
      var pruned = false
      for entry in entries {
        guard let view = entry.view else { pruned = true; continue }
        guard view.tracksHover, isEligible(view, scope: view.hoverScope) else { continue }
        let local = view.convert(locationInWindow, from: nil)
        // macOS 14+ leaves clipsToBounds=false by default, so visibleRect is not clipped to bounds.
        let vis = view.visibleRect.intersection(view.bounds)
        guard !vis.isEmpty, vis.contains(local) else { continue }
        nextHoveredHazes.insert(entry.id)
        if view.hazeActive {
          if let current = bestVisual {
            if Self.prefers(view, order: entry.order, over: current.view, order: current.order) {
              bestVisual = (view, local, entry.order)
            }
          } else {
            bestVisual = (view, local, entry.order)
          }
        }
      }
      if pruned {
        entries.removeAll { $0.view == nil }
        hazes[wid] = entries.isEmpty ? nil : entries
      }
    }

    if let previousVisual = activeHazeVisual, previousVisual !== bestVisual?.view {
      previousVisual.setVisualHover(false, at: nil)
    }
    if let best = bestVisual {
      activeHazeVisual = best.view
      best.view.setVisualHover(true, at: best.point)
    } else {
      activeHazeVisual = nil
    }

    if let entries = hazes[wid] {
      for entry in entries {
        guard let view = entry.view else { continue }
        let nowIn = nextHoveredHazes.contains(entry.id)
        let wasIn = hoveredHazes.contains(entry.id)
        if nowIn != wasIn || view.pointerInside != nowIn {
          view.setPointerInside(nowIn)
        }
      }
    }
    // Keep hoveredHazes tracking only views in this window (other windows were cleared above).
    hoveredHazes = nextHoveredHazes

    // 2. Evaluate HoverSensorViews
    var nextHoveredSensors = Set<ObjectIdentifier>()
    if var entries = sensors[wid] {
      var pruned = false
      for entry in entries {
        guard let view = entry.view else { pruned = true; continue }
        guard isEligible(view, scope: view.hoverScope) else { continue }
        let local = view.convert(locationInWindow, from: nil)
        let vis = view.visibleRect.intersection(view.bounds)
        guard !vis.isEmpty, vis.contains(local) else { continue }
        nextHoveredSensors.insert(entry.id)
      }
      for entry in entries {
        guard let view = entry.view else { continue }
        let nowIn = nextHoveredSensors.contains(entry.id)
        let wasIn = hoveredSensors.contains(entry.id)
        if nowIn != wasIn || view.isHovered != nowIn {
          view.setHovered(nowIn)
        }
      }
      if pruned {
        entries.removeAll { $0.view == nil }
        sensors[wid] = entries.isEmpty ? nil : entries
      }
    }
    hoveredSensors = nextHoveredSensors
  }

  private static func prefers(_ a: NSView, order aOrder: UInt64, over b: NSView, order bOrder: UInt64) -> Bool {
    if a.isDescendant(of: b) { return true }
    if b.isDescendant(of: a) { return false }
    let aArea = a.bounds.width * a.bounds.height
    let bArea = b.bounds.width * b.bounds.height
    if abs(aArea - bArea) > 1 { return aArea < bArea }
    return aOrder > bOrder
  }

  private func clearHover(in wid: ObjectIdentifier) {
    if let visual = activeHazeVisual, let win = visual.window, ObjectIdentifier(win) == wid {
      visual.setVisualHover(false, at: nil)
      activeHazeVisual = nil
    }
    if let entries = hazes[wid] {
      for entry in entries where hoveredHazes.contains(entry.id) {
        entry.view?.setPointerInside(false)
        hoveredHazes.remove(entry.id)
      }
    }
    if let entries = sensors[wid] {
      for entry in entries where hoveredSensors.contains(entry.id) {
        entry.view?.setHovered(false)
        hoveredSensors.remove(entry.id)
      }
    }
  }

  private func clearAllHover() {
    if let visual = activeHazeVisual {
      visual.setVisualHover(false, at: nil)
      activeHazeVisual = nil
    }
    if !hoveredHazes.isEmpty {
      for entries in hazes.values {
        for entry in entries where hoveredHazes.contains(entry.id) {
          entry.view?.setPointerInside(false)
        }
      }
      hoveredHazes.removeAll(keepingCapacity: true)
    }
    if !hoveredSensors.isEmpty {
      for entries in sensors.values {
        for entry in entries where hoveredSensors.contains(entry.id) {
          entry.view?.setHovered(false)
        }
      }
      hoveredSensors.removeAll(keepingCapacity: true)
    }
  }
}

