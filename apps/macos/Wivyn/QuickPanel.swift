import AppKit
import SwiftUI
import WivynKit

/// A borderless floating panel that can receive keyboard focus (including IME) without activating the main window.
private final class FloatingQuickPanel: NSPanel {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
}

/// Holds draft text, attachments, captured context, and inline reply state for the floating quick-ask panel.
@MainActor @Observable
final class QuickPanelModel {
  var text = ""
  var attachments: [ComposerAttachment] = []
  var targetNewConversation = false
  var notice: String?
  var sending = false
  var focusTrigger = 0

  var frontmostContext: FrontmostContext?
  var capturingWindow = false

  var replyConversationId: ConversationId?
  var replyBaselineSeq: Int?
  var copiedReply = false
  /// Key of an ambient whisper the owner dismissed for this session so it stays politely tucked away.
  var dismissedWhisperKey: String?

  var hasContent: Bool {
    !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty
  }

  func addAttachments(_ items: [ComposerAttachment]) {
    guard !items.isEmpty else { return }
    let existingImages = attachments.count(where: \.isImage)
    let existingFiles = attachments.count(where: { !$0.isImage })
    var capNotice: String?
    var imageCount = existingImages
    var fileCount = existingFiles
    for item in items {
      if item.isImage {
        guard imageCount < AttachmentLimits.maxImages else {
          capNotice = "最多附带 \(AttachmentLimits.maxImages) 张图片。"
          break
        }
        imageCount += 1
      } else {
        guard fileCount < AttachmentLimits.maxFiles else {
          capNotice = "最多附带 \(AttachmentLimits.maxFiles) 个文件。"
          break
        }
        fileCount += 1
      }
      attachments.append(item)
    }
    notice = capNotice
  }

  func removeAttachment(_ id: UUID) {
    attachments.removeAll { $0.id == id }
    notice = nil
  }

  func clearDraft() {
    text = ""
    attachments = []
    notice = nil
  }

  func clearReply() {
    replyConversationId = nil
    replyBaselineSeq = nil
    copiedReply = false
  }

  func appendQuotedText(_ raw: String) {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    let quoted = trimmed
      .split(separator: "\n", omittingEmptySubsequences: false)
      .map { "> \($0)" }
      .joined(separator: "\n")
    if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      text = quoted + "\n\n"
    } else {
      text += "\n\n" + quoted + "\n\n"
    }
    notice = nil
    focusTrigger &+= 1
  }
}

/// Manages the floating quick-ask NSPanel lifecycle, placement, focus, and interactive screenshot capture.
@MainActor
final class QuickPanelController: NSObject, NSWindowDelegate {
  private weak var session: Session?
  private let model = QuickPanelModel()
  private var panel: FloatingQuickPanel?
  private var capturingScreen = false

  init(session: Session) {
    self.session = session
    super.init()
  }

  var isVisible: Bool {
    panel?.isVisible == true
  }

  func toggle() {
    if isVisible {
      hide()
    } else {
      show()
    }
  }

  func show() {
    show(refreshContext: true)
  }

  private func show(refreshContext: Bool) {
    guard let session else { return }
    if refreshContext {
      model.frontmostContext = QuickPanelContextCapture.captureFrontmostContext()
    }
    if session.selection == nil {
      model.targetNewConversation = true
    }
    model.notice = nil

    let panel = ensurePanel(session: session)
    positionPanel(panel)
    let restingFrame = panel.frame
    panel.alphaValue = 0
    if !Motion.reduce {
      panel.setFrameOrigin(NSPoint(x: restingFrame.origin.x, y: restingFrame.origin.y - 6))
    }
    panel.orderFrontRegardless()
    panel.makeKey()
    NSAnimationContext.runAnimationGroup { ctx in
      ctx.duration = 0.16
      ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
      panel.animator().alphaValue = 1
      if !Motion.reduce {
        panel.animator().setFrameOrigin(restingFrame.origin)
      }
    }
    let hasWhisper = session.reminders.contains(where: { $0.status == .fired })
      || (session.presence != nil && session.presenceComposedAt != nil)
      || session.ambientConcernSummary != nil
    if hasWhisper {
      WivynSoundEngine.shared.trigger(.pulseTap)
    } else {
      WivynSoundEngine.shared.trigger(.pulseTap, profile: .hapticOnly)
    }
    model.focusTrigger &+= 1
  }

  func hide() {
    guard let panel, panel.isVisible else { return }
    NSAnimationContext.runAnimationGroup { ctx in
      ctx.duration = 0.11
      ctx.timingFunction = CAMediaTimingFunction(name: .easeIn)
      panel.animator().alphaValue = 0
    } completionHandler: { [weak panel] in
      MainActor.assumeIsolated {
        panel?.orderOut(nil)
        panel?.alphaValue = 1
      }
    }
  }

  func importClipboard() {
    let pasteboard = NSPasteboard.general
    if let items = ComposerAttachment.fromPasteboard(pasteboard), !items.isEmpty {
      model.addAttachments(items)
      return
    }
    if let clipText = pasteboard.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines),
      !clipText.isEmpty
    {
      if model.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        model.text = clipText
      } else {
        model.text += "\n\n" + clipText
      }
      model.notice = nil
      model.focusTrigger &+= 1
    } else {
      model.notice = "剪贴板里目前没有可带入的文字或图片。"
    }
  }

  func captureScreen() {
    guard !capturingScreen else { return }
    capturingScreen = true
    panel?.orderOut(nil)
    let tempURL = FileManager.default.temporaryDirectory
      .appending(path: "wivyn-quick-capture-\(UUID().uuidString).png")

    Task.detached(priority: .userInitiated) {
      let process = Process()
      process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
      process.arguments = ["-i", "-x", tempURL.path(percentEncoded: false)]
      do {
        try process.run()
        process.waitUntilExit()
      } catch {
        // Ignore launch failure; handled below when file is absent.
      }
      let data = try? Data(contentsOf: tempURL)
      try? FileManager.default.removeItem(at: tempURL)
      await MainActor.run { [weak self] in
        guard let self else { return }
        self.capturingScreen = false
        if let data, !data.isEmpty {
          self.model.addAttachments([
            ComposerAttachment.fromPastedImageData(data, name: "屏幕截图")
          ])
        }
        self.show(refreshContext: false)
      }
    }
  }

  func captureContextWindow() {
    guard !model.capturingWindow,
      let context = model.frontmostContext,
      let windowID = context.windowID
    else { return }
    model.capturingWindow = true
    model.notice = nil
    let appName = context.appName

    Task { @MainActor [weak self] in
      guard let self else { return }
      let data = await QuickPanelContextCapture.captureWindowScreenshot(windowID: windowID)
      self.model.capturingWindow = false
      if let data, !data.isEmpty {
        self.model.addAttachments([
          ComposerAttachment.fromPastedImageData(data, name: "\(appName) 窗口")
        ])
      } else {
        self.model.notice = "没能截到「\(appName)」窗口（可能缺少录屏权限或窗口已关闭）。"
      }
      self.model.focusTrigger &+= 1
    }
  }

  func insertSelectedContextText() {
    guard let selected = model.frontmostContext?.selectedText, !selected.isEmpty else { return }
    model.appendQuotedText(selected)
  }

  func send(openWindowAfter: Bool) {
    guard let session, !model.sending, model.hasContent else { return }
    let text = model.text
    let attachments = model.attachments
    let targetNew = model.targetNewConversation || session.selection == nil
    let existingIds = Set(session.conversations.map(\.conversationId))
    let previousSelection = session.selection
    let baselineSeq = targetNew ? nil : session.conversation.items.map(\.seq).max()

    model.sending = true
    model.notice = nil

    Task { @MainActor [weak self] in
      guard let self else { return }
      let errorMessage = await session.sendQuick(
        text: text,
        attachments: attachments,
        targetNewConversation: targetNew,
        openWindowAfter: openWindowAfter
      )
      self.model.sending = false
      if let errorMessage {
        self.model.notice = errorMessage
      } else if openWindowAfter {
        self.model.clearDraft()
        self.model.clearReply()
        self.hide()
      } else {
        let createdId = session.conversations.last(where: { !existingIds.contains($0.conversationId) })?.conversationId
        let targetId: ConversationId?
        let effectiveBaselineSeq: Int?
        if let createdId {
          targetId = createdId
          effectiveBaselineSeq = nil
        } else if targetNew {
          targetId = session.selection
          effectiveBaselineSeq = nil
        } else {
          targetId = previousSelection ?? session.selection
          effectiveBaselineSeq = baselineSeq
        }
        self.model.clearDraft()
        if let targetId {
          self.model.replyConversationId = targetId
          self.model.replyBaselineSeq = effectiveBaselineSeq
          self.model.copiedReply = false
          self.model.targetNewConversation = false
          if session.selection != targetId {
            session.selection = targetId
          }
        }
        self.model.focusTrigger &+= 1
      }
    }
  }

  func openMainWindow(conversationId: ConversationId? = nil) {
    hide()
    if let conversationId {
      session?.reveal(conversationId)
    } else {
      session?.openMain()
    }
  }

  func copyReplyText(_ text: String) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    let pasteboard = NSPasteboard.general
    pasteboard.clearContents()
    pasteboard.setString(trimmed, forType: .string)
    model.copiedReply = true
    Task { @MainActor [weak self] in
      try? await Task.sleep(for: .seconds(1.5))
      self?.model.copiedReply = false
    }
  }

  func clearReplyAndContinue() {
    model.clearReply()
    model.notice = nil
    model.focusTrigger &+= 1
  }

  // MARK: NSWindowDelegate

  func windowDidResignKey(_ notification: Notification) {
    guard !capturingScreen, !model.capturingWindow else { return }
    hide()
  }

  // MARK: Private

  private func ensurePanel(session: Session) -> FloatingQuickPanel {
    if let panel { return panel }
    let panel = FloatingQuickPanel(
      contentRect: NSRect(x: 0, y: 0, width: 560, height: 156),
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered,
      defer: false
    )
    panel.isFloatingPanel = true
    panel.level = .floating
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.isMovableByWindowBackground = true
    panel.hidesOnDeactivate = false
    panel.delegate = self

    let rootView = QuickPanelView(
      model: model,
      onSend: { [weak self] openWindow in self?.send(openWindowAfter: openWindow) },
      onDismiss: { [weak self] in self?.hide() },
      onImportClipboard: { [weak self] in self?.importClipboard() },
      onCaptureScreen: { [weak self] in self?.captureScreen() },
      onCaptureContextWindow: { [weak self] in self?.captureContextWindow() },
      onInsertSelectedText: { [weak self] in self?.insertSelectedContextText() },
      onOpenMain: { [weak self] id in self?.openMainWindow(conversationId: id) },
      onCopyReply: { [weak self] text in self?.copyReplyText(text) },
      onClearReply: { [weak self] in self?.clearReplyAndContinue() }
    )
    .environment(session)

    let hosting = NSHostingView(rootView: rootView)
    hosting.sizingOptions = [.intrinsicContentSize]
    panel.contentView = hosting
    self.panel = panel
    return panel
  }

  private func positionPanel(_ panel: FloatingQuickPanel) {
    let mouse = NSEvent.mouseLocation
    let screen = NSScreen.screens.first { $0.frame.contains(mouse) } ?? NSScreen.main ?? NSScreen.screens.first
    guard let visible = screen?.visibleFrame else { return }
    let size = panel.contentView?.fittingSize ?? CGSize(width: 560, height: 156)
    let width = max(560, size.width)
    let height = max(136, min(560, size.height))
    let x = round(visible.midX - width / 2)
    let y = round(visible.maxY - visible.height * 0.24 - height)
    panel.setFrame(NSRect(x: x, y: max(visible.minY + 40, y), width: width, height: height), display: true)
  }
}

/// The SwiftUI content inside the floating quick-ask panel.
