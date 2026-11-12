import Foundation
import WivynKit

enum CoreCommand {
  /// The core from this checkout, for development builds: Node from `WIVYN_NODE` or the repository's pinned fnm
  /// version, and the data directory inside the repository as when the core runs from a shell. Bundling Node and the
  /// core into the app is later work.
  static func development() -> Core.Command {
    let repository = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../..").standardized
    var environment = ProcessInfo.processInfo.environment
    if environment.removeValue(forKey: "WIVYN_CLEAR_PROVIDER_ENV") == "1" {
      for key in Array(environment.keys) where key.hasPrefix("WIVYN_MODEL_")
        || key.hasPrefix("WIVYN_BRAVE_")
        || key.hasPrefix("WIVYN_TAVILY_")
        || key.hasPrefix("WIVYN_EXA_")
        || key.hasPrefix("WIVYN_SEARXNG_")
      {
        environment.removeValue(forKey: key)
      }
    }
    let node = resolveNode(in: environment)
    let directory = environment["WIVYN_CWD"].map { URL(filePath: $0) } ?? repository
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
