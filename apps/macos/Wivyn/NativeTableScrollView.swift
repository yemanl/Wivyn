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

  func makeCoordinator() -> NativeTableCoordinator<RowContent> {
    NativeTableCoordinator(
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
    scroll.onWindowAttached = { [weak coordinator = context.coordinator] in
      coordinator?.handleWindowAttached()
    }
    scroll.onLayout = { [weak coordinator = context.coordinator] in
      coordinator?.initialLoadIfReady()
    }
    context.coordinator.initialLoadIfReady()
    return scroll
  }

  func updateNSView(_ scroll: ZeroOverdrawScrollView, context: Context) {
    scroll.telemetryTag = telemetryTag
    scroll.opaqueBackdropColor = opaqueBackdropColor
    scroll.hasVerticalScroller = showsIndicators
    if scroll.contentInsets.top != topPadding || scroll.contentInsets.bottom != bottomPadding {
      scroll.contentInsets = NSEdgeInsets(top: topPadding, left: 0, bottom: bottomPadding, right: 0)
    }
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

  static func dismantleNSView(_ scroll: ZeroOverdrawScrollView, coordinator: NativeTableCoordinator<RowContent>) {
    coordinator.teardown()
    scroll.teardown()
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: ZeroOverdrawScrollView, context: Context) -> CGSize? {
    guard let w = proposal.width, let h = proposal.height else { return nil }
    return CGSize(width: w, height: h)
  }
}
