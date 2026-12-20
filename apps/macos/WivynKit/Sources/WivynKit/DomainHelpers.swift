import Foundation

/// Unified key for composer state belonging either to a persisted conversation or an unsent new draft.
public enum DraftKey: Hashable, Sendable {
  case new
  case conversation(ConversationId)

  public init(_ conversationId: ConversationId?) {
    if let conversationId {
      self = .conversation(conversationId)
    } else {
      self = .new
    }
  }
}

/// Pure sidebar grouping and ordering rules shared across the app and unit tests.
public enum SidebarGrouping {
  public static func pinnedFirst(
    _ group: [ConversationMetadata],
    pins: [ConversationId]
  ) -> [ConversationMetadata] {
    let pinnedSet = Set(pins)
    let byId = Dictionary(uniqueKeysWithValues: group.map { ($0.conversationId, $0) })
    let pinned = pins.compactMap { byId[$0] }
    let rest = group
      .filter { !pinnedSet.contains($0.conversationId) }
      .sorted { $0.updatedAt > $1.updatedAt }
    return pinned + rest
  }

  public static func isPersonalConversation(_ conversation: ConversationMetadata) -> Bool {
    !conversation.archived && conversation.project == nil
  }

  /// Non-project conversations aggregated under Wivyn's singular personal crown, newest first.
  public static func personalConversations(
    from conversations: [ConversationMetadata]
  ) -> [ConversationMetadata] {
    conversations
      .filter(isPersonalConversation)
      .sorted {
        if $0.updatedAt != $1.updatedAt { return $0.updatedAt > $1.updatedAt }
        if $0.createdAt != $1.createdAt { return $0.createdAt > $1.createdAt }
        return $0.conversationId < $1.conversationId
      }
  }

  /// Resolves the canonical personal conversation for Wivyn's top entry, preserving backward compatibility
  /// with historical non-project threads by keeping the last active personal conversation when valid.
  public static func primaryPersonalConversation(
    from conversations: [ConversationMetadata],
    preferredId: ConversationId?
  ) -> ConversationMetadata? {
    let personal = personalConversations(from: conversations)
    if let preferredId, let matched = personal.first(where: { $0.conversationId == preferredId }) {
      return matched
    }
    return personal.first
  }

  public static func looseConversations(
    from conversations: [ConversationMetadata],
    projects: [SidebarProject],
    pins: [ConversationId]
  ) -> [ConversationMetadata] {
    let listed = Set(projects.map(\.cwd))
    return pinnedFirst(
      conversations.filter { !$0.archived && !listed.contains($0.project?.cwd ?? "") },
      pins: pins
    )
  }

  public static func conversations(
    in project: SidebarProject,
    from conversations: [ConversationMetadata],
    pins: [ConversationId]
  ) -> [ConversationMetadata] {
    pinnedFirst(
      conversations.filter { !$0.archived && $0.project?.cwd == project.cwd },
      pins: pins
    )
  }

  public static func finishedConversations(
    from conversations: [ConversationMetadata],
    finished: Set<ConversationId>
  ) -> [ConversationMetadata] {
    conversations
      .filter { finished.contains($0.conversationId) && !$0.archived }
      .sorted { $0.updatedAt > $1.updatedAt }
  }
}

/// Matches running LSP server instances against a conversation's bound project directory.
public enum LspWorkspaceMatcher {
  public static func activeServers(
    in overview: LspOverview?,
    for projectCwd: String?
  ) -> [LspServerStatus] {
    guard let servers = overview?.servers else { return [] }
    let running = servers.filter { $0.status == .active && !$0.instances.isEmpty }
    guard let projectCwd, !projectCwd.isEmpty else { return running }
    return running.compactMap { server in
      let matched = server.instances.filter { inst in
        inst.root == projectCwd
          || inst.root.hasPrefix(projectCwd + "/")
          || projectCwd.hasPrefix(inst.root + "/")
      }
      guard !matched.isEmpty else { return nil }
      var copy = server
      copy.instances = matched
      return copy
    }
  }
}

/// Pure Rewind conflict-resolution defaults.
public enum RewindLogic {
  public static func defaultDecisions(for preview: RewindPreview) -> [String: RewindConflictDecision] {
    var decisions: [String: RewindConflictDecision] = [:]
    for file in preview.files where file.status == .conflict {
      decisions[file.path] = .skip
    }
    return decisions
  }
}
