import Foundation
import Testing
import WivynKit

private let settingsRepoRoot = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../..").standardized

private func makeUnconfiguredCoreCommand(root: URL) -> Core.Command {
  var environment = ProcessInfo.processInfo.environment
  for key in environment.keys where key.hasPrefix("WIVYN_") {
    environment.removeValue(forKey: key)
  }
  environment["WIVYN_HOME"] = root.appending(path: "home").path
  environment["WIVYN_DATA_DIRECTORY"] = root.appending(path: "data").path
  let entry = settingsRepoRoot.appending(path: "apps/core/dist/main.js").path
  return Core.Command(
    executable: URL(filePath: "/usr/bin/env"),
    arguments: ["node", entry],
    environment: environment,
    directory: root.deletingLastPathComponent()
  )
}

nonisolated(nonsending)
private func waitForSettingsCondition(
  timeoutMs: Int = 10_000,
  _ predicate: () async throws -> Bool
) async throws {
  let attempts = max(1, timeoutMs / 25)
  for _ in 0..<attempts {
    if try await predicate() { return }
    try await Task.sleep(for: .milliseconds(25))
  }
  Issue.record("Timed out waiting after \(timeoutMs)ms")
}

private func posixPermissions(at url: URL) throws -> Int {
  let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
  let perms = try #require(attrs[.posixPermissions] as? NSNumber)
  return perms.intValue & 0o777
}

@Test func liveModelProbesSaveAndThinkingLevelsDriveProviderRequestsAcrossRestart() async throws {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-settings-models-\(UUID().uuidString)")
  let home = root.appending(path: "home")
  try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }

  let gateway = try LoopbackGateway(replies: [
    LoopbackGateway.streamedAnswer("高强度思考回复"),
    LoopbackGateway.streamedAnswer("低强度思考回复"),
    LoopbackGateway.streamedAnswer("重启后仍然低强度"),
    LoopbackGateway.streamedAnswer("非思考模型回复"),
  ])
  defer { gateway.close() }

  let command = makeUnconfiguredCoreCommand(root: root)
  let core1 = try Core(command)
  var core1Closed = false
  defer {
    if !core1Closed {
      Task { await core1.close() }
    }
  }

  let initialReadiness = try await core1.call(Modules.Models.Readiness.self)
  #expect(initialReadiness == .notConfigured)
  let initialSettings = try await core1.call(Modules.Models.Settings.self)
  #expect(initialSettings.model == nil)
  #expect(initialSettings.modelSource == .none)

  // Discover & Test against the loopback provider before saving.
  let probeInput = ModelProbeInput(
    provider: "Local",
    baseUrl: gateway.baseUrl,
    modelId: "offline",
    apiKey: "secret-local-key"
  )
  let discovered = try await core1.call(Modules.Models.Discover.self, probeInput)
  #expect(discovered == ["offline"])
  _ = try await core1.call(Modules.Models.Test.self, probeInput)

  // Save a reasoning model (default thinking: high) and a non-reasoning model.
  let saved = try await core1.call(Modules.Models.Save.self, ModelInput(
    providers: [
      ProviderInput(
        id: "local",
        name: "Local",
        baseUrl: gateway.baseUrl,
        enabled: true,
        apiKey: "secret-local-key",
        models: [
          ConfiguredModel(id: "offline-r1", label: "Offline R1", contextWindow: 64_000, maxTokens: 8_192, reasoning: true, thinking: .high, images: true),
          ConfiguredModel(id: "offline-fast", label: "Offline Fast", contextWindow: 64_000, maxTokens: 8_192, reasoning: false, images: false),
        ]
      ),
    ],
    defaultModel: DefaultModelRef(provider: "local", modelId: "offline-r1"),
    compaction: CompactionPreference(enabled: true, thresholdPercent: .v85)
  ))
  #expect(saved.modelSource == .file)
  #expect(saved.model?.providers.first?.models.first?.thinking == .high)
  #expect(try posixPermissions(at: home.appending(path: "config.json")) == 0o600)
  #expect(try await core1.call(Modules.Models.Readiness.self) == .ready)

  let conversationId = UUID().uuidString.lowercased()
  _ = try await core1.call(Modules.Conversations.Create.self, .init(conversationId: conversationId))
  let initialComposer = try await core1.call(Modules.Models.Composer.self, .init(conversationId: conversationId))
  #expect(initialComposer.current == "offline-r1")
  #expect(initialComposer.thinking == .high)
  #expect(initialComposer.models.first(where: { $0.id == "offline-r1" })?.reasoning == true)
  #expect(initialComposer.models.first(where: { $0.id == "offline-fast" })?.reasoning == false)

  // Turn 1 uses the model's default thinking (`high`).
  let req1 = UUID().uuidString.lowercased()
  _ = try await core1.call(Modules.Conversations.Submit.self, .init(requestId: req1, conversationId: conversationId, message: "第一问"))
  try await waitForSettingsCondition {
    let snap = try await core1.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
    return snap.turns.first(where: { $0.requestId == req1 })?.status == .answered
  }
  #expect(gateway.recordedChatRequests().count == 1)
  #expect(gateway.recordedChatRequests()[0].json?["reasoning_effort"]?.string == "high")

  // Lower thinking on this conversation via `models.thinking` to `low`.
  let lowered = try await core1.call(Modules.Models.Thinking.self, .init(conversationId: conversationId, thinking: .low))
  #expect(lowered.thinking == .low)

  let req2 = UUID().uuidString.lowercased()
  _ = try await core1.call(Modules.Conversations.Submit.self, .init(requestId: req2, conversationId: conversationId, message: "第二问"))
  try await waitForSettingsCondition {
    let snap = try await core1.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
    return snap.turns.first(where: { $0.requestId == req2 })?.status == .answered
  }
  #expect(gateway.recordedChatRequests().count == 2)
  #expect(gateway.recordedChatRequests()[1].json?["reasoning_effort"]?.string == "low")

  // Restart Core and verify both config.json and the conversation's per-conversation thinking (`low`) survive.
  await core1.close()
  core1Closed = true

  let core2 = try Core(command)
  defer { Task { await core2.close() } }

  let reopenedComposer = try await core2.call(Modules.Models.Composer.self, .init(conversationId: conversationId))
  #expect(reopenedComposer.thinking == .low)

  let req3 = UUID().uuidString.lowercased()
  _ = try await core2.call(Modules.Conversations.Submit.self, .init(requestId: req3, conversationId: conversationId, message: "重启后第三问"))
  try await waitForSettingsCondition {
    let snap = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
    return snap.turns.first(where: { $0.requestId == req3 })?.status == .answered
  }
  #expect(gateway.recordedChatRequests().count == 3)
  #expect(gateway.recordedChatRequests()[2].json?["reasoning_effort"]?.string == "low")

  // Switching to a non-reasoning model sets thinking to `off` and omits `reasoning_effort`.
  let switched = try await core2.call(Modules.Models.Choose.self, .init(conversationId: conversationId, modelId: "offline-fast", provider: "local"))
  #expect(switched.thinking == .off)

  let req4 = UUID().uuidString.lowercased()
  _ = try await core2.call(Modules.Conversations.Submit.self, .init(requestId: req4, conversationId: conversationId, message: "第四问"))
  try await waitForSettingsCondition {
    let snap = try await core2.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
    return snap.turns.first(where: { $0.requestId == req4 })?.status == .answered
  }
  #expect(gateway.recordedChatRequests().count == 4)
  #expect(gateway.recordedChatRequests()[3].json?["reasoning_effort"] == nil)
}

@Test func liveSkillsMcpWebAndMemoryRoundTripThroughCore() async throws {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-settings-tools-\(UUID().uuidString)")
  let home = root.appending(path: "home")
  let project = root.appending(path: "project")
  try FileManager.default.createDirectory(at: home.appending(path: "skills/review"), withIntermediateDirectories: true)
  try FileManager.default.createDirectory(at: project.appending(path: ".wivyn/skills/deploy"), withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }

  try """
  ---
  name: review
  description: 检查改动的真实风险
  ---
  先读 diff，再逐项核对边界条件。
  """.write(to: home.appending(path: "skills/review/SKILL.md"), atomically: true, encoding: .utf8)

  try """
  ---
  name: deploy
  description: 项目专属发布检查
  ---
  跑完四项检查后再打 tag。
  """.write(to: project.appending(path: ".wivyn/skills/deploy/SKILL.md"), atomically: true, encoding: .utf8)

  // Minimal stdio MCP server script exposing 2 tools.
  let mcpScript = root.appending(path: "mock-mcp.mjs")
  try """
  import { createInterface } from 'node:readline';
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id: msg.id,
        result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'local-mcp', version: '1.0.0' } }
      }) + '\\n');
    } else if (msg.method === 'tools/list') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id: msg.id,
        result: {
          tools: [
            { name: 'alpha', description: 'Alpha tool', inputSchema: { type: 'object', properties: {} } },
            { name: 'beta', description: 'Beta tool', inputSchema: { type: 'object', properties: {} } },
          ]
        }
      }) + '\\n');
    }
  }
  """.write(to: mcpScript, atomically: true, encoding: .utf8)

  let gateway = try LoopbackGateway(replies: [
    LoopbackGateway.streamedAnswer("紫藤在五月开花。"),
  ])
  defer { gateway.close() }

  let command = makeUnconfiguredCoreCommand(root: root)
  let core1 = try Core(command)
  var core1Closed = false
  defer {
    if !core1Closed {
      Task { await core1.close() }
    }
  }

  // 1. Skills list & read (both project and global scopes)
  let listedSkills = try await core1.call(Modules.Skills.List.self, .init(cwd: project.path))
  #expect(listedSkills.map(\.name).sorted() == ["deploy", "review"])
  #expect(listedSkills.first(where: { $0.name == "deploy" })?.scope == .project)
  #expect(listedSkills.first(where: { $0.name == "review" })?.scope == .global)
  let readDeploy = try await core1.call(Modules.Skills.Read.self, .init(name: "deploy", cwd: project.path))
  #expect(readDeploy.instructions?.contains("跑完四项检查") == true)

  // 2. Web settings & save without echoing keys
  let initialWeb = try await core1.call(Modules.Web.Settings.self)
  #expect(initialWeb == WebSettingsValue(provider: .brave, configured: false, source: .none))

  let savedBrave = try await core1.call(Modules.Web.Save.self, WebInput(provider: .brave, apiKey: "brave-secret-key"))
  #expect(savedBrave == WebSettingsValue(provider: .brave, configured: true, source: .file))
  #expect(try posixPermissions(at: home.appending(path: "web.json")) == 0o600)

  // Preserves saved key when saving same provider with nil apiKey; refuses switching provider without key.
  let preservedBrave = try await core1.call(Modules.Web.Save.self, WebInput(provider: .brave))
  #expect(preservedBrave.configured == true)
  do {
    _ = try await core1.call(Modules.Web.Save.self, WebInput(provider: .tavily))
    Issue.record("Expected key_required when switching web provider without key")
  } catch let error as CoreError {
    #expect(error.code == "key_required")
  }

  let savedSearx = try await core1.call(Modules.Web.Save.self, WebInput(provider: .searxng, baseUrl: "http://127.0.0.1:8888/searx"))
  #expect(savedSearx == WebSettingsValue(provider: .searxng, configured: true, source: .file, baseUrl: "http://127.0.0.1:8888/searx"))

  // 3. Memory files, write, read, session search & remove
  _ = try await core1.call(Modules.Models.Save.self, ModelInput(
    providers: [
      ProviderInput(
        id: "local",
        name: "Local",
        baseUrl: gateway.baseUrl,
        enabled: true,
        apiKey: "k",
        models: [ConfiguredModel(id: "offline", contextWindow: 64_000, maxTokens: 8_192, reasoning: false, images: false)]
      ),
    ],
    defaultModel: DefaultModelRef(provider: "local", modelId: "offline"),
    compaction: CompactionPreference(enabled: true, thresholdPercent: .v85)
  ))
  let convId = UUID().uuidString.lowercased()
  _ = try await core1.call(Modules.Conversations.Create.self, .init(conversationId: convId, cwd: project.path))
  let reqId = UUID().uuidString.lowercased()
  _ = try await core1.call(Modules.Conversations.Submit.self, .init(requestId: reqId, conversationId: convId, message: "记一下紫藤的花期"))
  try await waitForSettingsCondition {
    let snap = try await core1.call(Modules.Conversations.Snapshot.self, .init(conversationId: convId))
    return snap.turns.first(where: { $0.requestId == reqId })?.status == .answered
  }

  let memFiles = try await core1.call(Modules.Memory.Files.self)
  let userFile = try #require(memFiles.files.first(where: { $0.kind == .user }))
  _ = try await core1.call(Modules.Memory.Write.self, .init(path: userFile.path, text: "# 关于你\n\n偏爱紫藤与安静的排版。\n"))
  let readBack = try await core1.call(Modules.Memory.Read.self, .init(path: userFile.path))
  #expect(readBack.text.contains("偏爱紫藤"))

  let searchHits = try await core1.call(Modules.Memory.Search.self, .init(query: "紫藤"))
  #expect(searchHits.memory.contains(where: { $0.path == userFile.path }))
  #expect(searchHits.sessions.contains(where: { $0.conversationId == convId }))

  _ = try await core1.call(Modules.Memory.Remove.self, .init(path: userFile.path))
  let afterRemove = try await core1.call(Modules.Memory.Read.self, .init(path: userFile.path))
  #expect(afterRemove.text.isEmpty)

  // 4. MCP save -> pending before restart -> connected with tool count after restart -> remove
  let nodePath = try #require(
    [
      ProcessInfo.processInfo.environment["WIVYN_NODE"],
      "\(NSHomeDirectory())/.local/share/fnm/node-versions/v22.22.3/installation/bin/node",
    ].compactMap { $0 }.first(where: { FileManager.default.isExecutableFile(atPath: $0) })
  )
  let mcpJson = """
  {
    "mcpServers": {
      "local": {
        "command": \(String(decoding: try JSONEncoder().encode(nodePath), as: UTF8.self)),
        "args": [\(String(decoding: try JSONEncoder().encode(mcpScript.path), as: UTF8.self))]
      }
    }
  }
  """
  let mcpSaved = try await core1.call(Modules.Mcp.Save.self, .init(json: mcpJson))
  #expect(mcpSaved.pending == ["local"])
  #expect(mcpSaved.stale == true)
  #expect(try posixPermissions(at: home.appending(path: "mcp.json")) == 0o600)

  await core1.close()
  core1Closed = true

  let core2 = try Core(command)
  var core2Closed = false
  defer {
    if !core2Closed {
      Task { await core2.close() }
    }
  }

  let connectedServers = try await core2.call(Modules.Mcp.List.self)
  #expect(connectedServers == [McpServer(name: "local", description: "", status: .connected, tools: 2)])

  let mcpRemoved = try await core2.call(Modules.Mcp.Remove.self, .init(name: "local"))
  #expect(mcpRemoved.pending.isEmpty)
  #expect(mcpRemoved.stale == true)

  await core2.close()
  core2Closed = true

  let core3 = try Core(command)
  defer { Task { await core3.close() } }
  let emptyServers = try await core3.call(Modules.Mcp.List.self)
  #expect(emptyServers.isEmpty)
}
