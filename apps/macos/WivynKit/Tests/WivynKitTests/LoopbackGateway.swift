import Darwin
import Foundation
import Synchronization
import WivynKit

/// A deterministic loopback HTTP/1.1 OpenAI-compatible SSE fixture server on `127.0.0.1` using POSIX sockets,
/// with zero external dependencies. Used by `WivynKitTests` to drive the real `apps/core` runtime offline.
final class LoopbackGateway: Sendable {
  enum TurnReply: Sendable {
    /// Streams chunks with an optional pause between chunks.
    case chunks([String], delayMs: UInt64 = 0)
    /// Streams initial partial text, then holds the connection open until the client aborts (for `conversations.cancel`).
    case hangAfter(partialText: String)
    /// Returns an HTTP error status so the provider fails deterministically.
    case httpError(status: Int, body: String = #"{"error":{"message":"upstream failed"}}"#)
  }

  struct RecordedRequest: Sendable {
    let path: String
    let rawBody: Data
    let json: JSONValue?
    let hasTools: Bool
  }

  private struct State {
    var closed = false
    var scriptedReplies: [TurnReply] = []
    var dynamicHandler: (@Sendable (RecordedRequest, Int) -> TurnReply)?
    var modelsPayload: String = #"{"object":"list","data":[{"id":"offline","object":"model"}]}"#
    var chatTurnIndex = 0
    var requests: [RecordedRequest] = []
    var clientSockets: Set<Int32> = []
  }

  let port: UInt16
  private let listenFD: Int32
  private let state = Mutex(State())

  init(
    replies: [TurnReply] = [],
    modelsPayload: String = #"{"object":"list","data":[{"id":"offline","object":"model"}]}"#,
    handler: (@Sendable (RecordedRequest, Int) -> TurnReply)? = nil
  ) throws {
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
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
    guard bindResult == 0, Darwin.listen(fd, 32) == 0 else {
      Darwin.close(fd)
      throw POSIXError(.EADDRINUSE)
    }

    var bound = sockaddr_in()
    var len = socklen_t(MemoryLayout<sockaddr_in>.size)
    _ = withUnsafeMutablePointer(to: &bound) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &len) }
    }

    self.listenFD = fd
    self.port = UInt16(bigEndian: bound.sin_port)
    state.withLock {
      $0.scriptedReplies = replies
      $0.modelsPayload = modelsPayload
      $0.dynamicHandler = handler
    }

    Thread.detached { [weak self] in
      self?.acceptLoop()
    }
  }

  var baseUrl: String { "http://127.0.0.1:\(port)/v1" }

  func enqueue(_ replies: TurnReply...) {
    state.withLock { $0.scriptedReplies.append(contentsOf: replies) }
  }

  func recordedChatRequests() -> [RecordedRequest] {
    state.withLock { $0.requests.filter(\.hasTools) }
  }

  func allRequests() -> [RecordedRequest] {
    state.withLock { $0.requests }
  }

  func close() {
    let sockets: [Int32] = state.withLock {
      guard !$0.closed else { return [] }
      $0.closed = true
      let clients = Array($0.clientSockets)
      $0.clientSockets.removeAll()
      return clients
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
      Thread.detached { [weak self] in
        self?.handleClient(client)
      }
    }
  }

  private func handleClient(_ fd: Int32) {
    defer {
      _ = state.withLock { $0.clientSockets.remove(fd) }
      Darwin.close(fd)
    }
    guard let (method, path, body) = readHTTPRequest(fd: fd) else { return }

    if method == "GET", path.hasSuffix("/models") {
      let payload = state.withLock { $0.modelsPayload }
      writeAll(fd: fd, string: "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(payload.utf8.count)\r\nConnection: close\r\n\r\n\(payload)")
      return
    }

    let parsed = (String(data: body, encoding: .utf8)).flatMap(JSONValue.init(parsing:))
    let hasTools: Bool = if let tools = parsed?["tools"]?.array { !tools.isEmpty } else { false }
    let recorded = RecordedRequest(path: path, rawBody: body, json: parsed, hasTools: hasTools)

    let reply: TurnReply = state.withLock { state in
      state.requests.append(recorded)
      // Background helper calls (`title` naming, `models.test`) carry no agent tools.
      guard hasTools else {
        return .chunks([Self.sseText("测试标题"), Self.sseFinish("stop"), Self.sseDone])
      }
      let index = state.chatTurnIndex
      state.chatTurnIndex += 1
      if !state.scriptedReplies.isEmpty {
        return state.scriptedReplies.removeFirst()
      }
      if let handler = state.dynamicHandler {
        return handler(recorded, index)
      }
      return .chunks([Self.sseText("默认回复"), Self.sseFinish("stop"), Self.sseDone])
    }

    switch reply {
    case .httpError(let status, let errBody):
      writeAll(
        fd: fd,
        string: "HTTP/1.1 \(status) Error\r\nContent-Type: application/json\r\nContent-Length: \(errBody.utf8.count)\r\nConnection: close\r\n\r\n\(errBody)"
      )
    case .chunks(let chunks, let delayMs):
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
      // Hold stream open until client cancels or gateway closes.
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

  // MARK: OpenAI SSE helpers

  static let sseDone = "data: [DONE]\n\n"

  static func sseText(_ content: String, role: Bool = true) -> String {
    let escaped = String(decoding: (try? JSONEncoder().encode(content)) ?? Data("\"\"".utf8), as: UTF8.self)
    let delta = role ? #"{"role":"assistant","content":\#(escaped)}"# : #"{"content":\#(escaped)}"#
    return #"data: {"id":"offline","object":"chat.completion.chunk","created":1,"model":"offline","choices":[{"index":0,"delta":\#(delta),"finish_reason":null}]}"# + "\n\n"
  }

  static func sseReasoning(_ reasoning: String) -> String {
    let escaped = String(decoding: (try? JSONEncoder().encode(reasoning)) ?? Data("\"\"".utf8), as: UTF8.self)
    return #"data: {"id":"offline","object":"chat.completion.chunk","created":1,"model":"offline","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":\#(escaped)},"finish_reason":null}]}"# + "\n\n"
  }

  static func sseToolCall(id: String, name: String, argumentsJSON: String) -> [String] {
    let escapedArgs = String(decoding: (try? JSONEncoder().encode(argumentsJSON)) ?? Data("\"{}\"".utf8), as: UTF8.self)
    let call = #"data: {"id":"offline","object":"chat.completion.chunk","created":1,"model":"offline","choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"\#(id)","type":"function","function":{"name":"\#(name)","arguments":\#(escapedArgs)}}]},"finish_reason":null}]}"# + "\n\n"
    return [call, sseFinish("tool_calls"), sseDone]
  }

  static func sseFinish(_ reason: String) -> String {
    #"data: {"id":"offline","object":"chat.completion.chunk","created":1,"model":"offline","choices":[{"index":0,"delta":{},"finish_reason":"\#(reason)"}]}"# + "\n\n"
  }

  static func streamedAnswer(_ parts: String..., delayMs: UInt64 = 0) -> TurnReply {
    var chunks = parts.enumerated().map { index, part in sseText(part, role: index == 0) }
    chunks.append(sseFinish("stop"))
    chunks.append(sseDone)
    return .chunks(chunks, delayMs: delayMs)
  }
}

private extension Thread {
  static func detached(_ block: @escaping @Sendable () -> Void) {
    let thread = Thread { block() }
    thread.qualityOfService = .userInitiated
    thread.start()
  }
}
