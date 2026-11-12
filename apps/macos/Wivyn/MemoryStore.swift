import Foundation
import Observation
import WivynKit

extension MemoryFile {
  /// How much of the file goes into a prompt before it is cut (docs/CONFIGURATION.md#memory); nil for files that never do.
  var limit: Int? {
    switch kind {
    case .user: 8_000
    case .memory, .project: 12_000
    case .note, .vesper: nil
    }
  }

  var written: Bool { modified != nil }

  /// The file by what it is for, not by what it is called on disk.
  var title: String {
    switch kind {
    case .user: "关于你"
    case .memory: "长期记忆"
    // A project's key is its folder's name, a dash and eight hex digits.
    case .project: project.map { URL(filePath: $0).lastPathComponent } ?? String(name.dropLast(name.count > 9 ? 9 : 0))
    case .note: MemoryFile.day(name)?.formatted(.dateTime.month().day().weekday(.wide)) ?? name
    case .vesper: "整理日志"
    }
  }

  /// When Wivyn sees the file: the one thing this page has to make plain.
  var reach: String {
    switch kind {
    case .user, .memory: "每次对话都带上"
    case .project: "只在这个项目的对话里带上"
    case .note: "平时不带，Wivyn 需要时会搜到"
    case .vesper: "不进对话，只是一份记录"
    }
  }

  /// A note is named for the owner's local day, so it is read as one.
  static func day(_ name: String) -> Date? {
    let parts = name.split(separator: "-").compactMap { Int($0) }
    return parts.count == 3 ? Calendar.current.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) : nil
  }
}

/// The memory page: Wivyn's memory files, the one being read or edited, and a search through memory and past conversations.
@MainActor @Observable
final class MemoryStore {
  @ObservationIgnored private unowned let session: Session
  init(session: Session) { self.session = session }

  private(set) var files: [MemoryFile] = []
  private(set) var selection: String?
  /// The open file as it is on disk.
  private(set) var text = ""
  /// The owner's unsaved edit of it, while they edit.
  var draft: String?
  /// The file changed on disk while a draft of it was open.
  private(set) var conflicted = false
  /// A deleted file, kept so the deletion can be taken back.
  private(set) var removed: (file: MemoryFile, text: String)?
  var query = "" { didSet { if query != oldValue { search() } } }
  private(set) var hits: (memory: [MemoryHit], sessions: [SessionHit])?
  var notice: String?
  @ObservationIgnored private var watching: Task<Void, Never>?
  @ObservationIgnored private var searching: Task<Void, Never>?
  @ObservationIgnored private var forgetting: Task<Void, Never>?
  @ObservationIgnored private var sample: [String: String] = [:]

  var selected: MemoryFile? { files.first { $0.path == selection } }
  var dirty: Bool { draft != nil && draft != text }

  /// Opens the page: on the project's memory when asked for one, else where the owner was, else on what Wivyn knows of them.
  func load(project: String? = nil) {
    Task {
      await refresh()
      if let project, let file = files.first(where: { $0.kind == .project && $0.project == project }) { select(file.path) }
      else if selected == nil, let first = files.first { select(first.path) }
    }
    guard !session.design, let core = session.core else { return }
    watching?.cancel()
    watching = Task { [weak self] in
      for await _ in core.events(Modules.Memory.ChangedEvent.self) { await self?.changed() }
      self?.watching = nil
    }
  }

  private func refresh() async {
    if session.design {
      if files.isEmpty {
        files = DesignFixtures.memoryFiles
        sample = DesignFixtures.memoryTexts
      }
      return
    }
    if let list = try? await session.core?.call(Modules.Memory.Files.self) { files = list.files }
  }

  /// A file changed, whoever changed it: what is being read follows; what is being edited is left alone and told.
  private func changed() async {
    await refresh()
    guard let selection else { return }
    let fresh = await read(selection)
    guard fresh != text else { return }
    if dirty { conflicted = true } else { text = fresh; if draft != nil { draft = fresh } }
  }

  private func read(_ path: String) async -> String {
    if session.design { return sample[path] ?? "" }
    return (try? await session.core?.call(Modules.Memory.Read.self, .init(path: path)))?.text ?? ""
  }

  func select(_ path: String) {
    guard path != selection || draft != nil else { return }
    selection = path
    draft = nil
    conflicted = false
    query = ""
    Task {
      let fresh = await read(path)
      if selection == path { text = fresh }
    }
  }

  func edit() {
    draft = text
    conflicted = false
  }

  func cancel() {
    draft = nil
    conflicted = false
  }

  /// Takes what is on disk now and drops the draft, the other way out of a conflict.
  func reloadFromDisk() {
    guard let selection else { return }
    Task {
      text = await read(selection)
      draft = nil
      conflicted = false
    }
  }

  func save() {
    guard let selection, let draft else { return }
    Task {
      if session.design {
        sample[selection] = draft
        touch(selection, size: draft.utf8.count)
      } else {
        do { _ = try await session.core?.call(Modules.Memory.Write.self, .init(path: selection, text: draft)) } catch {
          notice = "没能保存：\((error as? CoreError)?.code ?? error.localizedDescription)"
          return
        }
        await refresh()
      }
      text = draft
      self.draft = nil
      conflicted = false
    }
  }

  private func touch(_ path: String, size: Int?) {
    guard let index = files.firstIndex(where: { $0.path == path }) else { return }
    files[index].size = size ?? 0
    files[index].modified = size == nil ? nil : Date().formatted(.iso8601)
    // The curated files stay listed when empty; a note or a project's memory that is gone leaves the list.
    if size == nil, [.note, .project].contains(files[index].kind) { files.remove(at: index) }
  }

  /// Deletes at once and keeps the text for a few seconds, so taking it back is one click instead of a question first.
  func remove() {
    guard let file = selected, file.written else { return }
    let kept = text
    Task {
      if session.design {
        sample[file.path] = nil
        touch(file.path, size: nil)
      } else {
        do { _ = try await session.core?.call(Modules.Memory.Remove.self, .init(path: file.path)) } catch {
          notice = "没能删除：\((error as? CoreError)?.code ?? error.localizedDescription)"
          return
        }
        await refresh()
      }
      removed = (file, kept)
      draft = nil
      text = ""
      if selected == nil { selection = files.first?.path; if let selection { text = await read(selection) } }
      forgetting?.cancel()
      forgetting = Task {
        try? await Task.sleep(for: .seconds(8))
        if !Task.isCancelled { removed = nil }
      }
    }
  }

  func restore() {
    guard let removed else { return }
    forgetting?.cancel()
    self.removed = nil
    Task {
      if session.design {
        sample[removed.file.path] = removed.text
        if !files.contains(where: { $0.path == removed.file.path }) { files = DesignFixtures.memoryFiles.filter { file in files.contains { $0.path == file.path } || file.path == removed.file.path } }
        touch(removed.file.path, size: removed.text.utf8.count)
      } else {
        _ = try? await session.core?.call(Modules.Memory.Write.self, .init(path: removed.file.path, text: removed.text))
        await refresh()
      }
      select(removed.file.path)
    }
  }

  private func search() {
    searching?.cancel()
    let query = query.trimmingCharacters(in: .whitespaces)
    guard !query.isEmpty else { hits = nil; return }
    searching = Task {
      // Typing settles before the search goes out.
      try? await Task.sleep(for: .milliseconds(220))
      guard !Task.isCancelled else { return }
      if session.design {
        hits = DesignFixtures.memoryHits(query, in: sample)
      } else if let found = try? await session.core?.call(Modules.Memory.Search.self, .init(query: query)), !Task.isCancelled {
        hits = (found.memory, found.sessions)
      }
    }
  }

  /// Goes to where a hit is: a memory file, or the conversation it was said in.
  func open(_ hit: MemoryHit) { select(hit.path) }

  func open(_ hit: SessionHit) { session.selection = hit.conversationId }
}
