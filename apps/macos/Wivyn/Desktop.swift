import AppKit
import Carbon.HIToolbox
import SwiftUI
import UserNotifications
import WivynKit

// What makes Wivyn live on the desktop: system notifications, a global shortcut and a window that comes back where it
// was. All of it is the system's own frameworks.

// MARK: Notifications

/// Whether the system lets Wivyn notify: not asked yet, allowed, turned off in System Settings, or never (tests and
/// sample data, which must not meet the system's prompt).
enum NotificationAccess { case undetermined, allowed, denied, unavailable }

struct NotificationTarget: Sendable {
  var conversationId: ConversationId?
  var reminderId: MindId?
}

@MainActor protocol NotificationBackend: AnyObject {
  /// Opens a conversation or reminder target from a notification the owner clicked.
  var onOpen: ((NotificationTarget) -> Void)? { get set }
  func access() async -> NotificationAccess
  func post(id: String, title: String, body: String, conversationId: ConversationId?, reminderId: MindId?)
}

/// For `UITest` and `-design YES`: chosen before anything touches `UNUserNotificationCenter`, so no authorization
/// prompt ever blocks automation and an unsigned test host never meets the notification service.
@MainActor final class NoOpNotificationBackend: NotificationBackend {
  var onOpen: ((NotificationTarget) -> Void)?
  func access() async -> NotificationAccess { .unavailable }
  func post(id: String, title: String, body: String, conversationId: ConversationId?, reminderId: MindId?) {}
}

/// The system's notification center. Authorization is asked once, the first time something is worth a notification.
@MainActor final class SystemNotificationBackend: NSObject, NotificationBackend, UNUserNotificationCenterDelegate {
  var onOpen: ((NotificationTarget) -> Void)? {
    didSet { if let onOpen, let pending { self.pending = nil; onOpen(pending) } }
  }
  /// A click that arrived before the session was ready for it, such as the one that launched Wivyn.
  private var pending: NotificationTarget?
  private lazy var center: UNUserNotificationCenter = {
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    return center
  }()

  /// Set as the center's delegate at launch, so a click that launched the app still opens its conversation.
  func install() { _ = center }

  func access() async -> NotificationAccess {
    switch await center.notificationSettings().authorizationStatus {
    case .authorized, .provisional, .ephemeral: .allowed
    case .denied: .denied
    default: .undetermined
    }
  }

  func post(id: String, title: String, body: String, conversationId: ConversationId?, reminderId: MindId? = nil) {
    Task {
      var allowed = await access() == .allowed
      if !allowed, await access() == .undetermined {
        allowed = (try? await center.requestAuthorization(options: [.alert, .sound])) ?? false
      }
      guard allowed else { return }
      let content = UNMutableNotificationContent()
      content.title = title
      content.body = body
      if let conversationId { content.threadIdentifier = conversationId }
      var userInfo: [AnyHashable: Any] = [:]
      if let conversationId { userInfo["conversationId"] = conversationId }
      if let reminderId { userInfo["reminderId"] = reminderId }
      content.userInfo = userInfo
      try? await center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
    }
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    let info = response.notification.request.content.userInfo
    let conversationId = info["conversationId"] as? String
    let reminderId = info["reminderId"] as? String
    guard conversationId != nil || reminderId != nil else { return }
    let target = NotificationTarget(conversationId: conversationId, reminderId: reminderId)
    await MainActor.run {
      if let onOpen { onOpen(target) } else { pending = target }
    }
  }

  /// Shown while Wivyn is in front too: the session only posts about conversations the owner is not looking at.
  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
    [.banner, .list]
  }
}

extension Notice.Kind {
  var line: String {
    switch self {
    case .completed: "这一轮做完了。"
    case .failed: "这一轮出错停下了。"
    case .waitingAsk: "Wivyn 在等你回答。"
    case .briefing: "有一份新的简报。"
    case .proactive: "Wivyn 有一条新动态。"
    }
  }
}

// MARK: Global shortcut

/// One global shortcut through Carbon's `RegisterEventHotKey`, which needs no Accessibility or Input Monitoring
/// permission. Registered exclusively, so a combination another app holds says so instead of firing for both.
@MainActor final class GlobalHotKey {
  static let defaultCombo = HotKeyCombo(keyCode: UInt32(kVK_Space), modifiers: UInt32(controlKey | optionKey), display: "⌃⌥Space")

  var onPress: () -> Void = {}
  private var hotKey: EventHotKeyRef?
  private var handler: EventHandlerRef?

  /// Replaces the registered combination; nil only unregisters. Returns whether the combination is now Wivyn's.
  @discardableResult
  func register(_ combo: HotKeyCombo?) -> Bool {
    if let hotKey { UnregisterEventHotKey(hotKey) }
    hotKey = nil
    guard let combo else { return true }
    installHandler()
    let id = EventHotKeyID(signature: OSType(0x5759_564E), id: 1)  // 'WIVN'
    return RegisterEventHotKey(combo.keyCode, combo.modifiers, id, GetApplicationEventTarget(), OptionBits(kEventHotKeyExclusive), &hotKey) == noErr
  }

  private func installHandler() {
    guard handler == nil else { return }
    var pressed = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(GetApplicationEventTarget(), { _, _, owner in
      guard let owner else { return noErr }
      // Carbon delivers hot keys on the main run loop.
      MainActor.assumeIsolated { Unmanaged<GlobalHotKey>.fromOpaque(owner).takeUnretainedValue().onPress() }
      return noErr
    }, 1, &pressed, Unmanaged.passUnretained(self).toOpaque(), &handler)
  }

  /// The combination a key press makes, when it holds at least one of ⌘⌥⌃ so it cannot steal ordinary typing.
  static func combo(from event: NSEvent) -> HotKeyCombo? {
    let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
    guard !flags.intersection([.command, .option, .control]).isEmpty else { return nil }
    var modifiers = 0
    var display = ""
    if flags.contains(.control) { modifiers |= controlKey; display += "⌃" }
    if flags.contains(.option) { modifiers |= optionKey; display += "⌥" }
    if flags.contains(.shift) { modifiers |= shiftKey; display += "⇧" }
    if flags.contains(.command) { modifiers |= cmdKey; display += "⌘" }
    let key: String = switch Int(event.keyCode) {
    case kVK_Space: "Space"
    case kVK_Return: "↩"
    case kVK_Tab: "⇥"
    default: (event.charactersIgnoringModifiers ?? "").uppercased()
    }
    guard !key.isEmpty, event.keyCode != UInt16(kVK_Escape) else { return nil }
    return HotKeyCombo(keyCode: UInt32(event.keyCode), modifiers: UInt32(modifiers), display: display + key)
  }
}

// MARK: The window

/// The one main window, registered by the window itself: SwiftUI makes a new one when the owner closes it and comes
/// back, and a closed one must never be brought forward again.
@MainActor enum MainWindow {
  private(set) static weak var current: NSWindow?

  /// Marks the window it sits in as the main window for as long as it is open.
  struct Tracker: NSViewRepresentable {
    func makeNSView(context: Context) -> Probe { Probe() }
    func updateNSView(_ view: Probe, context: Context) {}

    final class Probe: NSView {
      private var closing: NSObjectProtocol?

      override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let closing { NotificationCenter.default.removeObserver(closing) }
        closing = nil
        guard let window else { return }
        MainWindow.current = window
        window.contentMinSize = WindowFrameKeeper.minimum
        ScrollActivity.ensureInstalled()
        closing = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { [weak window] _ in
          MainActor.assumeIsolated { if MainWindow.current === window { MainWindow.current = nil } }
        }
      }
    }
  }

  /// Whether the owner is typing in the composer of the window in front.
  static var composerFocused: Bool {
    guard NSApp.isActive, let window = current, window.isKeyWindow, window.isVisible else { return false }
    return (window.firstResponder as? NSView)?.accessibilityIdentifier() == "composer.input"
  }
}

/// Puts the window back where the owner left it, moved onto a display that is still there, and remembers it as it moves.
struct WindowFrameKeeper: NSViewRepresentable {
  static let key = "window.frame"
  static let minimum = CGSize(width: 720, height: 480)

  func makeNSView(context: Context) -> Probe { Probe() }
  func updateNSView(_ view: Probe, context: Context) {}

  final class Probe: NSView {
    private var observers: [NSObjectProtocol] = []

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      // Leaving the window (it closed) is when the observers go.
      observers.forEach(NotificationCenter.default.removeObserver)
      observers = []
      guard let window else { return }
      if let saved = UserDefaults.standard.string(forKey: WindowFrameKeeper.key).map(NSRectFromString),
        let frame = WindowPlacement.fitted(saved, screens: NSScreen.screens.map(\.visibleFrame), minimum: WindowFrameKeeper.minimum)
      {
        window.setFrame(frame, display: true)
      }
      for name in [NSWindow.didMoveNotification, NSWindow.didEndLiveResizeNotification] {
        observers.append(NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { [weak window] _ in
          MainActor.assumeIsolated {
            guard let window, !window.styleMask.contains(.fullScreen) else { return }
            UserDefaults.standard.set(NSStringFromRect(window.frame), forKey: WindowFrameKeeper.key)
          }
        })
      }
    }
  }
}
