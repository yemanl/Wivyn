import Darwin
import Foundation
import Synchronization
import XCTest

final class WivynSmokeUITests: XCTestCase {
  private var tempRoot: URL!
  private var homeDir: URL!
  private var dataDir: URL!
  private var cwdDir: URL!
  private var gateway: UILoopbackGateway!

  override func setUpWithError() throws {
    try super.setUpWithError()
    continueAfterFailure = false

    tempRoot = FileManager.default.temporaryDirectory
      .appending(path: "wivyn-ui-smoke-\(UUID().uuidString.lowercased())")
    homeDir = tempRoot.appending(path: "home")
    dataDir = tempRoot.appending(path: "data")
    cwdDir = tempRoot.appending(path: "cwd")
    try FileManager.default.createDirectory(at: homeDir, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: cwdDir, withIntermediateDirectories: true)

    gateway = try UILoopbackGateway(replies: [
      // Turn 1: Hold TTFT briefly so XCUITest verifies the live AgentWorkIndicator, then stream answer
      UILoopbackGateway.streamedAnswer("第一段流式回复", "已完成。", initialWaitMs: 900, delayMs: 25),
      // Turn 2: In-flight stream held open until the owner clicks Stop
      .hangAfter(partialText: "正在写到一半…"),
      // Turn 3: Deterministic provider failure (401 skips SDK retry backoff)
      .httpError(status: 401, body: #"{"error":{"message":"invalid api key"}}"#),
      // Turn 4: Active retry of the failed turn succeeds
      UILoopbackGateway.streamedAnswer("重试后恢复成功。"),
      // Turn 5: Isolated answer in conversation 2
      UILoopbackGateway.streamedAnswer("第二段会话的独立回复。"),
    ])
  }

  override func tearDownWithError() throws {
    gateway?.close()
    gateway = nil
    if let tempRoot {
      try? FileManager.default.removeItem(at: tempRoot)
    }
    try super.tearDownWithError()
  }

  @MainActor
  func testLiveAppSetupStreamingStopFailureSwitchMemoryAndRelaunch() throws {
    let app = makeIsolatedApplication()
    app.launch()
    app.activate()

    // 1. First-run unconfigured state: model setup prompt opens Settings -> Models.
    let configureButton = app.buttons["start.configureModel"]
    XCTAssertTrue(configureButton.waitForExistence(timeout: 12), "Expected unconfigured model setup prompt on first run")
    configureButton.click()

    let emptyAddButton = app.buttons["models.emptyAddProvider"]
    let headerAddButton = app.buttons["models.addProvider"]
    if emptyAddButton.waitForExistence(timeout: 6) {
      emptyAddButton.click()
    } else {
      XCTAssertTrue(headerAddButton.waitForExistence(timeout: 6), "Expected Add Provider button on Models settings page")
      headerAddButton.click()
    }

    let nameField = app.textFields["provider.name"]
    XCTAssertTrue(nameField.waitForExistence(timeout: 5))
    replaceText(in: nameField, with: "Local")

    let urlField = app.textFields["provider.baseUrl"]
    XCTAssertTrue(urlField.waitForExistence(timeout: 5))
    replaceText(in: urlField, with: gateway.baseUrl)

    let keyField = app.secureTextFields["provider.apiKey"]
    XCTAssertTrue(keyField.waitForExistence(timeout: 5))
    replaceText(in: keyField, with: "smoke-local-key")

    let discoverButton = app.buttons["provider.discover"]
    XCTAssertTrue(discoverButton.waitForExistence(timeout: 5))
    XCTAssertTrue(waitUntil(timeout: 5) { discoverButton.isEnabled })
    discoverButton.click()

    let foundOffline = app.buttons["provider.found.offline"]
    XCTAssertTrue(foundOffline.waitForExistence(timeout: 8), "Expected discovered 'offline' model row")
    foundOffline.click()

    let testButton = app.buttons["provider.test"]
    XCTAssertTrue(waitUntil(timeout: 5) { testButton.isEnabled })
    testButton.click()
    XCTAssertTrue(
      app.descendants(matching: .any)["provider.testPassed"].waitForExistence(timeout: 8),
      "Expected provider connection test to pass against loopback fixture"
    )

    let saveButton = app.buttons["provider.save"]
    XCTAssertTrue(waitUntil(timeout: 5) { saveButton.isEnabled })
    saveButton.click()

    let configPath = homeDir.appending(path: "config.json")
    XCTAssertTrue(
      waitUntil(timeout: 8) { FileManager.default.fileExists(atPath: configPath.path) },
      "Expected real Core to persist config.json in isolated WIVYN_HOME"
    )

    let backButton = app.buttons["settings.back"]
    XCTAssertTrue(backButton.waitForExistence(timeout: 5))
    backButton.click()
    XCTAssertTrue(waitUntil(timeout: 5) { !configureButton.exists }, "Setup prompt should disappear once model is ready")

    // 2. Send first message and verify live AgentWorkIndicator appears before first token, then settles with reply.
    sendMessage("TURN-1", in: app)
    let liveIndicator = app.descendants(matching: .any)["trace.liveIndicator"]
    XCTAssertTrue(
      liveIndicator.waitForExistence(timeout: 5),
      "Expected in-conversation AgentWorkIndicator during pre-first-token live thinking"
    )
    XCTAssertTrue(
      waitForReply(containing: "第一段流式回复已完成。", in: app, timeout: 10),
      "Expected first streaming reply to settle in transcript"
    )
    XCTAssertTrue(
      waitUntil(timeout: 5) { !liveIndicator.exists },
      "Expected AgentWorkIndicator to retire once the turn settles"
    )

    // 3. Send second message, stop while streaming, and verify StoppedNote.
    sendMessage("TURN-2", in: app)
    XCTAssertTrue(
      waitForReply(containing: "正在写到一半…", in: app, timeout: 8),
      "Expected partial streaming text before cancelling"
    )
    let seal = app.buttons["composer.seal"]
    XCTAssertTrue(waitUntil(timeout: 5) { seal.exists && seal.label == "停止" && seal.isEnabled })
    seal.click()
    XCTAssertTrue(
      app.staticTexts["transcript.stoppedNote"].waitForExistence(timeout: 8),
      "Expected stopped turn note after clicking stop"
    )

    // 4. Send third message that fails upstream -> verify FailureNote -> retry succeeds while preserving failure record.
    sendMessage("TURN-3", in: app)
    let failureNote = app.staticTexts["transcript.failureNote"]
    XCTAssertTrue(failureNote.waitForExistence(timeout: 10), "Expected visible provider failure note")

    let retryButton = app.buttons["transcript.retryFailedTurn"]
    XCTAssertTrue(waitUntil(timeout: 5) { retryButton.exists && retryButton.isEnabled })
    retryButton.click()
    XCTAssertTrue(
      waitForReply(containing: "重试后恢复成功。", in: app, timeout: 10),
      "Expected active retry reply to settle"
    )
    XCTAssertTrue(failureNote.exists, "Failed turn record must remain visible alongside the retried turn")

    // 5. Create second conversation, send message, and switch between conversations.
    let newConversationButton = app.buttons["sidebar.newConversation"]
    XCTAssertTrue(newConversationButton.waitForExistence(timeout: 5))
    newConversationButton.click()
    XCTAssertTrue(
      waitUntil(timeout: 6) { !self.transcriptContains("第一段流式回复已完成。", in: app) },
      "New conversation should open blank"
    )

    sendMessage("TURN-4", in: app)
    XCTAssertTrue(
      waitForReply(containing: "第二段会话的独立回复。", in: app, timeout: 10),
      "Expected reply in second conversation"
    )
    XCTAssertFalse(transcriptContains("第一段流式回复已完成。", in: app))

    // Switch back to Conversation 1 via sidebar title ("对话 1") and verify its transcript.
    let conv1Row = sidebarRow(titled: "对话 1", in: app)
    XCTAssertTrue(conv1Row.waitForExistence(timeout: 8), "Expected auto-titled '对话 1' row in sidebar")
    conv1Row.click()
    XCTAssertTrue(waitForReply(containing: "第一段流式回复已完成。", in: app, timeout: 8))
    XCTAssertTrue(waitForReply(containing: "重试后恢复成功。", in: app, timeout: 5))

    // 6. Edit and save USER.md on the Memory page and verify disk persistence.
    let memoryAction = app.buttons["sidebar.memory"]
    XCTAssertTrue(memoryAction.waitForExistence(timeout: 5))
    memoryAction.click()

    let editMemoryButton = app.buttons["memory.edit"]
    XCTAssertTrue(editMemoryButton.waitForExistence(timeout: 6))
    editMemoryButton.click()

    let memoryEditor = resolveMemoryEditor(in: app)
    XCTAssertTrue(memoryEditor.waitForExistence(timeout: 5))
    memoryEditor.click()
    memoryEditor.typeText("PREF-CONCISE")

    let saveMemoryButton = app.buttons["memory.save"]
    XCTAssertTrue(waitUntil(timeout: 5) { saveMemoryButton.exists && saveMemoryButton.isEnabled })
    saveMemoryButton.click()

    let userMemoryFile = homeDir.appending(path: "USER.md")
    XCTAssertTrue(
      waitUntil(timeout: 8) {
        (try? String(contentsOf: userMemoryFile, encoding: .utf8))?.contains("PREF-CONCISE") == true
      },
      "Expected Memory page save to write USER.md inside isolated WIVYN_HOME"
    )

    // Select Conversation 2 before quitting so relaunch verifies persisted selection + transcript.
    let conv2Row = sidebarRow(titled: "对话 2", in: app)
    XCTAssertTrue(conv2Row.waitForExistence(timeout: 8), "Expected auto-titled '对话 2' row in sidebar")
    conv2Row.click()
    XCTAssertTrue(waitForReply(containing: "第二段会话的独立回复。", in: app, timeout: 8))

    // 7. Quit and relaunch on the same isolated WIVYN_HOME and WIVYN_DATA_DIRECTORY.
    app.terminate()
    XCTAssertTrue(app.wait(for: .notRunning, timeout: 10), "Expected Wivyn.app to terminate cleanly")

    let relaunched = makeIsolatedApplication()
    relaunched.launch()
    relaunched.activate()

    XCTAssertTrue(
      waitForReply(containing: "第二段会话的独立回复。", in: relaunched, timeout: 12),
      "Expected relaunched app to restore selected conversation and its persisted transcript"
    )

    let relaunchedConv1 = sidebarRow(titled: "对话 1", in: relaunched)
    XCTAssertTrue(relaunchedConv1.waitForExistence(timeout: 8))
    relaunchedConv1.click()
    XCTAssertTrue(waitForReply(containing: "第一段流式回复已完成。", in: relaunched, timeout: 8))
    XCTAssertTrue(relaunched.staticTexts["transcript.stoppedNote"].exists)
    XCTAssertTrue(relaunched.staticTexts["transcript.failureNote"].exists)
    XCTAssertTrue(waitForReply(containing: "重试后恢复成功。", in: relaunched, timeout: 5))

    let relaunchedMemory = relaunched.buttons["sidebar.memory"]
    XCTAssertTrue(relaunchedMemory.waitForExistence(timeout: 5))
    relaunchedMemory.click()
    XCTAssertTrue(
      waitForReply(containing: "PREF-CONCISE", in: relaunched, timeout: 8),
      "Expected saved USER.md memory prose to survive app quit and relaunch"
    )

    relaunched.terminate()
    _ = relaunched.wait(for: .notRunning, timeout: 10)
  }

  // MARK: - UI Helpers

  @MainActor
  private func makeIsolatedApplication() -> XCUIApplication {
    let app = XCUIApplication()
    app.launchArguments = ["-design", "NO", "-ApplePersistenceIgnoreState", "YES"]
    var env: [String: String] = [
      "WIVYN_HOME": homeDir.path,
      "WIVYN_DATA_DIRECTORY": dataDir.path,
      "WIVYN_CWD": cwdDir.path,
      "WIVYN_CLEAR_PROVIDER_ENV": "1",
      "WIVYN_ISOLATED_TEST": "1",
    ]
    if let explicitNode = ProcessInfo.processInfo.environment["WIVYN_NODE"], !explicitNode.isEmpty {
      env["WIVYN_NODE"] = explicitNode
    }
    app.launchEnvironment = env
    return app
  }

  @MainActor
  private func replaceText(in field: XCUIElement, with text: String) {
    field.click()
    field.typeKey("a", modifierFlags: .command)
    field.typeKey(.delete, modifierFlags: [])
    field.typeText(text)
  }

  @MainActor
  private func sendMessage(_ message: String, in app: XCUIApplication) {
    let input = app.textViews["composer.input"]
    XCTAssertTrue(input.waitForExistence(timeout: 8), "Expected composer.input text view")
    input.click()
    input.typeText(message)
    let seal = app.buttons["composer.seal"]
    XCTAssertTrue(waitUntil(timeout: 5) { seal.exists && seal.isEnabled })
    seal.click()
  }

  @MainActor
  private func resolveMemoryEditor(in app: XCUIApplication) -> XCUIElement {
    let direct = app.textViews["memory.editor"]
    if direct.exists { return direct }
    let nested = app.scrollViews["memory.editor"].textViews.firstMatch
    if nested.exists { return nested }
    return app.textViews.firstMatch
  }

  @MainActor
  private func sidebarRow(titled title: String, in app: XCUIApplication) -> XCUIElement {
    let predicate = NSPredicate(format: "identifier BEGINSWITH 'sidebar.conversation.' AND label == %@", title)
    return app.descendants(matching: .any).matching(predicate).firstMatch
  }

  @MainActor
  private func transcriptContains(_ substring: String, in app: XCUIApplication) -> Bool {
    let proseViews = app.textViews.matching(identifier: "transcript.wivyn").allElementsBoundByIndex
    for view in proseViews {
      if let value = view.value as? String, value.contains(substring) {
        return true
      }
    }
    return false
  }

  @MainActor
  private func waitForReply(containing substring: String, in app: XCUIApplication, timeout: TimeInterval) -> Bool {
    waitUntil(timeout: timeout) {
      self.transcriptContains(substring, in: app)
    }
  }

  @MainActor
  private func waitUntil(timeout: TimeInterval, poll: TimeInterval = 0.08, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      if condition() { return true }
      RunLoop.current.run(until: Date().addingTimeInterval(poll))
    }
    return condition()
  }
}

// MARK: - Embedded POSIX Loopback OpenAI Fixture Server

private final class UILoopbackGateway: Sendable {
  enum TurnReply: Sendable {
    case chunks([String], initialWaitMs: UInt64 = 0, delayMs: UInt64 = 0)
    case hangAfter(partialText: String)
    case httpError(status: Int, body: String)
  }

  private struct State {
    var closed = false
    var scriptedReplies: [TurnReply] = []
    var titleIndex = 0
    var clientSockets: Set<Int32> = []
  }

  let port: UInt16
  private let listenFD: Int32
  private let state = Mutex(State())

  init(replies: [TurnReply]) throws {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    precondition(fd >= 0, "Failed to allocate loopback socket")
    var yes: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))

    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = 0
    addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

    let bindResult = withUnsafePointer(to: &addr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
      }
    }
    guard bindResult == 0, Darwin.listen(fd, 32) == 0 else {
      let code = POSIXErrorCode(rawValue: errno) ?? .EIO
      Darwin.close(fd)
      throw POSIXError(code)
    }

    var bound = sockaddr_in()
    var len = socklen_t(MemoryLayout<sockaddr_in>.size)
    _ = withUnsafeMutablePointer(to: &bound) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &len) }
    }

    self.listenFD = fd
    self.port = UInt16(bigEndian: bound.sin_port)
    state.withLock { $0.scriptedReplies = replies }

    let thread = Thread { [weak self] in self?.acceptLoop() }
    thread.qualityOfService = .userInitiated
    thread.start()
  }

  var baseUrl: String { "http://127.0.0.1:\(port)/v1" }

  func close() {
    let sockets: [Int32] = state.withLock {
      guard !$0.closed else { return [] }
      $0.closed = true
      let open = Array($0.clientSockets)
      $0.clientSockets.removeAll()
      return open
    }
    Darwin.shutdown(listenFD, SHUT_RDWR)
    Darwin.close(listenFD)
    for client in sockets {
      Darwin.shutdown(client, SHUT_RDWR)
      Darwin.close(client)
    }
  }

  private func acceptLoop() {
    while true {
      var addr = sockaddr()
      var len = socklen_t(MemoryLayout<sockaddr>.size)
      let client = Darwin.accept(listenFD, &addr, &len)
      if client < 0 {
        if state.withLock({ $0.closed }) { break }
        continue
      }
      var yes: Int32 = 1
      setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))
      let accepted = state.withLock { state -> Bool in
        guard !state.closed else { return false }
        state.clientSockets.insert(client)
        return true
      }
      if !accepted {
        Darwin.close(client)
        break
      }
      let worker = Thread { [weak self] in self?.handleClient(client) }
      worker.qualityOfService = .userInitiated
      worker.start()
    }
  }

  private func handleClient(_ fd: Int32) {
    defer {
      _ = state.withLock { $0.clientSockets.remove(fd) }
      Darwin.close(fd)
    }
    guard let (method, path, body) = readHTTPRequest(fd: fd) else { return }

    if method == "GET", path.hasSuffix("/models") {
      let payload = #"{"object":"list","data":[{"id":"offline","object":"model"}]}"#
      writeAll(
        fd: fd,
        string: "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(payload.utf8.count)\r\nConnection: close\r\n\r\n\(payload)"
      )
      return
    }

    let parsed = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
    let tools = parsed?["tools"] as? [Any]
    let hasTools = (tools?.isEmpty == false)
    let isProbe = String(data: body, encoding: .utf8)?.contains("Reply OK.") == true

    if !hasTools, isProbe {
      let payload = #"{"id":"probe","object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":"OK"},"finish_reason":"stop"}]}"#
      writeAll(
        fd: fd,
        string: "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(payload.utf8.count)\r\nConnection: close\r\n\r\n\(payload)"
      )
      return
    }

    let reply: TurnReply = state.withLock { state in
      if !hasTools {
        state.titleIndex += 1
        return Self.streamedAnswer("对话 \(state.titleIndex)")
      }
      if !state.scriptedReplies.isEmpty {
        return state.scriptedReplies.removeFirst()
      }
      return Self.streamedAnswer("默认回复")
    }

    switch reply {
    case .httpError(let status, let errBody):
      writeAll(
        fd: fd,
        string: "HTTP/1.1 \(status) Error\r\nContent-Type: application/json\r\nContent-Length: \(errBody.utf8.count)\r\nConnection: close\r\n\r\n\(errBody)"
      )
    case .chunks(let chunks, let initialWaitMs, let delayMs):
      if initialWaitMs > 0 { usleep(useconds_t(initialWaitMs * 1_000)) }
      guard writeAll(
        fd: fd,
        string: "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n"
      ) else { return }
      for chunk in chunks {
        if delayMs > 0 { usleep(useconds_t(delayMs * 1_000)) }
        if !writeAll(fd: fd, string: chunk) { return }
      }
    case .hangAfter(let partialText):
      guard writeAll(
        fd: fd,
        string: "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n"
      ) else { return }
      guard writeAll(fd: fd, string: Self.sseText(partialText)) else { return }
      var buf = [UInt8](repeating: 0, count: 64)
      while !state.withLock({ $0.closed }) {
        let n = Darwin.read(fd, &buf, buf.count)
        if n <= 0 { break }
      }
    }
  }

  private func readHTTPRequest(fd: Int32) -> (method: String, path: String, body: Data)? {
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    let separator = Data("\r\n\r\n".utf8)
    var headerEnd: Int?
    var contentLength = 0
    var method = "POST"
    var path = "/"

    while true {
      let count = Darwin.read(fd, &buffer, buffer.count)
      if count <= 0 { return nil }
      data.append(buffer, count: count)
      if headerEnd == nil, let range = data.range(of: separator) {
        headerEnd = range.upperBound
        let headerString = String(decoding: data[..<range.lowerBound], as: UTF8.self)
        let lines = headerString.components(separatedBy: "\r\n")
        if let first = lines.first?.split(separator: " "), first.count >= 2 {
          method = String(first[0])
          path = String(first[1])
        }
        for line in lines.dropFirst() {
          let parts = line.split(separator: ":", maxSplits: 1)
          if parts.count == 2, parts[0].trimmingCharacters(in: .whitespaces).lowercased() == "content-length" {
            contentLength = Int(parts[1].trimmingCharacters(in: .whitespaces)) ?? 0
          }
        }
      }
      if let end = headerEnd, data.count >= end + contentLength {
        return (method, path, Data(data[end..<(end + contentLength)]))
      }
    }
  }

  @discardableResult
  private func writeAll(fd: Int32, string: String) -> Bool {
    let bytes = Array(string.utf8)
    var offset = 0
    while offset < bytes.count {
      let written = bytes.withUnsafeBufferPointer { ptr in
        Darwin.write(fd, ptr.baseAddress! + offset, bytes.count - offset)
      }
      if written <= 0 { return false }
      offset += written
    }
    return true
  }

  static let sseDone = "data: [DONE]\n\n"

  static func sseText(_ content: String, role: Bool = true) -> String {
    let escaped = String(decoding: (try? JSONEncoder().encode(content)) ?? Data("\"\"".utf8), as: UTF8.self)
    let delta = role ? #"{"role":"assistant","content":\#(escaped)}"# : #"{"content":\#(escaped)}"#
    return #"data: {"id":"offline","object":"chat.completion.chunk","created":1,"model":"offline","choices":[{"index":0,"delta":\#(delta),"finish_reason":null}]}"# + "\n\n"
  }

  static func sseFinish(_ reason: String) -> String {
    #"data: {"id":"offline","object":"chat.completion.chunk","created":1,"model":"offline","choices":[{"index":0,"delta":{},"finish_reason":"\#(reason)"}]}"# + "\n\n"
  }

  static func streamedAnswer(_ parts: String..., initialWaitMs: UInt64 = 0, delayMs: UInt64 = 0) -> TurnReply {
    var chunks = parts.enumerated().map { index, part in sseText(part, role: index == 0) }
    chunks.append(sseFinish("stop"))
    chunks.append(sseDone)
    return .chunks(chunks, initialWaitMs: initialWaitMs, delayMs: delayMs)
  }
}
