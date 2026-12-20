import AppKit
import QuartzCore
import SwiftUI

/// Bounded LRU cell cache + time-budgeted idle pre-warmer for `NativeTableScrollView`.
///
/// Pre-builds and lays out offscreen `NativeTableHostingCell` instances outward from the visible
/// viewport using `<= 2.5 ms` per RunLoop turn, and yields immediately whenever `ScrollActivity.isScrolling`
/// turns `true`. This eliminates cold-scroll SwiftUI/TextKit 2 cell instantiation spikes without
/// competing with active 160Hz scroll frames.
@MainActor
final class NativeTableCellPool {
  let maxCachedCells = 128

  private var cellCache: [String: NativeTableHostingCell] = [:]
  private var cellLRU: [String] = []
  private var generation: Int = 0
  private var scheduled = false
  private var queue: [Int] = []
  private var cursor: Int = 0

  /// Per-tick wall-clock budget (seconds) so idle pre-warming never drops a frame or delays input.
  private let budgetSeconds: CFTimeInterval = 0.0025

  func cell(for rowId: String) -> NativeTableHostingCell? {
    guard let existing = cellCache[rowId] else { return nil }
    touchLRU(rowId)
    return existing
  }

  func store(
    _ cell: NativeTableHostingCell,
    for rowId: String,
    tableView: NSTableView,
    rows: [NativeTableRowDescriptor]
  ) {
    cellCache[rowId] = cell
    touchLRU(rowId)
    evictLRUIfNeeded(tableView: tableView, rows: rows)
  }

  func filter(validIds: Set<String>) {
    cellCache = cellCache.filter { validIds.contains($0.key) }
    cellLRU.removeAll { !validIds.contains($0) }
  }

  func removeAll() {
    cancelPrewarm()
    cellCache.removeAll(keepingCapacity: true)
    cellLRU.removeAll(keepingCapacity: true)
  }

  func cancelPrewarm() {
    generation &+= 1
    scheduled = false
    queue.removeAll(keepingCapacity: true)
    cursor = 0
  }

  /// Schedules outward-from-viewport idle cell & height pre-warming within `<= 2.5 ms` per RunLoop turn.
  func schedulePrewarm(
    tableView: NSTableView,
    rows: [NativeTableRowDescriptor],
    width: CGFloat,
    heightForRow: @escaping @MainActor (Int) -> CGFloat,
    makeView: @escaping @MainActor (String, Int, CGFloat) -> AnyView
  ) {
    cancelPrewarm()
    guard !rows.isEmpty, width >= 10, !ScrollActivity.isScrolling else { return }

    let visible = tableView.rows(in: tableView.visibleRect)
    let rowCount = rows.count
    let visStart = max(0, min(rowCount - 1, visible.location))
    let visEnd = max(visStart, min(rowCount - 1, visible.location + max(0, visible.length - 1)))
    let limit = min(rowCount, maxCachedCells)
    queue.reserveCapacity(limit)

    var up = visStart - 1
    var down = visEnd + 1
    while queue.count < limit && (up >= 0 || down < rowCount) {
      if up >= 0 {
        queue.append(up)
        up -= 1
      }
      if queue.count < limit && down < rowCount {
        queue.append(down)
        down += 1
      }
    }
    guard !queue.isEmpty else { return }

    let myGen = generation
    scheduled = true
    enqueueNextTick(
      gen: myGen,
      tableView: tableView,
      rows: rows,
      width: width,
      heightForRow: heightForRow,
      makeView: makeView
    )
  }

  private func enqueueNextTick(
    gen: Int,
    tableView: NSTableView,
    rows: [NativeTableRowDescriptor],
    width: CGFloat,
    heightForRow: @escaping @MainActor (Int) -> CGFloat,
    makeView: @escaping @MainActor (String, Int, CGFloat) -> AnyView
  ) {
    Task { @MainActor [weak self, weak tableView] in
      await Task.yield()
      guard let self, let tableView else { return }
      self.runTick(
        gen: gen,
        tableView: tableView,
        rows: rows,
        width: width,
        heightForRow: heightForRow,
        makeView: makeView
      )
    }
  }

  private func runTick(
    gen: Int,
    tableView: NSTableView,
    rows: [NativeTableRowDescriptor],
    width: CGFloat,
    heightForRow: @escaping @MainActor (Int) -> CGFloat,
    makeView: @escaping @MainActor (String, Int, CGFloat) -> AnyView
  ) {
    guard gen == generation, scheduled, tableView.window != nil else {
      scheduled = false
      return
    }
    if ScrollActivity.isScrolling {
      scheduled = false
      return
    }
    let start = CACurrentMediaTime()
    while cursor < queue.count {
      if ScrollActivity.isScrolling || gen != generation {
        scheduled = false
        return
      }
      let idx = queue[cursor]
      cursor += 1
      guard idx >= 0 && idx < rows.count else { continue }
      // Pre-warm row heights only while offscreen; never call `layoutSubtreeIfNeeded()` on a detached
      // `NSHostingView` (`window == nil`), which would rasterize SwiftUI `Text` layers at 1x non-Retina scale.
      // In-window Retina cell warm-up is handled natively by `ZeroOverdrawTableView.prepareContent(in:)`.
      _ = heightForRow(idx)

      if (CACurrentMediaTime() - start) >= budgetSeconds {
        break
      }
    }
    if cursor < queue.count && gen == generation && !ScrollActivity.isScrolling {
      enqueueNextTick(
        gen: gen,
        tableView: tableView,
        rows: rows,
        width: width,
        heightForRow: heightForRow,
        makeView: makeView
      )
    } else {
      scheduled = false
    }
  }

  private func touchLRU(_ id: String) {
    if let idx = cellLRU.firstIndex(of: id) { cellLRU.remove(at: idx) }
    cellLRU.append(id)
  }

  private func evictLRUIfNeeded(tableView: NSTableView, rows: [NativeTableRowDescriptor]) {
    guard cellCache.count > maxCachedCells else { return }
    let visible = tableView.rows(in: tableView.visibleRect)
    let visibleIds: Set<String> = Set(
      (max(0, visible.location)..<min(rows.count, visible.location + visible.length)).map { rows[$0].id }
    )
    var idx = 0
    while cellCache.count > maxCachedCells && idx < cellLRU.count {
      let candidate = cellLRU[idx]
      if !visibleIds.contains(candidate) {
        cellLRU.remove(at: idx)
        cellCache.removeValue(forKey: candidate)
      } else {
        idx += 1
      }
    }
  }
}

/// `NSHostingView` subclass that stays frozen (`layout` & `needsUpdateConstraints` skipped) while scrolling
/// when neither its content, bounds, nor backing scale factor changed, preventing `geometryInWindowDidChange`
/// from bubbling constraint invalidations while guaranteeing native Retina crispness on every display.
@MainActor
final class ScrollFrozenHostingView<Content: View>: NSHostingView<Content> {
  private var lastLaidOutSize: CGSize = .zero
  private var lastLaidOutScale: CGFloat = 0
  private var contentDirty = true
  private var axHydrated = false

  private var effectiveScale: CGFloat {
    window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
  }

  private var isLayoutCurrent: Bool {
    !contentDirty && bounds.size == lastLaidOutSize && lastLaidOutSize.width > 0 && lastLaidOutScale == effectiveScale
  }

  override var needsUpdateConstraints: Bool {
    get { super.needsUpdateConstraints }
    set {
      if ScrollActivity.isScrolling && newValue && isLayoutCurrent { return }
      super.needsUpdateConstraints = newValue
    }
  }

  func markContentDirty() {
    contentDirty = true
  }

  func syncBackingScaleIfNeeded() {
    guard let scale = window?.backingScaleFactor, scale != lastLaidOutScale else { return }
    contentDirty = true
    Self.applyContentsScale(scale, to: layer)
    needsLayout = true
    needsDisplay = true
  }

  private static func applyContentsScale(_ scale: CGFloat, to layer: CALayer?) {
    guard let layer else { return }
    if layer.contentsScale != scale {
      layer.contentsScale = scale
      layer.setNeedsDisplay()
    }
    if let sublayers = layer.sublayers {
      for sub in sublayers { applyContentsScale(scale, to: sub) }
    }
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if window == nil { axHydrated = false }
    syncBackingScaleIfNeeded()
  }

  override func accessibilityChildren() -> [Any]? {
    let initial = super.accessibilityChildren()
    if !axHydrated, window != nil, (initial?.isEmpty ?? true), let anyRoot = rootView as? AnyView {
      axHydrated = true
      if let refreshed = AnyView(anyRoot.id("ax-hydrated")) as? Content {
        rootView = refreshed
      }
      invalidateIntrinsicContentSize()
      needsLayout = true
      layoutSubtreeIfNeeded()
      return super.accessibilityChildren()
    }
    return initial
  }

  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    syncBackingScaleIfNeeded()
  }

  override func updateTrackingAreas() { guard !ScrollActivity.isScrolling else { return }; super.updateTrackingAreas() }
  override func resetCursorRects() { guard !ScrollActivity.isScrolling else { return }; super.resetCursorRects() }

  override func layout() {
    if ScrollActivity.isScrolling && isLayoutCurrent { return }
    super.layout()
    lastLaidOutSize = bounds.size
    if let scale = window?.backingScaleFactor, scale != lastLaidOutScale || contentDirty {
      lastLaidOutScale = scale
      Self.applyContentsScale(scale, to: layer)
    }
    contentDirty = false
  }
}

@MainActor
final class NativeTableHostingCell: NSView {
  private let hostView: ScrollFrozenHostingView<AnyView>
  private var currentRowId: String = ""
  private var currentFingerprint: Int = 0
  private var currentWidth: Int = 0

  override func updateTrackingAreas() { guard !ScrollActivity.isScrolling else { return }; super.updateTrackingAreas() }
  override func resetCursorRects() { guard !ScrollActivity.isScrolling else { return }; super.resetCursorRects() }

  init() {
    self.hostView = ScrollFrozenHostingView(rootView: AnyView(EmptyView()))
    super.init(frame: .zero)
    wantsLayer = true
    layerContentsRedrawPolicy = .never
    hostView.sizingOptions = []
    hostView.safeAreaRegions = []
    hostView.wantsLayer = true
    hostView.layerContentsRedrawPolicy = .onSetNeedsDisplay
    addSubview(hostView)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

  func matches(rowId: String, fingerprint: Int, width: CGFloat) -> Bool {
    rowId == currentRowId && fingerprint == currentFingerprint && Int(width.rounded()) == currentWidth
  }

  func configure(rowId: String, fingerprint: Int, view: AnyView, width: CGFloat) {
    let wKey = Int(width.rounded())
    if rowId == currentRowId && fingerprint == currentFingerprint && wKey == currentWidth { return }
    currentRowId = rowId
    currentFingerprint = fingerprint
    currentWidth = wKey
    hostView.markContentDirty()
    hostView.rootView = view
    needsLayout = true
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if window != nil && appearance != nil { appearance = nil }
    if let scale = window?.backingScaleFactor {
      layer?.contentsScale = scale
      hostView.syncBackingScaleIfNeeded()
    }
  }

  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    if let scale = window?.backingScaleFactor {
      layer?.contentsScale = scale
      hostView.syncBackingScaleIfNeeded()
    }
  }

  override func layout() {
    super.layout()
    if hostView.frame != bounds { hostView.frame = bounds }
  }
}
