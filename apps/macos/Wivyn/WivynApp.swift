import SwiftUI

@main
struct WivynApp: App {
  @State private var session = Session()

  var body: some Scene {
    WindowGroup("Wivyn") {
      ContentView()
        .environment(session)
        .task { await session.start() }
    }
    .defaultSize(width: 1180, height: 780)
  }
}
