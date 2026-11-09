import Foundation
import WivynKit

enum CoreCommand {
  /// The core from this checkout, for development builds: Node from `WIVYN_NODE` or the repository's pinned fnm
  /// version, and the data directory inside the repository as when the core runs from a shell. Bundling Node and the
  /// core into the app is later work.
  static func development() -> Core.Command {
    let repository = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../..").standardized
    let environment = ProcessInfo.processInfo.environment
    let node = environment["WIVYN_NODE"] ?? NSHomeDirectory() + "/.local/share/fnm/node-versions/v22.22.3/installation/bin/node"
    return Core.Command(
      executable: URL(filePath: node),
      arguments: [repository.appending(path: "apps/core/dist/main.js").path],
      environment: environment,
      directory: repository
    )
  }
}
