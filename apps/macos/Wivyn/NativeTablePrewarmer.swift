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
    let appearance = tableView.effectiveAppearance
    while cursor < queue.count {
      if ScrollActivity.isScrolling || gen != generation {
        scheduled = false
        return
      }
      let idx = queue[cursor]
      cursor += 1
      guard idx >= 0 && idx < rows.count else { continue }
      let row = rows[idx]
      if let existing = cellCache[row.id], existing.matches(rowId: row.id, fingerprint: row.fingerprint, width: width) {
        continue
      }
      let h = heightForRow(idx)
      let cell = cellCache[row.id] ?? NativeTableHostingCell()
      cell.appearance = appearance
      cell.configure(rowId: row.id, fingerprint: row.fingerprint, view: makeView(row.id, idx, width), width: width)
      cell.frame = CGRect(x: 0, y: 0, width: width, height: h)
      cell.layoutSubtreeIfNeeded()
      cellCache[row.id] = cell
      touchLRU(row.id)
      evictLRUIfNeeded(tableView: tableView, rows: rows)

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
