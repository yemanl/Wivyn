// swift-tools-version: 6.2
import PackageDescription

// The app's testable half: the protocol types generated from packages/protocol and the connection to the core.
let package = Package(
  name: "WivynKit",
  platforms: [.macOS("27.0")],
  products: [.library(name: "WivynKit", targets: ["WivynKit"])],
  targets: [
    .target(name: "WivynKit"),
    .testTarget(name: "WivynKitTests", dependencies: ["WivynKit"]),
  ]
)
