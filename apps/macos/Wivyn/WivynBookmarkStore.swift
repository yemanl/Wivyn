import Foundation
import Observation
import WivynKit

/// One tucked wisteria silk bookmark on a specific Wivyn passage inside a conversation.
struct PassageBookmark: Codable, Equatable, Identifiable {
  let id: String
  let conversationId: ConversationId
  let blockId: String
  var excerpt: String
  var note: String
  let createdAt: Date

  static func makeId(conversationId: ConversationId, blockId: String) -> String {
    "\(conversationId)::\(blockId)"
  }
}

/// Lightweight local store for silk ribbon bookmarks, isolated per app channel in UserDefaults.
@MainActor @Observable
final class WivynBookmarkStore {
  private let storageKey: String
  private let persistEnabled: Bool
  private(set) var items: [String: PassageBookmark] = [:]

  init(channel: AppChannel, persist: Bool = true) {
    self.storageKey = "wivyn.bookmarks.\(channel.rawValue)"
    self.persistEnabled = persist && !Session.isolatedTest
    if self.persistEnabled,
       let data = UserDefaults.standard.data(forKey: storageKey),
       let decoded = try? JSONDecoder().decode([PassageBookmark].self, from: data) {
      self.items = Dictionary(uniqueKeysWithValues: decoded.map { ($0.id, $0) })
    }
  }

  func bookmark(conversationId: ConversationId?, blockId: String) -> PassageBookmark? {
    guard let conversationId else { return nil }
    return items[PassageBookmark.makeId(conversationId: conversationId, blockId: blockId)]
  }

  func bookmarks(for conversationId: ConversationId?) -> [PassageBookmark] {
    guard let conversationId else { return [] }
    return items.values
      .filter { $0.conversationId == conversationId }
      .sorted { $0.createdAt < $1.createdAt }
  }

  @discardableResult
  func toggle(conversationId: ConversationId, blockId: String, text: String) -> Bool {
    let key = PassageBookmark.makeId(conversationId: conversationId, blockId: blockId)
    if items[key] != nil {
      items.removeValue(forKey: key)
      save()
      return false
    }
    let clean = text
      .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let excerpt = String(clean.prefix(72))
    let defaultNote = Self.suggestedNote(from: text)
    items[key] = PassageBookmark(
      id: key,
      conversationId: conversationId,
      blockId: blockId,
      excerpt: excerpt,
      note: defaultNote,
      createdAt: Date()
    )
    save()
    return true
  }

  func updateNote(conversationId: ConversationId, blockId: String, note: String) {
    let key = PassageBookmark.makeId(conversationId: conversationId, blockId: blockId)
    guard var existing = items[key] else { return }
    existing.note = note.trimmingCharacters(in: .whitespacesAndNewlines)
    items[key] = existing
    save()
  }

  func remove(conversationId: ConversationId, blockId: String) {
    let key = PassageBookmark.makeId(conversationId: conversationId, blockId: blockId)
    guard items.removeValue(forKey: key) != nil else { return }
    save()
  }

  func removeAll(for conversationId: ConversationId) {
    let before = items.count
    items = items.filter { $0.value.conversationId != conversationId }
    if items.count != before { save() }
  }

  private func save() {
    guard persistEnabled else { return }
    let list = Array(items.values)
    if let data = try? JSONEncoder().encode(list) {
      UserDefaults.standard.set(data, forKey: storageKey)
    }
  }

  private static func suggestedNote(from text: String) -> String {
    let firstLine = text
      .split(whereSeparator: \.isNewline)
      .first
      .map(String.init)?
      .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? text
    let firstClause = firstLine
      .split(whereSeparator: { "。！？：:；;.!?".contains($0) })
      .first
      .map(String.init)?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? firstLine
    if firstClause.count <= 16 { return firstClause.isEmpty ? "留一页记号" : firstClause }
    return String(firstClause.prefix(15)) + "…"
  }
}
