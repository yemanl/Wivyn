import AppKit
import ApplicationServices
import Foundation

/// Context captured from the frontmost non-Wivyn application immediately before showing `QuickPanel`.
struct FrontmostContext: Equatable, Sendable {
  let appName: String
  let bundleIdentifier: String?
  let windowTitle: String?
  let windowID: CGWindowID?
  let selectedText: String?
}

/// Captures frontmost app/window metadata, optional accessibility selection, and single-window screenshots.
@MainActor
enum QuickPanelContextCapture {
  private static let maxSelectedTextLength = 2000

  /// Reads the currently active non-Wivyn application and its frontmost normal-layer window.
  /// Never triggers an Accessibility permission prompt.
  static func captureFrontmostContext() -> FrontmostContext? {
    guard let app = NSWorkspace.shared.frontmostApplication else { return nil }
    if app.processIdentifier == ProcessInfo.processInfo.processIdentifier {
      return nil
    }
    if let ownBundleID = Bundle.main.bundleIdentifier,
      let appBundleID = app.bundleIdentifier,
      appBundleID == ownBundleID
    {
      return nil
    }

    let pid = app.processIdentifier
    let appName = app.localizedName ?? app.bundleIdentifier ?? "当前应用"
    let windowInfo = frontmostWindowInfo(for: pid)
    let selectedText = AXIsProcessTrusted() ? readSelectedText(for: pid) : nil

    return FrontmostContext(
      appName: appName,
      bundleIdentifier: app.bundleIdentifier,
      windowTitle: windowInfo.title,
      windowID: windowInfo.windowID,
      selectedText: selectedText
    )
  }

  /// Captures a single window by `CGWindowID` without shadow (`-o`) or sound (`-x`) and returns PNG bytes.
  static func captureWindowScreenshot(windowID: CGWindowID) async -> Data? {
    let tempURL = FileManager.default.temporaryDirectory
      .appending(path: "wivyn-quick-window-\(UUID().uuidString).png")

    return await Task.detached(priority: .userInitiated) { () -> Data? in
      defer { try? FileManager.default.removeItem(at: tempURL) }

      let process = Foundation.Process()
      process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
      process.arguments = ["-l", String(windowID), "-x", "-o", tempURL.path(percentEncoded: false)]
      do {
        try process.run()
        process.waitUntilExit()
      } catch {
        return nil
      }

      guard process.terminationStatus == 0,
        let data = try? Data(contentsOf: tempURL),
        !data.isEmpty
      else {
        return nil
      }
      return data
    }.value
  }

  private static func frontmostWindowInfo(for pid: pid_t) -> (windowID: CGWindowID?, title: String?) {
    guard
      let rawList = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements],
        kCGNullWindowID
      ) as? [[String: Any]]
    else {
      return (nil, nil)
    }

    var fallback: (windowID: CGWindowID?, title: String?)?
    for info in rawList {
      guard let ownerPID = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
        ownerPID == pid
      else { continue }

      let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1
      guard layer == 0 else { continue }

      let windowID = (info[kCGWindowNumber as String] as? NSNumber).map { CGWindowID($0.uint32Value) }
      let rawTitle = (info[kCGWindowName as String] as? String)?
        .trimmingCharacters(in: .whitespacesAndNewlines)
      let title = (rawTitle?.isEmpty == false) ? rawTitle : nil

      // Prefer a visible non-degenerate window over tiny 0x0 helper windows.
      if let boundsDict = info[kCGWindowBounds as String] as? [String: Any],
        let width = (boundsDict["Width"] as? NSNumber)?.doubleValue,
        let height = (boundsDict["Height"] as? NSNumber)?.doubleValue,
        width > 1, height > 1
      {
        return (windowID, title)
      }

      if fallback == nil {
        fallback = (windowID, title)
      }
    }

    return fallback ?? (nil, nil)
  }

  private static func readSelectedText(for pid: pid_t) -> String? {
    let appElement = AXUIElementCreateApplication(pid)
    var focusedRef: CFTypeRef?
    let focusedStatus = AXUIElementCopyAttributeValue(
      appElement,
      kAXFocusedUIElementAttribute as CFString,
      &focusedRef
    )
    guard focusedStatus == .success,
      let focusedRef,
      CFGetTypeID(focusedRef) == AXUIElementGetTypeID()
    else {
      return nil
    }
    let focusedElement = unsafeDowncast(focusedRef, to: AXUIElement.self)

    var selectedRef: CFTypeRef?
    let selectedStatus = AXUIElementCopyAttributeValue(
      focusedElement,
      kAXSelectedTextAttribute as CFString,
      &selectedRef
    )
    guard selectedStatus == .success, let raw = selectedRef as? String else {
      return nil
    }

    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    if trimmed.count > maxSelectedTextLength {
      return String(trimmed.prefix(maxSelectedTextLength))
    }
    return trimmed
  }
}
