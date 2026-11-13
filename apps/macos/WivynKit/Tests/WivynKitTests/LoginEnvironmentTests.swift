import Darwin
import Foundation
import Testing
import WivynKit

@Test func loginEnvironmentExtractsWhitelistedPathAndIgnoresNoiseAndSecrets() async throws {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-login-env-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }

  // A fake shell accepting `-ilc <cmd>` that prints noisy banners, exports ambient secrets/channel overrides, and runs `<cmd>`.
  let fakeShell = root.appending(path: "noisy-shell.sh")
  let script = """
  #!/bin/sh
  printf '\\033[35mWelcome to noisy zprofile\\033[0m\\n'
  printf 'OPENAI_API_KEY=sk-should-never-leak\\n'
  printf 'WIVYN_HOME=/Users/evil/.wivyn\\n'
  export PATH="/Users/tester/.local/bin:/opt/custom-tools/bin:$PATH"
  export OPENAI_API_KEY="sk-should-never-leak"
  export WIVYN_HOME="/Users/evil/.wivyn"
  export NODE_OPTIONS="--inspect"
  export LANG="zh_CN.UTF-8"
  shift 1
  exec /bin/sh -c "$1"
  """
  try script.write(to: fakeShell, atomically: true, encoding: .utf8)
  try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: fakeShell.path)

  let bundledBin = root.appending(path: "Resources/bin")
  let resolved = await LoginEnvironment.resolve(
    shell: fakeShell.path,
    baseEnvironment: ["PATH": "/usr/bin:/bin"],
    bundledBinDirectory: bundledBin,
    timeout: .seconds(2)
  )

  #expect(resolved.usedFallback == false)
  #expect(resolved.values["OPENAI_API_KEY"] == nil)
  #expect(resolved.values["WIVYN_HOME"] == nil)
  #expect(resolved.values["NODE_OPTIONS"] == nil)
  #expect(resolved.values["LANG"] == "zh_CN.UTF-8")

  let pathEntries = (resolved.values["PATH"] ?? "").split(separator: ":").map(String.init)
  #expect(pathEntries.first == bundledBin.standardizedFileURL.path)
  #expect(pathEntries.contains("/Users/tester/.local/bin"))
  #expect(pathEntries.contains("/opt/custom-tools/bin"))
  #expect(pathEntries.contains("/opt/homebrew/bin"))
}

@Test func loginEnvironmentKillsHangingShellGroupAndFallsBackCleanly() async throws {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-hang-shell-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }

  let bgPidFile = root.appending(path: "bg.pid")
  let hangingShell = root.appending(path: "hang-shell.sh")
  let script = """
  #!/bin/sh
  sleep 60 &
  echo $! > "\(bgPidFile.path)"
  sleep 60
  """
  try script.write(to: hangingShell, atomically: true, encoding: .utf8)
  try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: hangingShell.path)

  let start = Date()
  let resolved = await LoginEnvironment.resolve(
    shell: hangingShell.path,
    baseEnvironment: ["PATH": "/usr/bin:/bin"],
    timeout: .milliseconds(250)
  )
  let elapsed = Date().timeIntervalSince(start)
  #expect(elapsed < 2.0)
  #expect(resolved.usedFallback == true)
  #expect((resolved.values["PATH"] ?? "").contains("/opt/homebrew/bin"))

  if let pidText = try? String(contentsOf: bgPidFile, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
     let bgPid = Int32(pidText)
  {
    try? await Task.sleep(for: .milliseconds(100))
    let alive = Darwin.kill(bgPid, 0) == 0
    if alive { _ = Darwin.kill(bgPid, SIGKILL) }
    #expect(alive == false)
  }
}

@Test func resolveCorePayloadBindsBundledNodeAndMainForReleaseChannels() throws {
  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-payload-\(UUID().uuidString)")
  let resources = root.appending(path: "Contents/Resources")
  let bin = resources.appending(path: "bin")
  let coreDist = resources.appending(path: "core/dist")
  try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
  try FileManager.default.createDirectory(at: coreDist, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }

  let node = bin.appending(path: "node")
  let mainJs = coreDist.appending(path: "main.js")
  try "#!/bin/sh\nexit 0\n".write(to: node, atomically: true, encoding: .utf8)
  try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: node.path)
  try "// bundled main\n".write(to: mainJs, atomically: true, encoding: .utf8)

  let nightlyPayload = AppChannel.resolveCorePayload(
    channel: .nightly,
    resourceURL: resources,
    environment: ["WIVYN_NODE": "/usr/local/bin/ignored-in-bundled"],
    userHome: "/Users/tester",
    repositoryRoot: URL(filePath: "/Users/tester/Developer/Wivyn")
  )
  #expect(nightlyPayload.isBundled == true)
  #expect(nightlyPayload.nodeExecutable.path == node.standardizedFileURL.path)
  #expect(nightlyPayload.coreEntry.path == mainJs.standardizedFileURL.path)
  #expect(nightlyPayload.bundledBinDirectory?.path == bin.standardizedFileURL.path)

  // Even if Resources is empty, Stable/Nightly never silently fall back to checkout unless WIVYN_ALLOW_UNBUNDLED_DEV=1.
  let emptyResources = root.appending(path: "EmptyResources")
  try FileManager.default.createDirectory(at: emptyResources, withIntermediateDirectories: true)
  let unbundledStable = AppChannel.resolveCorePayload(
    channel: .stable,
    resourceURL: emptyResources,
    environment: [:],
    userHome: "/Users/tester",
    repositoryRoot: URL(filePath: "/Users/tester/Developer/Wivyn")
  )
  #expect(unbundledStable.isBundled == true)
  #expect(unbundledStable.coreEntry.path == emptyResources.appending(path: "core/dist/main.js").standardizedFileURL.path)
}
