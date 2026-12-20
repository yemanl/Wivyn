import Darwin
import Foundation
import Synchronization

// `Foundation.Process` is spelled out: the protocol has its own `Process` (a background process the agent started).

/// The core as a child process: calls go in as JSON lines on its stdin, replies and events come back on its stdout,
/// and its log passes through on stderr (packages/protocol/README.md). Closing stdin is how the app asks it to stop.
public final class Core: Sendable {
  /// What to run (Node with the core's entry, `apps/core/dist/main.js`) and the environment it should see.
  public struct Command: Sendable {
    public var executable: URL
    public var arguments: [String]
    public var environment: [String: String]
    public var directory: URL?

    public init(executable: URL, arguments: [String], environment: [String: String] = ProcessInfo.processInfo.environment, directory: URL? = nil) {
      self.executable = executable
      self.arguments = arguments
      self.environment = environment
      self.directory = directory
    }
  }

  /// One event line, still undecoded; `events(_:)` gives typed payloads.
  public struct RawEvent: Sendable {
    public let module: String
    public let event: String
    let line: Data

    public func decode<E: Event>(_ type: E.Type) -> E.Payload? {
      guard module == E.module, event == E.event else { return nil }
      return try? JSONDecoder().decode(EventPayload<E.Payload>.self, from: line).payload
    }
  }

  private struct State {
    var pending: [String: @Sendable (Result<Data, CoreError>) -> Void] = [:]
    var listeners: [UUID: AsyncStream<RawEvent>.Continuation] = [:]
    var exitWaiters: [@Sendable (Int32) -> Void] = []
    var terminationStatus: Int32?
    var buffer = Data()
    var stderrBuffer = Data()
    var exited = false
  }

  private let process: Foundation.Process
  private let input: FileHandle
  private let state = Mutex(State())
  private let writing = Mutex(())

  public var processIdentifier: Int32 { process.processIdentifier }

  /// Recent non-warning stderr lines emitted by the core, useful when startup fails closed (`runtime_unavailable`).
  public var recentLog: String {
    let raw = state.withLock { String(decoding: $0.stderrBuffer, as: UTF8.self) }
    return raw
      .split(whereSeparator: \.isNewline)
      .map { $0.trimmingCharacters(in: .whitespaces) }
      .filter { !$0.isEmpty && !$0.contains("ExperimentalWarning") && !$0.contains("trace-warnings") }
      .suffix(4)
      .joined(separator: "\n")
  }

  public init(_ command: Command) throws {
    let process = Foundation.Process()
    let stdin = Pipe(), stdout = Pipe(), stderr = Pipe()
    process.executableURL = command.executable
    process.arguments = command.arguments
    process.environment = command.environment
    process.currentDirectoryURL = command.directory
    process.standardInput = stdin
    process.standardOutput = stdout
    process.standardError = stderr
    self.process = process
    self.input = stdin.fileHandleForWriting

    stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      // The end of stdout, not the exit, fails what is still waiting: replies written just before exit may be unread.
      if data.isEmpty { handle.readabilityHandler = nil; self?.fail() } else { self?.receive(data) }
    }
    stderr.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      if data.isEmpty {
        handle.readabilityHandler = nil
      } else {
        try? FileHandle.standardError.write(contentsOf: data)
        self?.recordStderr(data)
      }
    }
    process.terminationHandler = { [weak self] process in
      self?.recordTermination(process.terminationStatus)
    }
    try process.run()
  }

  /// Calls a method and waits for its reply. Throws `CoreError` with the core's code when it refuses.
  public func call<M: Method>(_ method: M.Type, _ input: M.Input) async throws -> M.Output {
    let id = UUID().uuidString.lowercased()
    var line = try JSONEncoder().encode(CallLine(id: id, module: M.module, method: M.method, input: input))
    line.append(0x0A)
    let data: Data = try await withCheckedThrowingContinuation { continuation in
      let accepted = state.withLock { state in
        guard !state.exited else { return false }
        state.pending[id] = { continuation.resume(with: $0.mapError { $0 }) }
        return true
      }
      guard accepted else { return continuation.resume(throwing: CoreError("core_exited")) }
      do { try writing.withLock { _ in try self.input.write(contentsOf: line) } }
      catch { if let reply = state.withLock({ $0.pending.removeValue(forKey: id) }) { reply(.failure(CoreError("core_exited"))) } }
    }
    do { return try JSONDecoder().decode(ReplyValue<M.Output>.self, from: data).value }
    catch { throw CoreError("invalid_reply") }
  }

  public func call<M: Method>(_ method: M.Type) async throws -> M.Output where M.Input == Empty {
    try await call(method, Empty())
  }

  /// Every event from now on, until the core exits.
  public func events() -> AsyncStream<RawEvent> {
    let (stream, continuation) = AsyncStream.makeStream(of: RawEvent.self)
    let key = UUID()
    let open = state.withLock { state in
      guard !state.exited else { return false }
      state.listeners[key] = continuation
      return true
    }
    if !open { continuation.finish() }
    continuation.onTermination = { [weak self] _ in _ = self?.state.withLock { $0.listeners.removeValue(forKey: key) } }
    return stream
  }

  /// One kind of event, decoded. A payload that does not match its type is skipped.
  public func events<E: Event>(_ event: E.Type) -> AsyncCompactMapSequence<AsyncFilterSequence<AsyncStream<RawEvent>>, E.Payload> {
    let (module, name) = (E.module, E.event)
    return events()
      .filter { $0.module == module && $0.event == name }
      .compactMap { try? JSONDecoder().decode(EventPayload<E.Payload>.self, from: $0.line).payload }
  }

  /// Closes stdin so the core finishes running calls and stops, and returns its exit status. Safe to await from
  /// multiple callers concurrently; escalates to SIGTERM/SIGKILL if the child does not exit within `gracePeriod`.
  @discardableResult
  public func close(gracePeriod: Duration = .seconds(3)) async -> Int32 {
    try? writing.withLock { _ in try input.close() }
    if let status = state.withLock({ $0.terminationStatus }) { return status }

    let process = self.process
    let watchdog = Task.detached {
      try? await Task.sleep(for: gracePeriod)
      guard !Task.isCancelled, process.isRunning else { return }
      process.terminate()
      try? await Task.sleep(for: .seconds(1))
      guard !Task.isCancelled, process.isRunning else { return }
      _ = Darwin.kill(process.processIdentifier, SIGKILL)
    }
    defer { watchdog.cancel() }

    return await withCheckedContinuation { continuation in
      let existing: Int32? = state.withLock { state in
        if let status = state.terminationStatus { return status }
        state.exitWaiters.append { continuation.resume(returning: $0) }
        return nil
      }
      if let existing { continuation.resume(returning: existing) }
    }
  }

  private func recordStderr(_ data: Data) {
    state.withLock { state in
      state.stderrBuffer.append(data)
      if state.stderrBuffer.count > 4_096 {
        state.stderrBuffer.removeFirst(state.stderrBuffer.count - 4_096)
      }
    }
  }

  private func recordTermination(_ status: Int32) {
    let waiters: [@Sendable (Int32) -> Void] = state.withLock { state in
      state.terminationStatus = status
      let pendingWaiters = state.exitWaiters
      state.exitWaiters.removeAll()
      return pendingWaiters
    }
    for waiter in waiters { waiter(status) }
  }

  private func receive(_ data: Data) {
    let lines: [Data] = state.withLock { state in
      state.buffer.append(data)
      var lines: [Data] = []
      var cursor = state.buffer.startIndex
      let end = state.buffer.endIndex
      while let newline = state.buffer[cursor..<end].firstIndex(of: 0x0A) {
        lines.append(Data(state.buffer[cursor..<newline]))
        cursor = state.buffer.index(after: newline)
      }
      if cursor == end {
        state.buffer.removeAll(keepingCapacity: true)
      } else if cursor > state.buffer.startIndex {
        state.buffer.removeSubrange(state.buffer.startIndex..<cursor)
      }
      return lines
    }
    for line in lines { dispatch(line) }
  }

  private func dispatch(_ line: Data) {
    let head = parseEnvelopePrefix(line) ?? (try? JSONDecoder().decode(Head.self, from: line))
    guard let head else { return }
    if let id = head.id {
      guard let reply = state.withLock({ $0.pending.removeValue(forKey: id) }) else { return }
      reply(head.ok == true ? .success(line) : .failure(CoreError(head.code ?? "invalid_reply")))
    } else if let module = head.module, let event = head.event {
      let listeners = state.withLock { Array($0.listeners.values) }
      for listener in listeners { listener.yield(RawEvent(module: module, event: event, line: line)) }
    }
  }

  /// O(1) prefix scanner for JSON-RPC envelopes (`{"id":...,"ok":...,"value":...}` or `{"module":...,"event":...,"payload":...}`)
  /// that stops before `"value"` / `"payload"`, avoiding a second full `JSONDecoder` parse of 200KB–2MB transcript replies.
  public static func parseEnvelopePrefix(_ data: Data) -> (id: String?, ok: Bool?, code: String?, module: String?, event: String?)? {
    data.withUnsafeBytes { raw in
      let buf = raw.bindMemory(to: UInt8.self)
      let n = buf.count
      var i = 0
      func skipWS() { while i < n && (buf[i] == 0x20 || buf[i] == 0x09 || buf[i] == 0x0A || buf[i] == 0x0D) { i += 1 } }
      func readSimpleString() -> String? {
        guard i < n && buf[i] == 0x22 else { return nil }
        i += 1
        let start = i
        while i < n && buf[i] != 0x22 {
          if buf[i] == 0x5C { return nil } // fall back to JSONDecoder on escaped strings
          i += 1
        }
        guard i < n else { return nil }
        let s = String(decoding: buf[start..<i], as: UTF8.self)
        i += 1
        return s
      }
      skipWS()
      guard i < n && buf[i] == 0x7B else { return nil } // '{'
      i += 1

      var id: String?
      var ok: Bool?
      var code: String?
      var module: String?
      var event: String?

      for _ in 0..<8 {
        skipWS()
        if i >= n { return nil }
        if buf[i] == 0x7D { break } // '}'
        if buf[i] == 0x2C { i += 1; skipWS() } // ','
        guard let key = readSimpleString() else { return nil }
        skipWS()
        guard i < n && buf[i] == 0x3A else { return nil } // ':'
        i += 1
        skipWS()
        if key == "value" || key == "payload" {
          if (id != nil && ok == true) || (module != nil && event != nil) {
            return (id, ok, code, module, event)
          }
          return nil
        }
        if key == "id" {
          guard let v = readSimpleString() else { return nil }
          id = v
        } else if key == "code" {
          guard let v = readSimpleString() else { return nil }
          code = v
        } else if key == "module" {
          guard let v = readSimpleString() else { return nil }
          module = v
        } else if key == "event" {
          guard let v = readSimpleString() else { return nil }
          event = v
        } else if key == "ok" {
          if i + 4 <= n && buf[i] == 0x74 && buf[i+1] == 0x72 && buf[i+2] == 0x75 && buf[i+3] == 0x65 {
            ok = true; i += 4
          } else if i + 5 <= n && buf[i] == 0x66 && buf[i+1] == 0x61 && buf[i+2] == 0x6C && buf[i+3] == 0x73 && buf[i+4] == 0x65 {
            ok = false; i += 5
          } else {
            return nil
          }
        } else {
          return nil
        }
      }
      if (id != nil && ok != nil) || (module != nil && event != nil) {
        return (id, ok, code, module, event)
      }
      return nil
    }
  }

  private func parseEnvelopePrefix(_ data: Data) -> Head? {
    guard let p = Self.parseEnvelopePrefix(data) else { return nil }
    return Head(id: p.id, ok: p.ok, code: p.code, module: p.module, event: p.event)
  }

  private func fail() {
    let (pending, listeners) = state.withLock { state in
      state.exited = true
      defer { state.pending = [:]; state.listeners = [:] }
      return (Array(state.pending.values), Array(state.listeners.values))
    }
    for reply in pending { reply(.failure(CoreError("core_exited"))) }
    for listener in listeners { listener.finish() }
  }
}

private struct CallLine<Input: Encodable>: Encodable {
  let id: String
  let module: String
  let method: String
  let input: Input
}

/// The envelope fields of a line, read before its value or payload is decoded to the type the caller expects.
private struct Head: Decodable {
  let id: String?
  let ok: Bool?
  let code: String?
  let module: String?
  let event: String?
}

private struct ReplyValue<Value: Decodable>: Decodable { let value: Value }
private struct EventPayload<Payload: Decodable>: Decodable { let payload: Payload }
