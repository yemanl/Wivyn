import SwiftUI

@main
struct WivynApp: App {
  @State private var session = Session()

  var body: some Scene {
    WindowGroup("Wivyn") {
      ContentView()
        .environment(session)
        // `-appearance light|dark` pins a theme for design review; otherwise the window follows the system.
        .preferredColorScheme(UserDefaults.standard.string(forKey: "appearance").map { $0 == "dark" ? .dark : .light })
        .task { await session.start() }
    }
    .windowToolbarStyle(.unifiedCompact)
    .defaultSize(width: 1180, height: 780)
  }
}
