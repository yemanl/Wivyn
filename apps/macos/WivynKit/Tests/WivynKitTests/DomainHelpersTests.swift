import Foundation
import Testing
@testable import WivynKit

@Test func draftKeyUnifiesNilAndConversationIds() {
  #expect(DraftKey(nil) == .new)
  #expect(DraftKey("c-1") == .conversation("c-1"))
  #expect(DraftKey("c-1") != DraftKey(nil))
}

@Test func sidebarGroupingOrdersPinsFirstThenNewestUpdated() {
  let c1 = ConversationMetadata(conversationId: "c1", title: "Oldest", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", archived: false, project: nil)
  let c2 = ConversationMetadata(conversationId: "c2", title: "Middle", createdAt: "2026-11-02T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z", archived: false, project: .init(cwd: "/repo/a", branch: nil))
  let c3 = ConversationMetadata(conversationId: "c3", title: "Newest", createdAt: "2026-11-03T00:00:00Z", updatedAt: "2026-11-03T00:00:00Z", archived: false, project: nil)
  let archived = ConversationMetadata(conversationId: "c4", title: "Archived", createdAt: "2026-11-04T00:00:00Z", updatedAt: "2026-11-04T00:00:00Z", archived: true, project: nil)
  let proj = SidebarProject(cwd: "/repo/a", pinned: false, lastUsedAt: "2026-11-02T00:00:00Z")

  let loose = SidebarGrouping.looseConversations(from: [c1, c2, c3, archived], projects: [proj], pins: ["c1"])
  #expect(loose.map(\.conversationId) == ["c1", "c3"])

  let inProject = SidebarGrouping.conversations(in: proj, from: [c1, c2, c3, archived], pins: [])
  #expect(inProject.map(\.conversationId) == ["c2"])
}

@Test func sidebarGroupingAggregatesPersonalConversationsAndRespectsPreferredId() {
  let oldest = ConversationMetadata(conversationId: "p1", title: "Root", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", archived: false, project: nil)
  let projectThread = ConversationMetadata(conversationId: "w1", title: "Project", createdAt: "2026-11-05T00:00:00Z", updatedAt: "2026-11-05T00:00:00Z", archived: false, project: .init(cwd: "/repo/a", branch: "main"))
  let newest = ConversationMetadata(conversationId: "p2", title: "Latest Personal", createdAt: "2026-11-03T00:00:00Z", updatedAt: "2026-11-04T00:00:00Z", archived: false, project: nil)
  let archivedPersonal = ConversationMetadata(conversationId: "p3", title: "Archived", createdAt: "2026-11-06T00:00:00Z", updatedAt: "2026-11-06T00:00:00Z", archived: true, project: nil)
  let all = [oldest, projectThread, newest, archivedPersonal]

  let personal = SidebarGrouping.personalConversations(from: all)
  #expect(personal.map(\.conversationId) == ["p2", "p1"])

  #expect(SidebarGrouping.primaryPersonalConversation(from: all, preferredId: nil)?.conversationId == "p2")
  #expect(SidebarGrouping.primaryPersonalConversation(from: all, preferredId: "p1")?.conversationId == "p1")
  // Archived or project-bound preferred IDs fall back to the newest active personal thread.
  #expect(SidebarGrouping.primaryPersonalConversation(from: all, preferredId: "p3")?.conversationId == "p2")
  #expect(SidebarGrouping.primaryPersonalConversation(from: all, preferredId: "w1")?.conversationId == "p2")
  #expect(SidebarGrouping.primaryPersonalConversation(from: [projectThread, archivedPersonal], preferredId: nil) == nil)
}

@Test func sidebarGroupingSeparatesDetachedProjectConversationsFromPersonalAndListed() {
  let personal = ConversationMetadata(conversationId: "p1", title: "Personal", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-05T00:00:00Z", archived: false, project: nil)
  let listed = ConversationMetadata(conversationId: "l1", title: "Listed", createdAt: "2026-11-02T00:00:00Z", updatedAt: "2026-11-04T00:00:00Z", archived: false, project: .init(cwd: "/repo/a", branch: nil))
  let detachedOld = ConversationMetadata(conversationId: "d1", title: "Detached Pinned", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", archived: false, project: .init(cwd: "/repo/removed", branch: nil))
  let detachedNew = ConversationMetadata(conversationId: "d2", title: "Detached New", createdAt: "2026-11-03T00:00:00Z", updatedAt: "2026-11-03T00:00:00Z", archived: false, project: .init(cwd: "/repo/removed", branch: nil))
  let detachedArchived = ConversationMetadata(conversationId: "d3", title: "Detached Archived", createdAt: "2026-11-06T00:00:00Z", updatedAt: "2026-11-06T00:00:00Z", archived: true, project: .init(cwd: "/repo/removed", branch: nil))
  let activeProject = SidebarProject(cwd: "/repo/a", pinned: false, lastUsedAt: "2026-11-04T00:00:00Z")

  let detached = SidebarGrouping.detachedProjectConversations(
    from: [personal, listed, detachedOld, detachedNew, detachedArchived],
    projects: [activeProject],
    pins: ["d1"]
  )
  #expect(detached.map(\.conversationId) == ["d1", "d2"])
}

@Test func sidebarSearchIgnoresWhitespaceOnlyQueriesAndSortsNewestFirst() {
  let older = ConversationMetadata(conversationId: "c1", title: "Swift layout notes", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", archived: false, project: nil)
  let newer = ConversationMetadata(conversationId: "c2", title: "Sidebar polish", createdAt: "2026-11-02T00:00:00Z", updatedAt: "2026-11-03T00:00:00Z", archived: false, project: .init(cwd: "/dev/swift-tools", branch: nil))
  let archived = ConversationMetadata(conversationId: "c3", title: "Old Swift draft", createdAt: "2026-11-02T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z", archived: true, project: nil)

  #expect(SidebarGrouping.searchResults(from: [older, newer, archived], query: "").isEmpty)
  #expect(SidebarGrouping.searchResults(from: [older, newer, archived], query: "   \n\t  ").isEmpty)
  #expect(SidebarGrouping.searchResults(from: [older, newer, archived], query: "  swift ").map(\.conversationId) == ["c2", "c3", "c1"])
}

@Test func projectDisplayNamesDisambiguatesOnlyCollidingFolders() {
  let names = SidebarGrouping.projectDisplayNames(for: [
    "/Users/yem/work/app",
    "/Users/yem/personal/app",
    "/Users/yem/Developer/Wivyn",
  ])
  #expect(names["/Users/yem/Developer/Wivyn"] == "Wivyn")
  #expect(names["/Users/yem/work/app"] == "work/app")
  #expect(names["/Users/yem/personal/app"] == "personal/app")
}

@Test func lspWorkspaceMatcherFiltersByAncestorOrDescendantRoot() {
  let instA = LspActiveInstance(root: "/work/app", openedDocs: 1, lastUsedAt: 10)
  let instB = LspActiveInstance(root: "/work/other", openedDocs: 2, lastUsedAt: 10)
  let active = LspServerStatus(id: "ts", displayName: "TypeScript", extensions: [".ts"], status: .active, custom: false, instances: [instA, instB])
  let idle = LspServerStatus(id: "py", displayName: "Python", extensions: [".py"], status: .ready, custom: false, instances: [])
  let overview = LspOverview(configPath: "/tmp/lsp.json", servers: [active, idle])

  let matched = LspWorkspaceMatcher.activeServers(in: overview, for: "/work/app/packages/core")
  #expect(matched.count == 1)
  #expect(matched[0].instances.map { $0.root } == ["/work/app"])

  let unbound = LspWorkspaceMatcher.activeServers(in: overview, for: nil)
  #expect(unbound.count == 1)
  #expect(unbound[0].instances.count == 2)
}

@Test func coreEventDecodesMindAndConversationEvents() throws {
  let emptyLine = Data("{\"kind\":\"event\",\"module\":\"pulse\",\"event\":\"changed\",\"payload\":{}}".utf8)
  let mind = Core.RawEvent(module: "pulse", event: "changed", line: emptyLine)
  if case .mindChanged(let area) = CoreEvent.decode(from: mind) {
    #expect(area == .pulse)
  } else {
    Issue.record("Expected .mindChanged(.pulse)")
  }

  let projLine = Data("{\"kind\":\"event\",\"module\":\"conversations\",\"event\":\"projectsChanged\",\"payload\":{}}".utf8)
  let proj = Core.RawEvent(module: "conversations", event: "projectsChanged", line: projLine)
  if case .projectsChanged = CoreEvent.decode(from: proj) {
    // ok
  } else {
    Issue.record("Expected .projectsChanged")
  }

  let mcpLine = Data("{\"kind\":\"event\",\"module\":\"mcp\",\"event\":\"changed\",\"payload\":{}}".utf8)
  if case .mcpChanged = CoreEvent.decode(from: Core.RawEvent(module: "mcp", event: "changed", line: mcpLine)) {
    // ok
  } else {
    Issue.record("Expected .mcpChanged")
  }
}
