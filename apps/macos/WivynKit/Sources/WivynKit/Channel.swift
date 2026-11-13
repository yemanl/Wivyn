import Foundation

/// The four runtime identities defined by ADR-0020. Each channel owns its own Wivyn home, SQLite data directory,
/// `UserDefaults` bundle domain and visual identity so Nightly testing never touches Stable.
public enum AppChannel: String, Sendable, CaseIterable, Equatable {
  case stable
  case nightly
  case dev
  case uitest

  public var title: String {
    switch self {
    case .stable: "Stable"
    case .nightly: "Nightly"
    case .dev: "Dev"
    case .uitest: "UITest"
    }
  }

  public var productName: String {
    switch self {
    case .stable: "Wivyn"
    case .nightly: "Wivyn Nightly"
    case .dev: "Wivyn Dev"
    case .uitest: "Wivyn UITest"
    }
  }

  /// Resolves the active channel and its effective `home` and `dataDirectory` paths.
  public static func resolve(
    bundleIdentifier: String? = Bundle.main.bundleIdentifier,
    infoDictionary: [String: Any]? = Bundle.main.infoDictionary,
    environment: [String: String] = ProcessInfo.processInfo.environment,
    userHome: String = NSHomeDirectory(),
    repositoryRoot: URL? = nil
  ) -> RuntimePaths {
    let channel = resolveChannel(
      bundleIdentifier: bundleIdentifier,
      infoDictionary: infoDictionary,
      environment: environment
    )

    let normalizedUserHome = URL(filePath: userHome).standardizedFileURL.path
    let defaultHome: URL
    let defaultData: URL

    switch channel {
    case .stable:
      defaultHome = URL(filePath: normalizedUserHome).appending(path: ".wivyn")
      defaultData = URL(filePath: normalizedUserHome).appending(path: "Library/Application Support/Wivyn")
    case .nightly:
      defaultHome = URL(filePath: normalizedUserHome).appending(path: ".wivyn-nightly")
      defaultData = URL(filePath: normalizedUserHome).appending(path: "Library/Application Support/Wivyn Nightly")
    case .dev:
      defaultHome = URL(filePath: normalizedUserHome).appending(path: ".wivyn-dev")
      if let repositoryRoot {
        defaultData = repositoryRoot.standardizedFileURL.appending(path: "data")
      } else {
        defaultData = URL(filePath: normalizedUserHome).appending(path: "Library/Application Support/Wivyn Dev")
      }
    case .uitest:
      let scratch = FileManager.default.temporaryDirectory.appending(path: "wivyn-uitest-fallback")
      defaultHome = scratch.appending(path: "home")
      defaultData = scratch.appending(path: "data")
    }

    let explicitHome = environment["WIVYN_HOME"]?.trimmingCharacters(in: .whitespacesAndNewlines)
    let explicitData = environment["WIVYN_DATA_DIRECTORY"]?.trimmingCharacters(in: .whitespacesAndNewlines)

    let homeURL = (explicitHome?.isEmpty == false ? URL(filePath: explicitHome!) : defaultHome).standardizedFileURL
    let dataURL = (explicitData?.isEmpty == false ? URL(filePath: explicitData!) : defaultData).standardizedFileURL

    return RuntimePaths(
      channel: channel,
      homeURL: homeURL,
      dataDirectoryURL: dataURL,
      displayHome: tildeShortened(homeURL.path, userHome: normalizedUserHome),
      displayDataDirectory: tildeShortened(dataURL.path, userHome: normalizedUserHome),
      version: displayVersion(channel: channel, infoDictionary: infoDictionary)
    )
  }

  /// Builds a clean environment for the Core child process, stripping ambient provider/web keys in isolated tests and
  /// injecting explicit channel paths so Core never falls back to relative `data/` or Stable's `~/.wivyn`.
  public static func sanitizedCoreEnvironment(
    base: [String: String],
    paths: RuntimePaths,
    legacyCheckoutDataURL: URL? = nil
  ) -> [String: String] {
    var env = base
    let clearSecrets = env.removeValue(forKey: "WIVYN_CLEAR_PROVIDER_ENV") == "1" || paths.channel == .uitest
    if clearSecrets {
      for key in Array(env.keys) where key == "WIVYN_WEB_API_KEY"
        || key.hasPrefix("WIVYN_MODEL_")
        || key.hasPrefix("WIVYN_BRAVE_")
        || key.hasPrefix("WIVYN_TAVILY_")
        || key.hasPrefix("WIVYN_EXA_")
        || key.hasPrefix("WIVYN_SEARXNG_")
      {
        env.removeValue(forKey: key)
      }
    }
    if paths.channel != .dev {
      env.removeValue(forKey: "NODE_OPTIONS")
      env.removeValue(forKey: "NODE_PATH")
    }

    env["WIVYN_CHANNEL"] = paths.channel.rawValue
    env["WIVYN_HOME"] = paths.homeURL.path
    env["WIVYN_DATA_DIRECTORY"] = paths.dataDirectoryURL.path

    if paths.channel == .stable,
       env["WIVYN_LEGACY_DATA_DIRECTORY"]?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false,
       let legacyCheckoutDataURL
    {
      env["WIVYN_LEGACY_DATA_DIRECTORY"] = legacyCheckoutDataURL.standardizedFileURL.path
    }
    return env
  }

  /// Composer prompt used by Settings → Skills → 让 Wivyn 写一个, always bound to the active channel's `skills` directory.
  public static func skillCreationDraft(skillsDisplayPath: String) -> String {
    "帮我写一个 Skill，放在 \(skillsDisplayPath) 里。我想让它做的事是："
  }

  public static func displayVersion(channel: AppChannel, infoDictionary: [String: Any]?) -> String {
    if let explicit = (infoDictionary?["WivynDisplayVersion"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
       !explicit.isEmpty
    {
      return explicit
    }
    let marketing = (infoDictionary?["CFBundleShortVersionString"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
    let base = (marketing?.isEmpty == false) ? marketing! : "0.1.0"
    let sha = (infoDictionary?["WivynGitSHA"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
    switch channel {
    case .stable:
      return base
    case .nightly:
      if let sha, !sha.isEmpty { return "\(base)-nightly.\(sha)" }
      return "\(base)-nightly"
    case .dev:
      if let sha, !sha.isEmpty { return "\(base)-dev.\(sha)" }
      return "\(base)-dev"
    case .uitest:
      return "\(base)-uitest"
    }
  }

  /// Merges `--args` overrides (`-wivynHome`, `-wivynDataDirectory`, `-wivynCwd`, `-wivynNode`) into `environment`
  /// exclusively for the `app.wivyn.Wivyn.uitest` bundle launched in the background by `cua-driver`.
  public static func mergingUITestArguments(
    _ arguments: [String] = CommandLine.arguments,
    into environment: [String: String],
    bundleIdentifier: String? = Bundle.main.bundleIdentifier
  ) -> [String: String] {
    guard bundleIdentifier == "app.wivyn.Wivyn.uitest" else { return environment }
    var env = environment
    env["WIVYN_ISOLATED_TEST"] = "1"
    env["WIVYN_CLEAR_PROVIDER_ENV"] = "1"
    let mapping: [String: String] = [
      "-wivynHome": "WIVYN_HOME",
      "-wivynDataDirectory": "WIVYN_DATA_DIRECTORY",
      "-wivynCwd": "WIVYN_CWD",
      "-wivynNode": "WIVYN_NODE",
    ]
    var index = 0
    while index + 1 < arguments.count {
      if let envKey = mapping[arguments[index]] {
        let value = arguments[index + 1].trimmingCharacters(in: .whitespacesAndNewlines)
        if !value.isEmpty {
          env[envKey] = value
        }
        index += 2
      } else {
        index += 1
      }
    }
    return env
  }

  private static func resolveChannel(
    bundleIdentifier: String?,
    infoDictionary: [String: Any]?,
    environment: [String: String]
  ) -> AppChannel {
    if let raw = environment["WIVYN_CHANNEL"]?.trimmingCharacters(in: .whitespacesAndNewlines),
       let explicit = AppChannel(rawValue: raw)
    {
      return explicit
    }
    if environment["WIVYN_ISOLATED_TEST"] == "1" || bundleIdentifier == "app.wivyn.Wivyn.uitest" {
      return .uitest
    }
    if let plistChannel = (infoDictionary?["WivynChannel"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
       let parsed = AppChannel(rawValue: plistChannel)
    {
      return parsed
    }
    switch bundleIdentifier {
    case "app.wivyn.Wivyn.nightly":
      return .nightly
    case "app.wivyn.Wivyn.dev":
      return .dev
    case "app.wivyn.Wivyn":
      return .stable
    default:
      return .dev
    }
  }

  private static func tildeShortened(_ path: String, userHome: String) -> String {
    if path == userHome { return "~" }
    let prefix = userHome.hasSuffix("/") ? userHome : userHome + "/"
    if path.hasPrefix(prefix) {
      return "~/" + path.dropFirst(prefix.count)
    }
    return path
  }
}

public struct RuntimePaths: Sendable, Equatable {
  public let channel: AppChannel
  public let homeURL: URL
  public let dataDirectoryURL: URL
  public let displayHome: String
  public let displayDataDirectory: String
  public let version: String

  public var skillsDisplayPath: String {
    displayHome.hasSuffix("/") ? "\(displayHome)skills" : "\(displayHome)/skills"
  }

  public init(
    channel: AppChannel,
    homeURL: URL,
    dataDirectoryURL: URL,
    displayHome: String,
    displayDataDirectory: String,
    version: String
  ) {
    self.channel = channel
    self.homeURL = homeURL
    self.dataDirectoryURL = dataDirectoryURL
    self.displayHome = displayHome
    self.displayDataDirectory = displayDataDirectory
    self.version = version
  }
}
