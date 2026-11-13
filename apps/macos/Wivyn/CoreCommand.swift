import Foundation
import WivynKit

enum CoreCommand {
  private static let repository = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../..").standardized

  static func runtimePaths() -> RuntimePaths {
    var env = AppChannel.mergingUITestArguments(
      CommandLine.arguments,
      into: ProcessInfo.processInfo.environment,
      bundleIdentifier: Bundle.main.bundleIdentifier
    )
    // Allow `-channel stable|nightly|dev` in sample mode (`-design YES`) so channel UI can be previewed cleanly.
    if UserDefaults.standard.bool(forKey: "design"),
       let preview = UserDefaults.standard.string(forKey: "channel"),
       !preview.isEmpty
    {
      env["WIVYN_CHANNEL"] = preview
    }
    return AppChannel.resolve(
      bundleIdentifier: Bundle.main.bundleIdentifier,
      infoDictionary: Bundle.main.infoDictionary,
      environment: env,
      repositoryRoot: repository
    )
  }

  /// Launches the core under the active channel's isolated `home` and `dataDirectory` (ADR-0020).
  /// Bundling Node and the core inside `.app/Contents/Resources/` lands in WIVYN-107.
  static func development() -> Core.Command {
    let baseEnv = AppChannel.mergingUITestArguments(
      CommandLine.arguments,
      into: ProcessInfo.processInfo.environment,
      bundleIdentifier: Bundle.main.bundleIdentifier
    )
    let paths = AppChannel.resolve(
      bundleIdentifier: Bundle.main.bundleIdentifier,
      infoDictionary: Bundle.main.infoDictionary,
      environment: baseEnv,
      repositoryRoot: repository
    )
    let legacyDataURL: URL? = FileManager.default.fileExists(atPath: repository.appending(path: "data").path)
      ? repository.appending(path: "data")
      : nil
    let environment = AppChannel.sanitizedCoreEnvironment(
      base: baseEnv,
      paths: paths,
      legacyCheckoutDataURL: legacyDataURL
    )
    let node = resolveNode(in: environment)
    let directory: URL
    if let explicitCwd = baseEnv["WIVYN_CWD"], !explicitCwd.isEmpty {
      directory = URL(filePath: explicitCwd)
    } else if paths.channel == .dev {
      directory = repository
    } else {
      try? FileManager.default.createDirectory(
        at: paths.dataDirectoryURL,
        withIntermediateDirectories: true,
        attributes: [.posixPermissions: 0o700]
      )
      directory = paths.dataDirectoryURL
    }
    return Core.Command(
      executable: URL(filePath: node),
      arguments: [repository.appending(path: "apps/core/dist/main.js").path],
      environment: environment,
      directory: directory
    )
  }

  private static func resolveNode(in environment: [String: String]) -> String {
    if let explicit = environment["WIVYN_NODE"], !explicit.isEmpty {
      return explicit
    }
    let pinnedFnm = NSHomeDirectory() + "/.local/share/fnm/node-versions/v22.22.3/installation/bin/node"
    if FileManager.default.isExecutableFile(atPath: pinnedFnm) {
      return pinnedFnm
    }
    let pathDirs = (environment["PATH"] ?? "").split(separator: ":").map(String.init)
      + ["/opt/homebrew/bin", "/usr/local/bin"]
    for dir in pathDirs where !dir.isEmpty {
      let candidate = URL(filePath: dir).appending(path: "node").path
      if FileManager.default.isExecutableFile(atPath: candidate) {
        return candidate
      }
    }
    return pinnedFnm
  }
}
