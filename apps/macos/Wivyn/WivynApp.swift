import AppKit
import SwiftUI

@main
struct WivynApp: App {
  @NSApplicationDelegateAdaptor(AppLifecycleDelegate.self) private var appDelegate
  @State private var session = Session()
  @AppStorage(Appearance.key) private var appearance = Appearance.system

  var body: some Scene {
    WindowGroup(session.runtimePaths.channel.productName, id: "main") {
      ContentView()
        .environment(session)
        .task { await session.start() }
        // `-look` only decides how the app opens; the owner's choice in Settings still applies after that.
        .onAppear {
          appDelegate.session = session
          session.attachDesktop()
          (UserDefaults.standard.string(forKey: "look").flatMap(Appearance.init(rawValue:)) ?? appearance).apply()
        }
        .onChange(of: appearance) { appearance.apply() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
          session.clearActiveFinished()
        }
        #if DEBUG
        .task { await Snapshot.takeIfAsked() }
        #endif
    }
    .windowStyle(.hiddenTitleBar)
    .defaultSize(width: 1180, height: 780)
    .commands {
      // One window, one Wivyn: ⌘N starts a conversation rather than a window.
      CommandGroup(replacing: .newItem) {
        Button("新对话") { session.newConversation() }.keyboardShortcut("n")
      }
      // Settings are a page of the one window, not a window of their own.
      CommandGroup(replacing: .appSettings) {
        Button("设置…") { session.openSettings() }.keyboardShortcut(",")
      }
      CommandGroup(after: .textEditing) {
        Button("搜索对话") { session.searching = true }.keyboardShortcut("k")
      }
      CommandGroup(before: .sidebar) {
        Button("日程") { session.openSchedule() }.keyboardShortcut("t", modifiers: [.command, .shift])
        Button("心智") { session.openMind() }.keyboardShortcut("m", modifiers: [.command, .shift])
      }
      CommandGroup(replacing: .sidebar) {
        Button(session.sidebarDocked ? "收起侧栏" : "展开侧栏") {
          session.sidebarDocked.toggle()
        }
        .keyboardShortcut("b", modifiers: .command)
      }
    }

    MenuBarExtra(isInserted: $session.menuBarEnabled) {
      MenuBarView()
        .environment(session)
    } label: {
      MenuBarLabel(
        attention: session.hasMenuBarAttention,
        working: session.isWorkingAnything,
        quiet: session.quietHours.isQuiet()
      )
    }
    .menuBarExtraStyle(.window)
  }
}

@MainActor
final class AppLifecycleDelegate: NSObject, NSApplicationDelegate {
  weak var session: Session?
  private var shuttingDown = false

  /// Before launch finishes, so a notification click that launched Wivyn reaches the center's delegate.
  func applicationWillFinishLaunching(_ notification: Notification) {
    ScrollActivity.ensureInstalled()
    let saved = UserDefaults.standard.string(forKey: Appearance.key).flatMap(Appearance.init(rawValue:)) ?? .system
    (UserDefaults.standard.string(forKey: "look").flatMap(Appearance.init(rawValue:)) ?? saved).apply()
    (Session.notifier as? SystemNotificationBackend)?.install()
  }

  /// Closing the window leaves Wivyn and its core running; the Dock, the shortcut or a notification brings it back.
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard !shuttingDown, let session, !session.design else { return .terminateNow }
    shuttingDown = true
    Task { @MainActor in
      await session.shutdown()
      sender.reply(toApplicationShouldTerminate: true)
    }
    return .terminateLater
  }
}

/// The theme the owner picked in Settings. `-look light|dark` on the command line opens the app in that theme for design review.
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
  /// the system appearance once set.
  @MainActor func apply() {
    let target: NSAppearance? = switch self {
    case .system: nil
    case .light: NSAppearance(named: .aqua)
    case .dark: NSAppearance(named: .darkAqua)
    }
    NSApplication.shared.appearance = target
    // Propagate synchronously to open windows so AppKit and nested NSHostingControllers flip
    // in the same frame as SwiftUI's selection highlight with no multi-frame white flash.
    for window in NSApplication.shared.windows {
      window.appearance = target
    }
  }
}

#if DEBUG
/// `-snapshot <name> [-after <seconds>]` writes the window as `<name>.png` in the app's temporary folder, prints the
/// path and quits: a design review that needs no screen.
@MainActor enum Snapshot {
  static func takeIfAsked() async {
    guard let name = UserDefaults.standard.string(forKey: "snapshot") else { return }
    let after = UserDefaults.standard.double(forKey: "after")
    try? await Task.sleep(for: .seconds(after > 0 ? after : 2))
    let file = FileManager.default.temporaryDirectory.appending(path: "\(name).png")
    // The layer tree is drawn rather than the views: `cacheDisplay` leaves out what SwiftUI keeps in layers of its own.
    if let view = NSApplication.shared.windows.first(where: { $0.contentView != nil })?.contentView?.superview, let layer = view.layer,
      let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2), pixelsHigh: Int(view.bounds.height * 2),
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
      let context = NSGraphicsContext(bitmapImageRep: bitmap)?.cgContext {
      context.scaleBy(x: 2, y: 2)
      if !layer.isGeometryFlipped && view.isFlipped { context.translateBy(x: 0, y: view.bounds.height); context.scaleBy(x: 1, y: -1) }
      layer.render(in: context)
      try? bitmap.representation(using: .png, properties: [:])?.write(to: file)
      print(file.path)
    }
    exit(0)
  }
}
#endif
