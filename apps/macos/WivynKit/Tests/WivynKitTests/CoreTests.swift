import Foundation
import Testing
import WivynKit

// These drive the real core (`apps/core/dist/main.js`, so run `pnpm build` first) with Node from PATH.
private let repository = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../..").standardized

private func startCore() throws -> (Core, URL) {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-kit-\(UUID().uuidString)")
  var environment = ProcessInfo.processInfo.environment
  environment["WIVYN_HOME"] = root.appending(path: "home").path
  environment["WIVYN_DATA_DIRECTORY"] = root.appending(path: "data").path
  environment["WIVYN_MODEL_ENABLED"] = "0"
  let entry = repository.appending(path: "apps/core/dist/main.js").path
  let core = try Core(.init(executable: URL(filePath: "/usr/bin/env"), arguments: ["node", entry], environment: environment, directory: root.deletingLastPathComponent()))
  return (core, root)
}

@Test func typedCallsEventsAndCleanExit() async throws {
  let (core, root) = try startCore()
  defer { try? FileManager.default.removeItem(at: root) }

  #expect(try await core.call(Modules.Models.Readiness.self) == .notConfigured)
  let first = try await core.call(Modules.Conversations.List.self).conversations

  let changes = core.events()
  let id = UUID().uuidString.lowercased()
  let created = try await core.call(Modules.Conversations.Create.self, .init(conversationId: id))
  #expect(created.conversationId == id)
  var announced = false
  for await event in changes where event.module == "conversations" && event.event == "changed" { announced = true; break }
  #expect(announced)
  #expect(try await core.call(Modules.Conversations.List.self).conversations.map(\.conversationId).sorted() == (first.map(\.conversationId) + [id]).sorted())

  let snapshot = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: id))
  #expect(snapshot.items.isEmpty)

  await #expect(throws: CoreError("unknown_conversation")) {
    try await core.call(Modules.Conversations.Select.self, .init(conversationId: UUID().uuidString.lowercased()))
  }

  #expect(await core.close() == 0)
  #expect(!FileManager.default.fileExists(atPath: root.appending(path: "data/engine.lock").path))
  await #expect(throws: CoreError("core_exited")) { try await core.call(Modules.Conversations.List.self) }
}

@Test func projectSidebarCallsKeepHistoryAndCreateBoundConversations() async throws {
  let (core, root) = try startCore()
  defer { try? FileManager.default.removeItem(at: root) }
  let folder = root.appending(path: "project")
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  let projects = try await core.call(Modules.Conversations.Project.self, .add(.init(cwd: folder.path)))
  let cwd = try #require(projects.first?.cwd)
  #expect(projects.count == 1)
  let created = try await core.call(Modules.Conversations.Create.self, .init(conversationId: UUID().uuidString.lowercased(), cwd: cwd))
  #expect(created.project?.cwd == cwd)
  let pinned = try await core.call(Modules.Conversations.Project.self, .pin(.init(cwd: cwd, pinned: true)))
  #expect(pinned.first?.pinned == true)
  #expect(try await core.call(Modules.Conversations.List.self).projects == pinned)
  #expect(try await core.call(Modules.Conversations.Project.self, .remove(.init(cwd: cwd))).isEmpty)
  let list = try await core.call(Modules.Conversations.List.self)
  #expect(list.projects.isEmpty)
  #expect(list.conversations.contains { $0.conversationId == created.conversationId && $0.project?.cwd == cwd })
  #expect(FileManager.default.fileExists(atPath: folder.path))
  #expect(await core.close() == 0)
}

@Test func coreErrorLocalizedDescriptionSurfacesHumanReadableMessage() {
  let badUrl: Error = CoreError("invalid_api_base_url")
  #expect(badUrl.localizedDescription.contains("http://"))
  #expect(!badUrl.localizedDescription.contains("CoreError"))

  let badCron: Error = CoreError("invalid_cron_expr")
  #expect(badCron.localizedDescription.contains("Cron"))

  let badHooks: Error = CoreError("invalid_hooks_json")
  #expect(badHooks.localizedDescription.contains("hooks.json"))

  let unknown: Error = CoreError("custom_unknown_code")
  #expect(unknown.localizedDescription == "custom_unknown_code")
}
