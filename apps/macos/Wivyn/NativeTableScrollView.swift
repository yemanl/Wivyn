import AppKit
import QuartzCore
import SwiftUI

// MARK: - Virtualized Mode 3 NSTableView Scroll Engine

/// Descriptor for a single virtualized row inside `NativeTableScrollView`.
struct NativeTableRowDescriptor: Equatable {
  let id: String
  let reuseId: String
  let fingerprint: Int
}

/// High-performance virtualized vertical list built on `ZeroOverdrawScrollView` + `ZeroOverdrawClipView`
/// + `NSTableView` (ScrollLab Mode 3 architecture).
struct NativeTableScrollView<RowContent: View>: View {
  let rows: [NativeTableRowDescriptor]
  let scopeKey: String
  let showsIndicators: Bool
  let anchorBottomInitially: Bool
  let keepBottomPinnedOnGrowth: Bool
  let topPadding: CGFloat
  let bottomPadding: CGFloat
  let proxy: NativeScrollProxy?
  let telemetryTag: String
  let opaqueBackdropColor: Color?
  let onGeometryChange: ((ZeroOverdrawScrollView.ScrollGeometry) -> Void)?
  let onScrollingChange: ((Bool) -> Void)?
  let rowContent: (String, Int) -> RowContent

  @Environment(\.self) private var environment

  init(
    rows: [NativeTableRowDescriptor],
    scopeKey: String,
    showsIndicators: Bool = true,
    anchorBottomInitially: Bool = false,
    keepBottomPinnedOnGrowth: Bool = false,
    topPadding: CGFloat = 0,
    bottomPadding: CGFloat = 0,
    proxy: NativeScrollProxy? = nil,
    telemetryTag: String = "table-scroll",
    opaqueBackdropColor: Color? = nil,
    onGeometryChange: ((ZeroOverdrawScrollView.ScrollGeometry) -> Void)? = nil,
    onScrollingChange: ((Bool) -> Void)? = nil,
    @ViewBuilder rowContent: @escaping (String, Int) -> RowContent
  ) {
    self.rows = rows
    self.scopeKey = scopeKey
    self.showsIndicators = showsIndicators
    self.anchorBottomInitially = anchorBottomInitially
    self.keepBottomPinnedOnGrowth = keepBottomPinnedOnGrowth
    self.topPadding = topPadding
    self.bottomPadding = bottomPadding
    self.proxy = proxy
    self.telemetryTag = telemetryTag
    self.opaqueBackdropColor = opaqueBackdropColor
    self.onGeometryChange = onGeometryChange
    self.onScrollingChange = onScrollingChange
    self.rowContent = rowContent
  }

  var body: some View {
    _NativeTableRepresentable(
      rows: rows,
      scopeKey: scopeKey,
      showsIndicators: showsIndicators,
      anchorBottomInitially: anchorBottomInitially,
      keepBottomPinnedOnGrowth: keepBottomPinnedOnGrowth,
      topPadding: topPadding,
      bottomPadding: bottomPadding,
      proxy: proxy,
      telemetryTag: telemetryTag,
      opaqueBackdropColor: opaqueBackdropColor,
      environment: environment,
      onGeometryChange: onGeometryChange,
      onScrollingChange: onScrollingChange,
      rowContent: rowContent
    )
  }
}

private struct _NativeTableRepresentable<RowContent: View>: NSViewRepresentable {
  let rows: [NativeTableRowDescriptor]
  let scopeKey: String
  let showsIndicators: Bool
  let anchorBottomInitially: Bool
  let keepBottomPinnedOnGrowth: Bool
  let topPadding: CGFloat
  let bottomPadding: CGFloat
  let proxy: NativeScrollProxy?
  let telemetryTag: String
  let opaqueBackdropColor: Color?
  let environment: EnvironmentValues
  let onGeometryChange: ((ZeroOverdrawScrollView.ScrollGeometry) -> Void)?
  let onScrollingChange: ((Bool) -> Void)?
  let rowContent: (String, Int) -> RowContent

  func makeCoordinator() -> Coordinator {
    Coordinator(
      rows: rows,
      scopeKey: scopeKey,
      anchorBottomInitially: anchorBottomInitially,
      keepBottomPinnedOnGrowth: keepBottomPinnedOnGrowth,
      environment: environment,
      rowContent: rowContent
    )
  }

  func makeNSView(context: Context) -> ZeroOverdrawScrollView {
    let scroll = ZeroOverdrawScrollView(frame: .zero)
    scroll.telemetryTag = telemetryTag
    scroll.opaqueBackdropColor = opaqueBackdropColor
    scroll.hasVerticalScroller = showsIndicators
    scroll.hasHorizontalScroller = false
    scroll.contentInsets = NSEdgeInsets(top: topPadding, left: 0, bottom: bottomPadding, right: 0)
    scroll.onGeometryChange = onGeometryChange
    scroll.onScrollingChange = onScrollingChange

    let table = ZeroOverdrawTableView(frame: .zero)
    table.style = .plain
    table.headerView = nil
    table.backgroundColor = .clear
    table.selectionHighlightStyle = .none
    table.intercellSpacing = .zero
    table.usesAutomaticRowHeights = false
    table.floatsGroupRows = false
    table.wantsLayer = true
    table.layerContentsRedrawPolicy = .never

    let col = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("main"))
    col.resizingMask = .autoresizingMask
    table.addTableColumn(col)
    table.columnAutoresizingStyle = .uniformColumnAutoresizingStyle
    table.dataSource = context.coordinator
    table.delegate = context.coordinator

    scroll.documentView = table
    context.coordinator.scrollView = scroll
    context.coordinator.tableView = table
    context.coordinator.attachProxy(proxy)
    context.coordinator.observeBounds(scroll: scroll)
    context.coordinator.initialLoadIfReady()
    return scroll
  }

  func updateNSView(_ scroll: ZeroOverdrawScrollView, context: Context) {
    scroll.telemetryTag = telemetryTag
    scroll.opaqueBackdropColor = opaqueBackdropColor
    scroll.hasVerticalScroller = showsIndicators
    scroll.onGeometryChange = onGeometryChange
    scroll.onScrollingChange = onScrollingChange

    let c = context.coordinator
    c.environment = environment
    c.rowContent = rowContent
    c.anchorBottomInitially = anchorBottomInitially
    c.keepBottomPinnedOnGrowth = keepBottomPinnedOnGrowth
    c.attachProxy(proxy)
    c.applyUpdate(newRows: rows, newScopeKey: scopeKey)
  }

  static func dismantleNSView(_ scroll: ZeroOverdrawScrollView, coordinator: Coordinator) {
    coordinator.teardown()
    scroll.teardown()
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: ZeroOverdrawScrollView, context: Context) -> CGSize? {
    guard let w = proposal.width, let h = proposal.height else { return nil }
    return CGSize(width: w, height: h)
  }

  @MainActor
  final class Coordinator: NSObject, NSTableViewDataSource, NSTableViewDelegate {
    var rows: [NativeTableRowDescriptor]
    var scopeKey: String
    var anchorBottomInitially: Bool
    var keepBottomPinnedOnGrowth: Bool
    var environment: EnvironmentValues
    var rowContent: (String, Int) -> RowContent

    weak var scrollView: ZeroOverdrawScrollView?
    weak var tableView: NSTableView?

    private var heightCache: [String: (fingerprint: Int, width: Int, height: CGFloat)] = [:]
    private let cellPool = NativeTableCellPool()
    private var lastViewportWidth: Int = 0
    private var hasLoadedOnce: Bool = false
    private var isPinnedToBottom: Bool
    private var needsInitialBottomSnap: Bool
    private var boundsObserver: NSObjectProtocol?
    private var frameObserver: NSObjectProtocol?
    private var scrollActivityToken: UUID?
    private var pendingRows: [NativeTableRowDescriptor]?
    private var pendingHeightUpdates: [String: CGFloat] = [:]
    private var measureController: NSHostingController<AnyView>?
    private var measureNonce: Int = 0

    init(
      rows: [NativeTableRowDescriptor],
      scopeKey: String,
      anchorBottomInitially: Bool,
      keepBottomPinnedOnGrowth: Bool,
      environment: EnvironmentValues,
      rowContent: @escaping (String, Int) -> RowContent
    ) {
      self.rows = rows
      self.scopeKey = scopeKey
      self.anchorBottomInitially = anchorBottomInitially
      self.keepBottomPinnedOnGrowth = keepBottomPinnedOnGrowth
      self.environment = environment
      self.rowContent = rowContent
      self.isPinnedToBottom = anchorBottomInitially
      self.needsInitialBottomSnap = anchorBottomInitially
    }

    func teardown() {
      cellPool.cancelPrewarm()
      if let boundsObserver { NotificationCenter.default.removeObserver(boundsObserver); self.boundsObserver = nil }
      if let frameObserver { NotificationCenter.default.removeObserver(frameObserver); self.frameObserver = nil }
      if let token = scrollActivityToken { ScrollActivity.removeObserver(token); scrollActivityToken = nil }
    }

    func observeBounds(scroll: ZeroOverdrawScrollView) {
      boundsObserver = NotificationCenter.default.addObserver(
        forName: NSView.boundsDidChangeNotification, object: scroll.contentView, queue: nil
      ) { [weak self] _ in MainActor.assumeIsolated { self?.updatePinnedToBottomState() } }
      frameObserver = NotificationCenter.default.addObserver(
        forName: NSView.frameDidChangeNotification, object: scroll.contentView, queue: nil
      ) { [weak self] _ in MainActor.assumeIsolated { self?.handleViewportResize() } }
      scrollActivityToken = ScrollActivity.addObserver { [weak self] active in
        guard let self else { return }
        if active {
          self.cellPool.cancelPrewarm()
          return
        }
        if let queued = self.pendingRows {
          self.pendingRows = nil
          self.applyUpdate(newRows: queued, newScopeKey: self.scopeKey)
        }
        if !self.pendingHeightUpdates.isEmpty, let table = self.tableView {
          let updates = self.pendingHeightUpdates
          self.pendingHeightUpdates.removeAll(keepingCapacity: true)
          for (rowId, h) in updates {
            self.handleCellHeightChange(tableView: table, rowId: rowId, newHeight: h)
          }
        }
        self.kickIdlePrewarm()
      }
    }

    func initialLoadIfReady() {
      guard !hasLoadedOnce, let scroll = scrollView, let table = tableView else { return }
      let w = Int(scroll.contentSize.width.rounded())
      let h = Int(scroll.contentView.bounds.height.rounded())
      guard w >= 10, h >= 10 else { return }
      hasLoadedOnce = true
      lastViewportWidth = w
      if let col = table.tableColumns.first { col.width = CGFloat(w) }
      heightCache.removeAll(keepingCapacity: true)
      table.reloadData()
      if anchorBottomInitially {
        scrollToBottom(animated: false)
        scheduleInitialBottomSnap()
      }
      table.prepareContent(in: table.visibleRect)
      scroll.emitGeometryIfChanged()
      kickIdlePrewarm()
    }

    func scheduleInitialBottomSnap() {
      needsInitialBottomSnap = true
      Task { @MainActor [weak self] in
        await Task.yield()
        guard let self, self.needsInitialBottomSnap else { return }
        self.needsInitialBottomSnap = false
        self.scrollToBottom(animated: false)
      }
    }

    func attachProxy(_ proxy: NativeScrollProxy?) {
      guard let proxy else { return }
      proxy.onScrollToTop = { [weak self] animated in self?.scrollToOriginY(self?.minScrollY() ?? 0, animated: animated) }
      proxy.onScrollToBottom = { [weak self] animated in self?.scrollToBottom(animated: animated) }
      proxy.onScrollToId = { [weak self] id, anchor, animated in self?.scrollToRow(id: id, anchor: anchor, animated: animated) }
    }

    private func minScrollY() -> CGFloat { -(scrollView?.contentInsets.top ?? 0) }

    private func contentTotalHeight(table: NSTableView) -> CGFloat {
      guard !rows.isEmpty else { return 0 }
      return table.rect(ofRow: rows.count - 1).maxY
    }

    private func maxScrollY(scroll: ZeroOverdrawScrollView, table: NSTableView) -> CGFloat {
      let minY = -scroll.contentInsets.top
      return max(minY, contentTotalHeight(table: table) + scroll.contentInsets.bottom - scroll.contentView.bounds.height)
    }

    private func updatePinnedToBottomState() {
      guard let scroll = scrollView, let table = tableView else { return }
      isPinnedToBottom = (maxScrollY(scroll: scroll, table: table) - scroll.contentView.bounds.origin.y) <= 44
    }

    private func handleViewportResize() {
      guard let scroll = scrollView, let table = tableView else { return }
      let w = Int(scroll.contentSize.width.rounded())
      guard w >= 10 else { return }
      if !hasLoadedOnce { initialLoadIfReady(); return }
      let wasPinned = isPinnedToBottom
      if abs(w - lastViewportWidth) > 1 {
        lastViewportWidth = w
        if let col = table.tableColumns.first { col.width = CGFloat(w) }
        heightCache.removeAll(keepingCapacity: true)
        NSAnimationContext.runAnimationGroup { ctx in
          ctx.duration = 0
          table.noteHeightOfRows(withIndexesChanged: IndexSet(integersIn: 0..<rows.count))
        }
        if keepBottomPinnedOnGrowth && wasPinned {
          scrollToBottom(animated: false)
        } else {
          let clamped = min(max(minScrollY(), scroll.contentView.bounds.origin.y), maxScrollY(scroll: scroll, table: table))
          if abs(clamped - scroll.contentView.bounds.origin.y) > 0.5 { scrollToOriginY(clamped, animated: false) }
        }
      } else if keepBottomPinnedOnGrowth && wasPinned {
        scrollToBottom(animated: false)
      }
      scroll.emitGeometryIfChanged()
    }

    func applyUpdate(newRows: [NativeTableRowDescriptor], newScopeKey: String) {
      guard let table = tableView, let scroll = scrollView else {
        rows = newRows
        scopeKey = newScopeKey
        return
      }
      if !hasLoadedOnce {
        rows = newRows
        scopeKey = newScopeKey
        initialLoadIfReady()
        return
      }

      if newScopeKey != scopeKey {
        pendingRows = nil
        pendingHeightUpdates.removeAll(keepingCapacity: true)
        scopeKey = newScopeKey
        rows = newRows
        heightCache.removeAll(keepingCapacity: true)
        cellPool.removeAll()
        isPinnedToBottom = anchorBottomInitially
        table.reloadData()
        if anchorBottomInitially {
          scrollToBottom(animated: false)
          scheduleInitialBottomSnap()
        } else {
          scrollToOriginY(minScrollY(), animated: false)
        }
        table.prepareContent(in: table.visibleRect)
        scroll.emitGeometryIfChanged()
        kickIdlePrewarm()
        return
      }

      if ScrollActivity.isScrolling {
        if newRows != rows { pendingRows = newRows }
        return
      }

      let oldRows = rows
      guard oldRows != newRows else { return }

      let wasPinned = isPinnedToBottom
      let oldIds = oldRows.map(\.id)
      let newIds = newRows.map(\.id)
      rows = newRows

      if oldIds == newIds {
        var changedIndexes = IndexSet()
        let colW = effectiveColumnWidth(table: table)
        for i in 0..<newRows.count where oldRows[i].fingerprint != newRows[i].fingerprint {
          let row = newRows[i]
          heightCache.removeValue(forKey: row.id)
          changedIndexes.insert(i)
          if let cell = table.view(atColumn: 0, row: i, makeIfNecessary: false) as? NativeTableHostingCell {
            cell.configure(rowId: row.id, fingerprint: row.fingerprint, view: makeHostedRow(id: row.id, index: i, width: colW), width: colW)
          }
        }
        if !changedIndexes.isEmpty {
          NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0
            table.noteHeightOfRows(withIndexesChanged: changedIndexes)
          }
        }
      } else {
        let prepended = oldIds.first.flatMap { firstOld in newIds.firstIndex(of: firstOld) }
        let savedOffsetY = scroll.contentView.bounds.origin.y
        let savedFirstOldTop = prepended != nil ? table.rect(ofRow: 0).minY : 0

        let validIds = Set(newIds)
        heightCache = heightCache.filter { validIds.contains($0.key) }
        cellPool.filter(validIds: validIds)
        table.reloadData()

        if let shiftedIndex = prepended, shiftedIndex > 0, !wasPinned {
          let delta = table.rect(ofRow: shiftedIndex).minY - savedFirstOldTop
          if abs(delta) > 0.5 { scrollToOriginY(savedOffsetY + delta, animated: false) }
        } else if oldIds.isEmpty && anchorBottomInitially {
          scrollToBottom(animated: false)
        }
        kickIdlePrewarm()
      }

      if keepBottomPinnedOnGrowth && wasPinned && !ScrollActivity.isScrolling { scrollToBottom(animated: false) }
      scroll.emitGeometryIfChanged()
    }

    func numberOfRows(in tableView: NSTableView) -> Int { hasLoadedOnce ? rows.count : 0 }

    func tableView(_ tableView: NSTableView, heightOfRow rowIndex: Int) -> CGFloat {
      guard rowIndex >= 0 && rowIndex < rows.count else { return 1 }
      let row = rows[rowIndex]
      let colW = effectiveColumnWidth(table: tableView)
      let widthKey = Int(colW.rounded())
      if let cached = heightCache[row.id], cached.fingerprint == row.fingerprint, cached.width == widthKey {
        return cached.height
      }
      let measured = measureRowHeight(id: row.id, index: rowIndex, width: colW)
      heightCache[row.id] = (row.fingerprint, widthKey, measured)
      return measured
    }

    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row rowIndex: Int) -> NSView? {
      guard rowIndex >= 0 && rowIndex < rows.count else { return nil }
      let row = rows[rowIndex]
      let colW = effectiveColumnWidth(table: tableView)
      if let cached = cellPool.cell(for: row.id) {
        if !cached.matches(rowId: row.id, fingerprint: row.fingerprint, width: colW) {
          cached.configure(rowId: row.id, fingerprint: row.fingerprint, view: makeHostedRow(id: row.id, index: rowIndex, width: colW), width: colW)
        }
        return cached
      }
      let cell = NativeTableHostingCell()
      cell.configure(rowId: row.id, fingerprint: row.fingerprint, view: makeHostedRow(id: row.id, index: rowIndex, width: colW), width: colW)
      cellPool.store(cell, for: row.id, tableView: tableView, rows: rows)
      return cell
    }

    private func kickIdlePrewarm() {
      guard hasLoadedOnce, !ScrollActivity.isScrolling, let table = tableView, !rows.isEmpty else { return }
      let colW = effectiveColumnWidth(table: table)
      cellPool.schedulePrewarm(
        tableView: table,
        rows: rows,
        width: colW,
        heightForRow: { [weak self, weak table] idx in
          guard let self, let table else { return 1 }
          return self.tableView(table, heightOfRow: idx)
        },
        makeView: { [weak self] id, idx, width in
          self?.makeHostedRow(id: id, index: idx, width: width) ?? AnyView(EmptyView())
        }
      )
    }

    private func handleCellHeightChange(tableView: NSTableView, rowId: String, newHeight: CGFloat) {
      guard let idx = rows.firstIndex(where: { $0.id == rowId }) else { return }
      let colW = Int(effectiveColumnWidth(table: tableView).rounded())
      let clamped = max(1, (newHeight * 2).rounded() / 2)
      if let existing = heightCache[rowId], abs(existing.height - clamped) < 0.5, existing.width == colW { return }
      let wasPinned = isPinnedToBottom
      heightCache[rowId] = (rows[idx].fingerprint, colW, clamped)
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      NSAnimationContext.runAnimationGroup { ctx in
        ctx.duration = 0
        ctx.allowsImplicitAnimation = false
        tableView.noteHeightOfRows(withIndexesChanged: IndexSet(integer: idx))
      }
      if keepBottomPinnedOnGrowth && wasPinned && !ScrollActivity.isScrolling, let scroll = scrollView {
        scrollToOriginY(maxScrollY(scroll: scroll, table: tableView), animated: false)
        isPinnedToBottom = true
      }
      CATransaction.commit()
      scrollView?.emitGeometryIfChanged()
    }

    private func effectiveColumnWidth(table: NSTableView) -> CGFloat {
      max(240, scrollView?.contentSize.width ?? table.bounds.width)
    }

    private func makeHostedRow(id: String, index: Int, width: CGFloat) -> AnyView {
      let env = environment
      let onResize: (CGFloat) -> Void = { [weak self] newHeight in
        guard let self, let table = self.tableView else { return }
        if ScrollActivity.isScrolling {
          self.pendingHeightUpdates[id] = newHeight
          return
        }
        self.handleCellHeightChange(tableView: table, rowId: id, newHeight: newHeight)
      }
      return AnyView(
        rowContent(id, index)
          .frame(width: width, alignment: .topLeading)
          .onGeometryChange(for: CGFloat.self) { ($0.size.height * 2).rounded() / 2 } action: { oldH, newH in
            guard oldH > 0, newH > 1, abs(newH - oldH) >= 0.5 else { return }
            onResize(newH)
          }
          .transformEnvironment(\.self) { $0 = env }
      )
    }

    private func measureRowHeight(id: String, index: Int, width: CGFloat) -> CGFloat {
      let controller: NSHostingController<AnyView>
      if let existing = measureController {
        controller = existing
      } else {
        let created = NSHostingController(rootView: AnyView(EmptyView()))
        created.sizingOptions = []
        created.safeAreaRegions = []
        measureController = created
        controller = created
      }
      measureNonce &+= 1
      controller.rootView = AnyView(makeHostedRow(id: id, index: index, width: width).id(measureNonce))
      let fit = controller.sizeThatFits(in: CGSize(width: width, height: CGFloat.greatestFiniteMagnitude))
      return max(1, ceil(fit.height))
    }

    func scrollToBottom(animated: Bool) {
      guard let scroll = scrollView, let table = tableView, scroll.contentView.bounds.height >= 10 else { return }
      table.layoutSubtreeIfNeeded()
      scrollToOriginY(maxScrollY(scroll: scroll, table: table), animated: animated)
      isPinnedToBottom = true
    }

    func scrollToRow(id: String, anchor: UnitPoint, animated: Bool) {
      guard let scroll = scrollView, let table = tableView,
            let idx = rows.firstIndex(where: { $0.id == id }) else { return }
      let rect = table.rect(ofRow: idx)
      let clipH = scroll.contentView.bounds.height
      let rawY = rect.minY - (clipH - rect.height) * anchor.y
      let clamped = min(max(minScrollY(), rawY), maxScrollY(scroll: scroll, table: table))
      scrollToOriginY(clamped, animated: animated)
    }

    private func scrollToOriginY(_ y: CGFloat, animated: Bool) {
      guard let scroll = scrollView else { return }
      scroll.syncExternalScrollOriginY(y)
      let point = CGPoint(x: scroll.contentView.bounds.origin.x, y: y)
      if animated {
        NSAnimationContext.runAnimationGroup { ctx in
          ctx.duration = 0.24
          ctx.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
          scroll.contentView.animator().setBoundsOrigin(point)
        }
      } else {
        ScrollActivity.performProgrammaticScroll {
          scroll.contentView.scroll(to: point)
          scroll.reflectScrolledClipView(scroll.contentView)
        }
      }
      scroll.emitGeometryIfChanged()
    }
  }
}
