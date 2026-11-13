import Foundation
import WivynKit

enum CoreCommand {
  private static let devRepository = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../..").standardized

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
      repositoryRoot: devRepository
    )
  }

  /// Builds the command for the Core child process: self-contained `Contents/Resources/` payload with async bounded
  /// login-shell `PATH` recovery on `stable`/`nightly`, and checkout payload on `dev`/`uitest` (ADR-0020, WIVYN-107).
  @MainActor
  static func make() async -> Core.Command {
    let baseEnv = AppChannel.mergingUITestArguments(
      CommandLine.arguments,
      into: ProcessInfo.processInfo.environment,
      bundleIdentifier: Bundle.main.bundleIdentifier
    )
    let paths = AppChannel.resolve(
      bundleIdentifier: Bundle.main.bundleIdentifier,
      infoDictionary: Bundle.main.infoDictionary,
      environment: baseEnv,
      repositoryRoot: devRepository
    )
    let payload = AppChannel.resolveCorePayload(
      channel: paths.channel,
      resourceURL: Bundle.main.resourceURL,
      environment: baseEnv,
      repositoryRoot: devRepository
    )

    let legacyDataURL: URL? = (!payload.isBundled && FileManager.default.fileExists(atPath: devRepository.appending(path: "data").path))
      ? devRepository.appending(path: "data")
      : nil
    var environment = AppChannel.sanitizedCoreEnvironment(
      base: baseEnv,
      paths: paths,
      legacyCheckoutDataURL: legacyDataURL
    )

    if paths.channel != .uitest && baseEnv["WIVYN_ISOLATED_TEST"] != "1" {
      let login = await LoginEnvironment.resolve(
        baseEnvironment: baseEnv,
        bundledBinDirectory: payload.bundledBinDirectory
      )
      for (key, value) in login.values {
        environment[key] = value
      }
    } else if let bundledBin = payload.bundledBinDirectory {
      environment["PATH"] = LoginEnvironment.normalizedPath(
        environment["PATH"] ?? LoginEnvironment.fallbackPath,
        bundledBinDirectory: bundledBin
      )
    }

    let directory: URL
    if let explicitCwd = baseEnv["WIVYN_CWD"], !explicitCwd.isEmpty {
      directory = URL(filePath: explicitCwd)
    } else if paths.channel == .dev && !payload.isBundled {
      directory = devRepository
    } else {
      try? FileManager.default.createDirectory(
        at: paths.dataDirectoryURL,
        withIntermediateDirectories: true,
        attributes: [.posixPermissions: 0o700]
      )
      directory = paths.dataDirectoryURL
    }

    return Core.Command(
      executable: payload.nodeExecutable,
      arguments: [payload.coreEntry.path],
      environment: environment,
      directory: directory
    )
  }
}
