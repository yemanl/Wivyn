import Foundation
import Testing
import WivynKit

private let rewindRepoRoot = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../..").standardized

@Test func liveChangesAndRewindRoundTripThroughSwiftProtocol() async throws {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-kit-rewind-\(UUID().uuidString)")
  let project = root.appending(path: "project")
  try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }

  let targetFile = project.appending(path: "note.txt")
  try "initial-v0\n".write(to: targetFile, atomically: true, encoding: .utf8)

  let gateway = try LoopbackGateway(
    replies: [
      .chunks(LoopbackGateway.sseToolCall(
        id: "call_w1",
        name: "write",
        argumentsJSON: #"{"path":"note.txt","content":"agent-v1\n"}"#
      )),
      LoopbackGateway.streamedAnswer("已修改 note.txt。"),
    ]
  )
  defer { gateway.close() }

  var env = ProcessInfo.processInfo.environment
  for key in Array(env.keys) where key.hasPrefix("WIVYN_") { env.removeValue(forKey: key) }
  env["WIVYN_HOME"] = root.appending(path: "home").path
  env["WIVYN_DATA_DIRECTORY"] = root.appending(path: "data").path
  env["WIVYN_CHANNEL"] = "uitest"
  env["WIVYN_OFF"] = "title"
  env["WIVYN_MODEL_ENABLED"] = "1"
  env["WIVYN_MODEL_BASE_URL"] = "http://127.0.0.1:\(gateway.port)/v1"
  env["WIVYN_MODEL_ID"] = "offline"
  env["WIVYN_MODEL_API_KEY"] = "test-key"

  let entry = rewindRepoRoot.appending(path: "apps/core/dist/main.js").path
  let core = try Core(.init(
    executable: URL(filePath: "/usr/bin/env"),
    arguments: ["node", entry],
    environment: env,
    directory: root
  ))
  defer { Task { _ = await core.close() } }

  let convId = try #require(try await core.call(Modules.Conversations.List.self).conversations.first?.conversationId)
  _ = try await core.call(Modules.Conversations.Update.self, .project(.init(conversationId: convId, cwd: project.path)))

  let reqId = UUID().uuidString.lowercased()
  _ = try await core.call(
    Modules.Conversations.Submit.self,
    Submission(requestId: reqId, conversationId: convId, message: "更新 note.txt")
  )

  for _ in 0..<200 {
    let snap = try await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    if snap.turns.allSatisfy({ $0.status != .pending }) { break }
    try await Task.sleep(for: .milliseconds(25))
  }

  let changesList = try await core.call(Modules.Changes.List.self, .init(conversationId: convId))
  #expect(changesList.turns.count == 1)
  #expect(changesList.turns.first?.files.first?.displayPath == "note.txt")
  #expect(changesList.turns.first?.files.first?.action == .modified)

  // Modify externally so `Rewind.Preview` surfaces `conflict` and `Rewind.Apply` honors `overwrite`.
  try "external-edit\n".write(to: targetFile, atomically: true, encoding: .utf8)
  let preview = try await core.call(Modules.Rewind.Preview.self, .init(conversationId: convId, requestId: reqId))
  #expect(preview.undoneTurns == 1)
  let fileItem = try #require(preview.files.first)
  #expect(fileItem.status == .conflict)

  let applied = try await core.call(
    Modules.Rewind.Apply.self,
    .init(
      operationId: UUID().uuidString.lowercased(),
      conversationId: convId,
      requestId: reqId,
      previewToken: preview.previewToken,
      mode: .conversationAndFiles,
      conflictDecisions: [fileItem.path: .overwrite]
    )
  )
  #expect(applied.restored == [fileItem.path])
  #expect(try String(contentsOf: targetFile, encoding: .utf8) == "initial-v0\n")
  let listAfter = try await core.call(Modules.Conversations.List.self)
  #expect(listAfter.conversations.count == 2)
  #expect(listAfter.selectedConversationId == applied.forkedConversationId)
  _ = await core.close()
}
