import AppKit
import Foundation
import Observation
import WivynKit

/// State and Core I/O for the project-local Feature Map view (`.wivyn/feature-map.json`).
@MainActor @Observable
final class FeatureMapStore {
  enum OverlayMode: String, CaseIterable, Identifiable {
    case all
    case focused
    case hidden

    var id: String { rawValue }
    var title: String {
      switch self {
      case .all: "全部标注"
      case .focused: "仅选中"
      case .hidden: "原图"
      }
    }
  }

  @ObservationIgnored private unowned let session: Session

  /// Project folder currently opened in the Feature Map view.
  var activeCwd: String?
  /// Most recent load result for `activeCwd`.
  var result: FeatureMapResult?
  var loading = false
  /// Cached lightweight summaries keyed by project cwd (used for title-strip indicator).
  var summaries: [String: FeatureMapSummary] = [:]

  var selectedScreenId: String?
  var selectedTermId: String?
  var hoveredTermId: String?
  var query = ""
  var overlayMode: OverlayMode = .all
  var zoom: CGFloat = 1.0

  @ObservationIgnored private var loadGeneration = 0
  @ObservationIgnored private var imageCache: [String: NSImage] = [:]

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

  var filteredTerms: [FeatureTerm] {
    guard let screen = activeScreen else { return [] }
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return screen.terms }
    return screen.terms.filter { term in
      term.term.localizedCaseInsensitiveContains(trimmed)
        || (term.label?.localizedCaseInsensitiveContains(trimmed) ?? false)
        || (term.category?.localizedCaseInsensitiveContains(trimmed) ?? false)
        || term.summary.localizedCaseInsensitiveContains(trimmed)
        || (term.aliases?.contains { $0.localizedCaseInsensitiveContains(trimmed) } ?? false)
        || (term.files?.contains { $0.localizedCaseInsensitiveContains(trimmed) } ?? false)
    }
  }

  var selectedTerm: FeatureTerm? {
    guard let screen = activeScreen else { return nil }
    if let selectedTermId, let found = screen.terms.first(where: { $0.id == selectedTermId }) {
      return found
    }
    return filteredTerms.first ?? screen.terms.first
  }

  var activeScreenshot: NSImage? {
    guard let screen = activeScreen,
      let path = result?.resolvedScreenshots?[screen.id]
    else { return nil }
    if let cached = imageCache[path] { return cached }
    guard let image = NSImage(contentsOfFile: path) else { return nil }
    imageCache[path] = image
    return image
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

  func selectScreen(_ screenId: String) {
    guard selectedScreenId != screenId else { return }
    selectedScreenId = screenId
    hoveredTermId = nil
    zoom = 1.0
    if let screen = screens.first(where: { $0.id == screenId }) {
      selectedTermId = screen.terms.first?.id
    } else {
      selectedTermId = nil
    }
  }

  func selectTerm(_ termId: String?) {
    selectedTermId = termId
  }

  func load(cwd: String? = nil, force: Bool = false) {
    let targetCwd = cwd ?? activeCwd ?? session.activeProjectCwd
    guard let targetCwd, !targetCwd.isEmpty else {
      activeCwd = nil
      result = nil
      selectedScreenId = nil
      selectedTermId = nil
      return
    }
    let changedProject = activeCwd != targetCwd
    activeCwd = targetCwd
    if changedProject {
      query = ""
      hoveredTermId = nil
      zoom = 1.0
    }
    if force { imageCache.removeAll() }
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
      summaries[loaded.cwd] = FeatureMapSummary(
        cwd: loaded.cwd,
        exists: true,
        screenCount: doc.screens.count,
        termCount: termCount,
        updatedAt: doc.updatedAt
      )
      if resetSelection || selectedScreenId == nil || !doc.screens.contains(where: { $0.id == selectedScreenId }) {
        selectedScreenId = doc.screens.first?.id
      }
      if let screen = activeScreen {
        if resetSelection || selectedTermId == nil || !screen.terms.contains(where: { $0.id == selectedTermId }) {
          selectedTermId = screen.terms.first?.id
        }
      } else {
        selectedTermId = nil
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
    }
  }

  /// Inserts a crisp terminology reference into the active conversation's composer and switches back.
  func referenceInConversation(_ term: FeatureTerm) {
    let labelSuffix = term.label.map { "（\($0)）" } ?? ""
    let snippet = "`\(term.term)`\(labelSuffix) "
    session.insertIntoComposer(snippet)
  }

  /// Opens the conversation composer prefilled with `/feature-map` so the owner can generate or repair the map.
  func launchFeatureMapSkill(repairError: String? = nil) {
    let command: String
    if let repairError {
      command = "/feature-map 请修复当前项目的 `.wivyn/feature-map.json`（报错：\(repairError)）并重新校验。"
    } else {
      command = "/feature-map 为当前项目生成 Feature Map。"
    }
    session.insertIntoComposer(command, replaceIfEmpty: true)
  }

  func copyTermName(_ term: FeatureTerm) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(term.term, forType: .string)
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
