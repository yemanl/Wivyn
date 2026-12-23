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

  /// Unarchived conversations whose project folder was removed from the sidebar (`project != nil` and not in `projects`).
  public static func detachedProjectConversations(
    from conversations: [ConversationMetadata],
    projects: [SidebarProject],
    pins: [ConversationId]
  ) -> [ConversationMetadata] {
    let listed = Set(projects.map(\.cwd))
    return pinnedFirst(
      conversations.filter { conv in
        guard !conv.archived, let cwd = conv.project?.cwd else { return false }
        return !listed.contains(cwd)
      },
      pins: pins
    )
  }

  /// Filters and sorts sidebar search results; whitespace-only queries return empty so blank input never dumps all threads.
  public static func searchResults(
    from conversations: [ConversationMetadata],
    query: String
  ) -> [ConversationMetadata] {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return [] }
    return conversations
      .filter { conversation in
        conversation.title.localizedCaseInsensitiveContains(trimmed)
          || (conversation.project?.cwd.split(separator: "/").last.map { $0.localizedCaseInsensitiveContains(trimmed) } ?? false)
      }
      .sorted {
        if $0.updatedAt != $1.updatedAt { return $0.updatedAt > $1.updatedAt }
        return $0.conversationId < $1.conversationId
      }
  }

  /// Produces unique display names for project paths: uses the folder name when unique, and climbs parent
  /// components (e.g. `work/app` vs `personal/app`) only for colliding folder names.
  public static func projectDisplayNames(for cwds: [String]) -> [String: String] {
    let uniqueCwds = Array(Set(cwds))
    let componentsByCwd: [String: [String]] = Dictionary(uniqueKeysWithValues: uniqueCwds.map { cwd in
      let parts = URL(filePath: cwd).pathComponents.filter { $0 != "/" }
      return (cwd, parts.isEmpty ? [cwd] : parts)
    })
    var depths = Dictionary(uniqueKeysWithValues: uniqueCwds.map { ($0, 1) })
    while true {
      var groups: [String: [String]] = [:]
      for cwd in uniqueCwds {
        let parts = componentsByCwd[cwd] ?? [cwd]
        let depth = min(depths[cwd] ?? 1, parts.count)
        let label = parts.suffix(depth).joined(separator: "/")
        groups[label, default: []].append(cwd)
      }
      var advanced = false
      for (_, members) in groups where members.count > 1 {
        for cwd in members {
          let maxDepth = (componentsByCwd[cwd] ?? [cwd]).count
          if (depths[cwd] ?? 1) < maxDepth {
            depths[cwd] = (depths[cwd] ?? 1) + 1
            advanced = true
          }
        }
      }
      if !advanced {
        return Dictionary(uniqueKeysWithValues: uniqueCwds.map { cwd in
          let parts = componentsByCwd[cwd] ?? [cwd]
          let depth = min(depths[cwd] ?? 1, parts.count)
          return (cwd, parts.suffix(depth).joined(separator: "/"))
        })
      }
    }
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
