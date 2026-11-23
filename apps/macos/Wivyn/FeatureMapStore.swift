import AppKit
import Foundation
import Observation
import SwiftUI
import WivynKit

/// State, hierarchy navigation, asset caching, and Core I/O for the native Feature Map anatomy viewer.
@MainActor @Observable
final class FeatureMapStore {
  enum OverlayMode: String, CaseIterable, Identifiable {
    case anatomy
    case spotlight
    case clean

    var id: String { rawValue }
    var title: String {
      switch self {
      case .anatomy: "解剖标注"
      case .spotlight: "聚焦"
      case .clean: "纯净"
      }
    }
  }

  enum PlateAppearance: String, CaseIterable, Identifiable {
    case auto
    case light
    case dark

    var id: String { rawValue }
    var title: String {
      switch self {
      case .auto: "自动"
      case .light: "浅色"
      case .dark: "深色"
      }
    }
  }

  struct OutlineEntry: Identifiable {
    let term: FeatureTerm
    let depth: Int
    let childCount: Int
    let isMatched: Bool

    var id: String { term.id }
  }

  @ObservationIgnored private unowned let session: Session

  var activeCwd: String?
  var result: FeatureMapResult?
  var loading = false
  var summaries: [String: FeatureMapSummary] = [:]

  var selectedScreenId: String?
  var selectedTermId: String?
  var hoveredTermId: String?
  /// Currently drilled-in parent term ID for sub-assembly macro inspection (`nil` = full screen level).
  var drilledParentId: String?
  /// Expanded parent nodes in the right-side hierarchy outline.
  var expandedParentIds: Set<String> = []
  var query = ""
  var overlayMode: OverlayMode = .anatomy
  var plateAppearance: PlateAppearance = .auto
  var zoom: CGFloat = 1.0
  var panOffset: CGSize = .zero

  @ObservationIgnored private var loadGeneration = 0
  @ObservationIgnored private var imageCache: [String: NSImage] = [:]
  @ObservationIgnored private var cropCache: [String: NSImage] = [:]

  init(session: Session) {
    self.session = session
  }

  var document: FeatureMapDocument? { result?.document }
  var screens: [FeatureScreen] { document?.screens ?? [] }

  var activeScreen: FeatureScreen? {
    if let selectedScreenId, let match = screens.first(where: { $0.id == selectedScreenId }) {
      return match
    }
    return screens.first
  }

  var selectedTerm: FeatureTerm? {
    guard let screen = activeScreen else { return nil }
    if let selectedTermId, let found = screen.terms.first(where: { $0.id == selectedTermId }) {
      return found
    }
    return visibleCanvasTerms.first ?? screen.terms.first
  }

  var drilledParentTerm: FeatureTerm? {
    guard let screen = activeScreen, let drilledParentId else { return nil }
    return screen.terms.first(where: { $0.id == drilledParentId })
  }

  /// Ancestor chain leading to the current drilled sub-assembly (excludes screen root).
  var breadcrumbTerms: [FeatureTerm] {
    guard let screen = activeScreen, let drilled = drilledParentTerm else { return [] }
    return ancestors(of: drilled, in: screen) + [drilled]
  }

  /// Child count per term ID in the active screen.
  func childCounts(in screen: FeatureScreen) -> [String: Int] {
    let validIds = Set(screen.terms.map(\.id))
    var counts: [String: Int] = [:]
    for term in screen.terms {
      if let pid = term.parentId, pid != term.id, validIds.contains(pid) {
        counts[pid, default: 0] += 1
      }
    }
    return counts
  }

  func children(of parentId: String, in screen: FeatureScreen) -> [FeatureTerm] {
    screen.terms.filter { $0.parentId == parentId && $0.id != parentId }
  }

  func rootTerms(in screen: FeatureScreen) -> [FeatureTerm] {
    let validIds = Set(screen.terms.map(\.id))
    return screen.terms.filter { term in
      guard let pid = term.parentId, pid != term.id else { return true }
      return !validIds.contains(pid)
    }
  }

  func ancestors(of term: FeatureTerm, in screen: FeatureScreen) -> [FeatureTerm] {
    let byId = Dictionary(uniqueKeysWithValues: screen.terms.map { ($0.id, $0) })
    var chain: [FeatureTerm] = []
    var seen: Set<String> = [term.id]
    var cursor = term.parentId
    while let pid = cursor, !seen.contains(pid), let parent = byId[pid] {
      seen.insert(pid)
      chain.append(parent)
      cursor = parent.parentId
    }
    return chain.reversed()
  }

  /// Terms pinned onto the specimen plate at the current hierarchy level (or matching search).
  var visibleCanvasTerms: [FeatureTerm] {
    guard let screen = activeScreen else { return [] }
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmed.isEmpty {
      return screen.terms.filter { matchesQuery($0, query: trimmed) }
    }
    if let drilledParentId {
      let kids = children(of: drilledParentId, in: screen)
      if !kids.isEmpty { return kids }
    }
    return rootTerms(in: screen)
  }

  /// Hierarchical outline rows for the right-side anatomy tree.
  func outlineEntries(in screen: FeatureScreen) -> [OutlineEntry] {
    let counts = childCounts(in: screen)
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    let isSearching = !trimmed.isEmpty

    var matchedIds = Set<String>()
    var visibleIds = Set<String>()
    if isSearching {
      for term in screen.terms where matchesQuery(term, query: trimmed) {
        matchedIds.insert(term.id)
        visibleIds.insert(term.id)
        for anc in ancestors(of: term, in: screen) {
          visibleIds.insert(anc.id)
        }
      }
    }

    var result: [OutlineEntry] = []
    var visited = Set<String>()

    func walk(_ term: FeatureTerm, depth: Int) {
      guard !visited.contains(term.id) else { return }
      if isSearching && !visibleIds.contains(term.id) { return }
      visited.insert(term.id)
      let childCount = counts[term.id] ?? 0
      result.append(OutlineEntry(term: term, depth: depth, childCount: childCount, isMatched: matchedIds.contains(term.id)))
      if childCount > 0 && (isSearching || expandedParentIds.contains(term.id) || drilledParentId == term.id) {
        for child in children(of: term.id, in: screen) {
          walk(child, depth: depth + 1)
        }
      }
    }

    for root in rootTerms(in: screen) {
      walk(root, depth: 0)
    }
    return result
  }

  func matchesQuery(_ term: FeatureTerm, query: String) -> Bool {
    term.term.localizedCaseInsensitiveContains(query)
      || (term.label?.localizedCaseInsensitiveContains(query) ?? false)
      || (term.category?.localizedCaseInsensitiveContains(query) ?? false)
      || term.summary.localizedCaseInsensitiveContains(query)
      || (term.aliases?.contains { $0.localizedCaseInsensitiveContains(query) } ?? false)
      || (term.files?.contains { $0.localizedCaseInsensitiveContains(query) } ?? false)
      || (term.symbols?.contains { $0.localizedCaseInsensitiveContains(query) } ?? false)
      || (term.accessibilityIds?.contains { $0.localizedCaseInsensitiveContains(query) } ?? false)
  }

  // MARK: - Live Asset & Optical Crop Resolution

  func image(forRawAsset rawPath: String?) -> NSImage? {
    guard let rawPath, let absPath = result?.resolvedAssets?[rawPath] else { return nil }
    if let cached = imageCache[absPath] { return cached }
    guard let img = NSImage(contentsOfFile: absPath) else { return nil }
    imageCache[absPath] = img
    return img
  }

  func resolvedPlateColorScheme(system: ColorScheme) -> ColorScheme {
    switch plateAppearance {
    case .auto: system
    case .light: .light
    case .dark: .dark
    }
  }

  func hasDarkVariant(for screen: FeatureScreen) -> Bool {
    guard let dark = screen.darkScreenshot else { return false }
    return result?.resolvedAssets?[dark] != nil
  }

  func activeScreenshot(for screen: FeatureScreen, systemColorScheme: ColorScheme) -> NSImage? {
    let preferDark: Bool = switch plateAppearance {
    case .auto: systemColorScheme == .dark
    case .light: false
    case .dark: true
    }
    if preferDark, let darkImg = image(forRawAsset: screen.darkScreenshot) {
      return darkImg
    }
    if let lightImg = image(forRawAsset: screen.screenshot) {
      return lightImg
    }
    if let fallback = result?.resolvedScreenshots?[screen.id] {
      if let cached = imageCache[fallback] { return cached }
      if let img = NSImage(contentsOfFile: fallback) {
        imageCache[fallback] = img
        return img
      }
    }
    return image(forRawAsset: screen.darkScreenshot)
  }

  /// Resolves a closeup macro preview for a term: explicit `term.closeup` if present,
  /// otherwise an automatically cropped high-DPI optical loupe from the screen's screenshot.
  func closeupImage(for term: FeatureTerm, in screen: FeatureScreen, systemColorScheme: ColorScheme) -> NSImage? {
    if let explicit = image(forRawAsset: term.closeup) {
      return explicit
    }
    guard let bounds = term.bounds,
      let base = activeScreenshot(for: screen, systemColorScheme: systemColorScheme)
    else { return nil }
    let key = "\(screen.id):\(term.id):\(plateAppearance.rawValue):\(systemColorScheme == .dark ? "d" : "l")"
    if let cached = cropCache[key] { return cached }
    guard let cropped = FeatureCalloutLayout.cropOpticalLoupe(from: base, bounds: bounds) else { return nil }
    cropCache[key] = cropped
    return cropped
  }

  // MARK: - Drift Diagnostics

  var missingFileSet: Set<String> { Set(result?.diagnostics?.missingFiles ?? []) }
  var missingAssetSet: Set<String> { Set(result?.diagnostics?.missingAssets ?? []) }
  var orphanParentSet: Set<String> { Set(result?.diagnostics?.orphanParents ?? []) }

  var totalIssueCount: Int {
    guard let diag = result?.diagnostics else { return 0 }
    return diag.missingFiles.count + diag.missingAssets.count + diag.orphanParents.count
  }

  var projectDisplayName: String {
    if let named = document?.project, !named.isEmpty { return named }
    guard let cwd = activeCwd else { return "未选择项目" }
    return URL(filePath: cwd).lastPathComponent
  }

  func hasMap(for cwd: String?) -> Bool {
    guard let cwd else { return false }
    if result?.cwd == cwd { return result?.document != nil }
    return summaries[cwd]?.exists == true && summaries[cwd]?.error == nil
  }

  // MARK: - Navigation & Hierarchy Actions

  func selectScreen(_ screenId: String) {
    guard selectedScreenId != screenId else { return }
    selectedScreenId = screenId
    drilledParentId = nil
    hoveredTermId = nil
    resetViewport()
    if let screen = screens.first(where: { $0.id == screenId }) {
      selectedTermId = rootTerms(in: screen).first?.id ?? screen.terms.first?.id
    } else {
      selectedTermId = nil
    }
  }

  func selectTerm(_ termId: String?, syncDrillLevel: Bool = false) {
    selectedTermId = termId
    guard let screen = activeScreen, let termId,
      let term = screen.terms.first(where: { $0.id == termId })
    else { return }
    for anc in ancestors(of: term, in: screen) {
      expandedParentIds.insert(anc.id)
    }
    if syncDrillLevel {
      let targetParent = term.parentId
      if targetParent != drilledParentId {
        if let pid = targetParent, screen.terms.contains(where: { $0.id == pid }) {
          drilledParentId = pid
        } else {
          drilledParentId = nil
        }
        resetViewport()
      }
    }
  }

  func toggleExpand(_ parentId: String) {
    if expandedParentIds.contains(parentId) {
      expandedParentIds.remove(parentId)
    } else {
      expandedParentIds.insert(parentId)
    }
  }

  func drillInto(_ parentId: String) {
    guard let screen = activeScreen else { return }
    let kids = children(of: parentId, in: screen)
    guard !kids.isEmpty else { return }
    drilledParentId = parentId
    expandedParentIds.insert(parentId)
    selectedTermId = kids.first?.id
    hoveredTermId = nil
    resetViewport()
  }

  func drillUp() -> Bool {
    guard let screen = activeScreen, let current = drilledParentTerm else { return false }
    let nextParent = current.parentId.flatMap { pid in screen.terms.contains(where: { $0.id == pid }) ? pid : nil }
    drilledParentId = nextParent
    selectedTermId = current.id
    hoveredTermId = nil
    resetViewport()
    return true
  }

  func drillToRoot() {
    guard drilledParentId != nil else { return }
    let previous = drilledParentId
    drilledParentId = nil
    if let previous { selectedTermId = previous }
    hoveredTermId = nil
    resetViewport()
  }

  func stepSelection(delta: Int) {
    guard let screen = activeScreen else { return }
    let items = outlineEntries(in: screen).map(\.term)
    guard !items.isEmpty else { return }
    guard let currentId = selectedTerm?.id,
      let idx = items.firstIndex(where: { $0.id == currentId })
    else {
      selectTerm(items.first?.id, syncDrillLevel: true)
      return
    }
    let nextIdx = (idx + delta + items.count) % items.count
    selectTerm(items[nextIdx].id, syncDrillLevel: true)
  }

  func resetViewport() {
    zoom = 1.0
    panOffset = .zero
  }

  func adjustZoom(by delta: CGFloat) {
    let next = min(3.0, max(0.6, (zoom + delta).rounded(toPlaces: 2)))
    zoom = next
    if next <= 1.01 { panOffset = .zero }
  }

  // MARK: - Core I/O

  func load(cwd: String? = nil, force: Bool = false) {
    let targetCwd = cwd ?? activeCwd ?? session.activeProjectCwd
    guard let targetCwd, !targetCwd.isEmpty else {
      activeCwd = nil
      result = nil
      selectedScreenId = nil
      selectedTermId = nil
      drilledParentId = nil
      return
    }
    let changedProject = activeCwd != targetCwd
    activeCwd = targetCwd
    if changedProject {
      query = ""
      hoveredTermId = nil
      drilledParentId = nil
      expandedParentIds.removeAll()
      resetViewport()
    }
    if force {
      imageCache.removeAll()
      cropCache.removeAll()
    }
    guard !session.design, let core = session.core else { return }

    loadGeneration &+= 1
    let gen = loadGeneration
    loading = true

    Task { [weak self] in
      guard let self else { return }
      do {
        let loaded = try await core.call(Modules.FeatureMap.Load.self, .init(cwd: targetCwd))
        guard self.loadGeneration == gen else { return }
        self.applyLoadedResult(loaded, resetSelection: changedProject)
      } catch {
        guard self.loadGeneration == gen else { return }
        self.loading = false
      }
    }
  }

  func refreshSummaries(cwds: [String]) {
    let unique = Array(Set(cwds.filter { !$0.isEmpty })).sorted()
    guard !unique.isEmpty, !session.design, let core = session.core else { return }
    Task { [weak self] in
      guard let self else { return }
      if let list = try? await core.call(Modules.FeatureMap.List.self, .init(cwds: unique)) {
        for item in list {
          self.summaries[item.cwd] = item
        }
      }
    }
  }

  private func applyLoadedResult(_ loaded: FeatureMapResult, resetSelection: Bool) {
    result = loaded
    loading = false
    if let doc = loaded.document {
      let termCount = doc.screens.reduce(0) { $0 + $1.terms.count }
      let issues = (loaded.diagnostics?.missingFiles.count ?? 0)
        + (loaded.diagnostics?.missingAssets.count ?? 0)
        + (loaded.diagnostics?.orphanParents.count ?? 0)
      summaries[loaded.cwd] = FeatureMapSummary(
        cwd: loaded.cwd,
        exists: true,
        screenCount: doc.screens.count,
        termCount: termCount,
        issueCount: issues > 0 ? issues : nil,
        updatedAt: doc.updatedAt
      )
      if resetSelection || selectedScreenId == nil || !doc.screens.contains(where: { $0.id == selectedScreenId }) {
        selectedScreenId = doc.screens.first?.id
        drilledParentId = nil
      }
      if let screen = activeScreen {
        if let drilled = drilledParentId, !screen.terms.contains(where: { $0.id == drilled }) {
          drilledParentId = nil
        }
        if resetSelection || selectedTermId == nil || !screen.terms.contains(where: { $0.id == selectedTermId }) {
          selectedTermId = rootTerms(in: screen).first?.id ?? screen.terms.first?.id
        }
      } else {
        selectedTermId = nil
        drilledParentId = nil
      }
    } else {
      summaries[loaded.cwd] = FeatureMapSummary(
        cwd: loaded.cwd,
        exists: loaded.exists,
        screenCount: 0,
        termCount: 0,
        error: loaded.error
      )
      selectedScreenId = nil
      selectedTermId = nil
      drilledParentId = nil
    }
  }

  // MARK: - Actions & Clipboard

  func referenceInConversation(_ term: FeatureTerm) {
    let labelSuffix = term.label.map { "（\($0)）" } ?? ""
    let snippet = "`\(term.term)`\(labelSuffix) "
    session.insertIntoComposer(snippet)
  }

  func launchFeatureMapSkill(repairError: String? = nil) {
    let command: String
    if let repairError {
      command = "/feature-map 请修复当前项目的 `.wivyn/feature-map.json`（问题：\(repairError)）并重新校验。"
    } else {
      command = "/feature-map 为当前项目生成纯矢量 CAD 蓝图与分层拆解的 Feature Map。"
    }
    session.insertIntoComposer(command, replaceIfEmpty: true)
  }

  func copyText(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
  }

  func revealFile(_ relativePath: String) {
    guard let cwd = activeCwd else { return }
    let full = URL(filePath: cwd).appending(path: relativePath)
    if FileManager.default.fileExists(atPath: full.path) {
      NSWorkspace.shared.activateFileViewerSelecting([full])
    } else {
      NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: cwd)])
    }
  }

  func revealMapFile() {
    if let path = result?.path, FileManager.default.fileExists(atPath: path) {
      NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: path)])
    } else if let cwd = activeCwd {
      NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: cwd)])
    }
  }
}

private extension CGFloat {
  func rounded(toPlaces places: Int) -> CGFloat {
    let p = pow(10.0, CGFloat(places))
    return (self * p).rounded() / p
  }
}
