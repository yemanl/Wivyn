import AppKit
import SwiftUI

@main
struct WivynApp: App {
  @State private var session = Session()
  @AppStorage(Appearance.key) private var appearance = Appearance.system

  var body: some Scene {
    WindowGroup("Wivyn") {
      ContentView()
        .environment(session)
        .task { await session.start() }
        .onChange(of: appearance, initial: true) { appearance.apply() }
    }
    .windowToolbarStyle(.unifiedCompact)
    .defaultSize(width: 1180, height: 780)

    Settings {
      SettingsView()
    }
  }
}

/// The theme the owner picked in Settings. `-appearance light|dark` on the command line overrides it for design review.
enum Appearance: String, CaseIterable, Identifiable {
  case system, light, dark
  static let key = "appearance"
  var id: Self { self }

  var title: String {
    switch self {
    case .system: "跟随系统"
    case .light: "亮色"
    case .dark: "暗色"
    }
  }

  /// Set on the application rather than through SwiftUI's preferred colour scheme, which does not return a window to
  /// the system appearance once set, and would miss the Settings window.
  func apply() {
    NSApplication.shared.appearance = switch self {
    case .system: nil
    case .light: NSAppearance(named: .aqua)
    case .dark: NSAppearance(named: .darkAqua)
    }
  }
}
