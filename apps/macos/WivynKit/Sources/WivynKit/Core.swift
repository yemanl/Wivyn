import Foundation
import Synchronization

// `Foundation.Process` is spelled out: the protocol has its own `Process` (a background process the agent started).

/// The core as a child process: calls go in as JSON lines on its stdin, replies and events come back on its stdout,
/// and its log passes through on stderr (docs/PROTOCOL.md). Closing stdin is how the app asks it to stop.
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
    var buffer = Data()
    var exited = false
  }

  private let process: Foundation.Process
  private let input: FileHandle
  private let state = Mutex(State())
  private let writing = Mutex(())
  private let exit: AsyncStream<Int32>

  public init(_ command: Command) throws {
    let process = Foundation.Process()
    let stdin = Pipe(), stdout = Pipe()
    process.executableURL = command.executable
    process.arguments = command.arguments
    process.environment = command.environment
    process.currentDirectoryURL = command.directory
    process.standardInput = stdin
    process.standardOutput = stdout
    process.standardError = FileHandle.standardError
    self.process = process
    self.input = stdin.fileHandleForWriting

    let (exit, exited) = AsyncStream.makeStream(of: Int32.self, bufferingPolicy: .bufferingNewest(1))
    self.exit = exit
    stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      // The end of stdout, not the exit, fails what is still waiting: replies written just before exit may be unread.
      if data.isEmpty { handle.readabilityHandler = nil; self?.fail() } else { self?.receive(data) }
    }
    process.terminationHandler = { process in
      exited.yield(process.terminationStatus)
      exited.finish()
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

  /// Closes stdin so the core finishes running calls and stops, and returns its exit status.
  @discardableResult
  public func close() async -> Int32 {
    try? writing.withLock { _ in try input.close() }
    for await status in exit { return status }
    return process.terminationStatus
  }

  private func receive(_ data: Data) {
    let lines: [Data] = state.withLock { state in
      state.buffer.append(data)
      var lines: [Data] = []
      while let newline = state.buffer.firstIndex(of: 0x0A) {
        lines.append(state.buffer[state.buffer.startIndex..<newline])
        state.buffer.removeSubrange(state.buffer.startIndex...newline)
      }
      return lines
    }
    for line in lines { dispatch(Data(line)) }
  }

  private func dispatch(_ line: Data) {
    guard let head = try? JSONDecoder().decode(Head.self, from: line) else { return }
    if let id = head.id {
      guard let reply = state.withLock({ $0.pending.removeValue(forKey: id) }) else { return }
      reply(head.ok == true ? .success(line) : .failure(CoreError(head.code ?? "invalid_reply")))
    } else if let module = head.module, let event = head.event {
      let listeners = state.withLock { Array($0.listeners.values) }
      for listener in listeners { listener.yield(RawEvent(module: module, event: event, line: line)) }
    }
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
