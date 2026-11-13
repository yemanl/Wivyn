import Darwin
import Foundation

/// Recovers a narrow whitelist of developer environment variables (`PATH`, `SSH_AUTH_SOCK`, locale) from the owner's
/// login shell when a packaged `.app` is launched by macOS LaunchServices (Finder, Dock, Spotlight) with minimal PATH.
///
/// Safety invariants (ADR-0020, WIVYN-107):
/// - Runs asynchronously in its own process group (`POSIX_SPAWN_SETPGROUP`) with stdin bound to `/dev/null` so an
///   interactive `.zshrc` waiting on terminal input cannot block startup.
/// - Caps captured stdout bytes (`maxBytes`) and wall-clock time (`timeout`); on timeout kills the entire probe process
///   group (`kill(-pgid, SIGKILL)`) and falls back to deterministic paths.
/// - Extracts values strictly between random per-call framing markers, accepting only whitelisted keys (`PATH`,
///   `SSH_AUTH_SOCK`, `LANG`, `LC_ALL`) free of control characters; never imports ambient API keys, `NODE_OPTIONS`,
///   `NODE_PATH`, or `WIVYN_*` channel overrides, and never writes to Core's stdio.
public enum LoginEnvironment {
  public static let fallbackPath = "/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
  private static let allowedKeys: Set<String> = ["PATH", "SSH_AUTH_SOCK", "LANG", "LC_ALL"]

  public struct Result: Sendable, Equatable {
    public let values: [String: String]
    public let usedFallback: Bool

    public init(values: [String: String], usedFallback: Bool) {
      self.values = values
      self.usedFallback = usedFallback
    }
  }

  public static func resolve(
    shell: String? = nil,
    baseEnvironment: [String: String] = ProcessInfo.processInfo.environment,
    bundledBinDirectory: URL? = nil,
    timeout: Duration = .milliseconds(2500),
    maxBytes: Int = 65_536
  ) async -> Result {
    let resolvedShell = validExecutableShell(explicit: shell, environment: baseEnvironment)
    let token = UUID().uuidString.replacingOccurrences(of: "-", with: "")
    let startMarker = "__WIVYN_ENV_START_\(token)__"
    let endMarker = "__WIVYN_ENV_END_\(token)__"

    let probeResult = await Task.detached(priority: .userInitiated) {
      runFramedShellProbe(
        shell: resolvedShell,
        startMarker: startMarker,
        endMarker: endMarker,
        userHome: NSHomeDirectory(),
        timeout: timeout,
        maxBytes: maxBytes
      )
    }.value

    var extracted = probeResult ?? [:]
    let usedFallback = (probeResult == nil) || (extracted["PATH"]?.isEmpty != false)
    let rawPath = extracted["PATH"] ?? baseEnvironment["PATH"] ?? fallbackPath
    extracted["PATH"] = normalizedPath(rawPath, bundledBinDirectory: bundledBinDirectory)
    return Result(values: extracted, usedFallback: usedFallback)
  }

  /// Parses framed stdout emitted between `startMarker` and `endMarker` (exposed for deterministic unit tests).
  public static func parseFramedOutput(
    _ output: String,
    startMarker: String,
    endMarker: String
  ) -> [String: String]? {
    guard let startRange = output.range(of: startMarker),
          let endRange = output.range(of: endMarker, range: startRange.upperBound..<output.endIndex)
    else {
      return nil
    }
    let slice = output[startRange.upperBound..<endRange.lowerBound]
    var parsed: [String: String] = [:]
    for rawLine in slice.split(whereSeparator: \.isNewline) {
      guard let eq = rawLine.firstIndex(of: "=") else { continue }
      let key = String(rawLine[..<eq])
      guard allowedKeys.contains(key) else { continue }
      let value = sanitizeValue(String(rawLine[rawLine.index(after: eq)...]))
      if !value.isEmpty {
        parsed[key] = value
      }
    }
    return parsed
  }

  public static func normalizedPath(_ rawPath: String, bundledBinDirectory: URL? = nil) -> String {
    var seen = Set<String>()
    var entries: [String] = []

    func appendDir(_ candidate: String) {
      let trimmed = sanitizeValue(candidate).trimmingCharacters(in: .whitespacesAndNewlines)
      guard trimmed.hasPrefix("/"), !trimmed.contains("\0"), !seen.contains(trimmed) else { return }
      seen.insert(trimmed)
      entries.append(trimmed)
    }

    if let bundledBinDirectory {
      appendDir(bundledBinDirectory.standardizedFileURL.path)
    }
    for segment in rawPath.split(separator: ":").map(String.init) {
      appendDir(segment)
    }
    for segment in fallbackPath.split(separator: ":").map(String.init) {
      appendDir(segment)
    }
    return entries.joined(separator: ":")
  }

  private static func sanitizeValue(_ raw: String) -> String {
    String(raw.unicodeScalars.filter { scalar in
      scalar.value >= 0x20 && scalar.value != 0x7F
    })
  }

  private static func validExecutableShell(explicit: String?, environment: [String: String]) -> String {
    for candidate in [explicit, environment["SHELL"], "/bin/zsh", "/bin/bash", "/bin/sh"] {
      guard let path = candidate?.trimmingCharacters(in: .whitespacesAndNewlines),
            path.hasPrefix("/"),
            FileManager.default.isExecutableFile(atPath: path)
      else { continue }
      return path
    }
    return "/bin/sh"
  }

  private static func runFramedShellProbe(
    shell: String,
    startMarker: String,
    endMarker: String,
    userHome: String,
    timeout: Duration,
    maxBytes: Int
  ) -> [String: String]? {
    let command = "printf '%s\\n' '\(startMarker)'; "
      + "printf 'PATH=%s\\n' \"$PATH\"; "
      + "printf 'SSH_AUTH_SOCK=%s\\n' \"$SSH_AUTH_SOCK\"; "
      + "printf 'LANG=%s\\n' \"$LANG\"; "
      + "printf 'LC_ALL=%s\\n' \"$LC_ALL\"; "
      + "printf '%s\\n' '\(endMarker)'"

    var pipeFds: [Int32] = [0, 0]
    guard pipe(&pipeFds) == 0 else { return nil }
    let readFd = pipeFds[0]
    let writeFd = pipeFds[1]

    var fileActions: posix_spawn_file_actions_t?
    posix_spawn_file_actions_init(&fileActions)
    defer { posix_spawn_file_actions_destroy(&fileActions) }
    posix_spawn_file_actions_addopen(&fileActions, STDIN_FILENO, "/dev/null", O_RDONLY, 0)
    posix_spawn_file_actions_addopen(&fileActions, STDERR_FILENO, "/dev/null", O_WRONLY, 0)
    posix_spawn_file_actions_adddup2(&fileActions, writeFd, STDOUT_FILENO)
    posix_spawn_file_actions_addclose(&fileActions, readFd)
    posix_spawn_file_actions_addclose(&fileActions, writeFd)

    var attr: posix_spawnattr_t?
    posix_spawnattr_init(&attr)
    defer { posix_spawnattr_destroy(&attr) }
    posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETPGROUP))
    posix_spawnattr_setpgroup(&attr, 0)

    let argvStrings = [shell, "-ilc", command]
    let envStrings = [
      "HOME=\(userHome)",
      "USER=\(NSUserName())",
      "LOGNAME=\(NSUserName())",
      "PATH=\(fallbackPath)",
      "TERM=dumb",
    ]

    let cArgs = argvStrings.map { strdup($0) } + [nil]
    let cEnv = envStrings.map { strdup($0) } + [nil]
    defer {
      for ptr in cArgs where ptr != nil { free(ptr) }
      for ptr in cEnv where ptr != nil { free(ptr) }
    }

    var childPid: pid_t = 0
    let spawnRc = shell.withCString { shellPtr in
      cArgs.withUnsafeBufferPointer { argsBuf in
        cEnv.withUnsafeBufferPointer { envBuf in
          posix_spawn(&childPid, shellPtr, &fileActions, &attr, argsBuf.baseAddress, envBuf.baseAddress)
        }
      }
    }
    close(writeFd)
    guard spawnRc == 0, childPid > 0 else {
      close(readFd)
      return nil
    }

    let flags = fcntl(readFd, F_GETFL)
    _ = fcntl(readFd, F_SETFL, flags | O_NONBLOCK)

    let components = timeout.components
    let timeoutSeconds = Double(components.seconds) + Double(components.attoseconds) / 1e18
    let deadline = Date().addingTimeInterval(max(0.05, timeoutSeconds))

    var buffer = Data()
    var chunk = [UInt8](repeating: 0, count: 4096)
    var exited = false
    var exitStatus: Int32 = 0
    var overflowed = false

    while Date() < deadline {
      while true {
        let n = Darwin.read(readFd, &chunk, chunk.count)
        if n > 0 {
          let remaining = maxBytes - buffer.count
          if remaining > 0 {
            buffer.append(contentsOf: chunk.prefix(min(n, remaining)))
          }
          if n > remaining {
            overflowed = true
            break
          }
        } else {
          break
        }
      }
      if overflowed { break }

      let waited = waitpid(childPid, &exitStatus, WNOHANG)
      if waited == childPid {
        exited = true
        // Drain any remaining bytes on the pipe after child exit.
        while buffer.count < maxBytes {
          let n = Darwin.read(readFd, &chunk, min(chunk.count, maxBytes - buffer.count))
          if n > 0 { buffer.append(contentsOf: chunk.prefix(n)) } else { break }
        }
        break
      }
      usleep(15_000)
    }

    close(readFd)

    if !exited {
      _ = kill(-childPid, SIGKILL)
      _ = kill(childPid, SIGKILL)
      var reapStatus: Int32 = 0
      _ = waitpid(childPid, &reapStatus, 0)
      return nil
    }

    // Also terminate any lingering background jobs in the probe's process group.
    _ = kill(-childPid, SIGKILL)

    let exitedNormally = (exitStatus & 0x7F) == 0
    guard exitedNormally, !overflowed else { return nil }
    let output = String(decoding: buffer, as: UTF8.self)
    return parseFramedOutput(output, startMarker: startMarker, endMarker: endMarker)
  }
}
