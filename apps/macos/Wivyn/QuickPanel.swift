import AppKit
import SwiftUI
import WivynKit

/// A borderless floating panel that can receive keyboard focus (including IME) without activating the main window.
private final class FloatingQuickPanel: NSPanel {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
}

/// Holds draft text, attachments, and send target for the floating quick-ask panel.
@MainActor @Observable
final class QuickPanelModel {
  var text = ""
  var attachments: [ComposerAttachment] = []
  var targetNewConversation = false
  var notice: String?
  var sending = false
  var focusTrigger = 0

  var hasContent: Bool {
    !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty
  }

  func addAttachments(_ items: [ComposerAttachment]) {
    guard !items.isEmpty else { return }
    let existingImages = attachments.count(where: \.isImage)
    let existingFiles = attachments.count(where: { !$0.isImage })
    var imageCount = existingImages
    var fileCount = existingFiles
    for item in items {
      if item.isImage {
        guard imageCount < AttachmentLimits.maxImages else {
          notice = "最多附带 \(AttachmentLimits.maxImages) 张图片。"
          break
        }
        imageCount += 1
      } else {
        guard fileCount < AttachmentLimits.maxFiles else {
          notice = "最多附带 \(AttachmentLimits.maxFiles) 个文件。"
          break
        }
        fileCount += 1
      }
      attachments.append(item)
    }
    if notice != nil, items.count == 1 { return }
    notice = nil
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
    guard let session else { return }
    if session.selection == nil {
      model.targetNewConversation = true
    }
    model.notice = nil

    let panel = ensurePanel(session: session)
    positionPanel(panel)
    panel.alphaValue = 0
    panel.orderFrontRegardless()
    panel.makeKey()
    NSAnimationContext.runAnimationGroup { ctx in
      ctx.duration = 0.14
      ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
      panel.animator().alphaValue = 1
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
        self.show()
      }
    }
  }

  func send(openWindowAfter: Bool) {
    guard let session, !model.sending, model.hasContent else { return }
    let text = model.text
    let attachments = model.attachments
    let targetNew = model.targetNewConversation || session.selection == nil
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
      } else {
        self.model.clearDraft()
        self.hide()
      }
    }
  }

  func openMainWindow() {
    hide()
    session?.openMain()
  }

  // MARK: NSWindowDelegate

  func windowDidResignKey(_ notification: Notification) {
    guard !capturingScreen else { return }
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
      onOpenMain: { [weak self] in self?.openMainWindow() }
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
    let height = max(136, min(360, size.height))
    let x = round(visible.midX - width / 2)
    let y = round(visible.maxY - visible.height * 0.24 - height)
    panel.setFrame(NSRect(x: x, y: max(visible.minY + 40, y), width: width, height: height), display: true)
  }
}

/// The SwiftUI content inside the floating quick-ask panel.
private struct QuickPanelView: View {
  @Environment(Session.self) private var session
  @Bindable var model: QuickPanelModel
  let onSend: (Bool) -> Void
  let onDismiss: () -> Void
  let onImportClipboard: () -> Void
  let onCaptureScreen: () -> Void
  let onOpenMain: () -> Void

  private var currentConversationTitle: String? {
    guard let id = session.selection else { return nil }
    return session.conversations.first { $0.conversationId == id && !$0.archived }?.title
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      header
      if !model.attachments.isEmpty {
        attachmentStrip
      }
      QuickInputTextView(
        text: $model.text,
        focusTrigger: model.focusTrigger,
        placeholder: "随时问我一句…（↩ 后台发送，⌘↩ 发送并打开窗口）",
        onSubmit: { openWindow in onSend(openWindow) },
        onEscape: onDismiss,
        onPasteAttachments: { items in model.addAttachments(items) }
      )
      .frame(minHeight: 38, maxHeight: 140)

      if let notice = model.notice {
        Text(notice)
          .font(.system(size: 11.5))
          .foregroundStyle(Palette.roseInk)
          .padding(.horizontal, 2)
      }

      footer
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 14)
    .frame(width: 560)
    .background(Palette.surface, in: .rect(cornerRadius: 16))
    .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Palette.line2, lineWidth: 0.75))
  }

  private var header: some View {
    HStack(spacing: 8) {
      HStack(spacing: 5) {
        Image(systemName: "sparkle")
          .font(.system(size: 11.5, weight: .medium))
          .foregroundStyle(Palette.wisteria)
        Text(session.runtimePaths.channel.productName)
          .font(Typeface.name(13, weight: .semibold))
          .foregroundStyle(Palette.ink)
      }

      targetChips

      Spacer(minLength: 8)

      Button {
        onOpenMain()
      } label: {
        HStack(spacing: 4) {
          Image(systemName: "macwindow")
            .font(.system(size: 10.5))
          Text("主窗口")
            .font(.system(size: 11))
        }
        .foregroundStyle(Palette.ink3)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(Palette.well, in: .rect(cornerRadius: 7))
      }
      .buttonStyle(.plain)
    }
  }

  private var targetChips: some View {
    HStack(spacing: 4) {
      if let title = currentConversationTitle {
        targetChip(
          label: title,
          selected: !model.targetNewConversation,
          action: { model.targetNewConversation = false }
        )
      }
      targetChip(
        label: "新对话",
        selected: model.targetNewConversation || currentConversationTitle == nil,
        action: { model.targetNewConversation = true }
      )
    }
  }

  private func targetChip(label: String, selected: Bool, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(label)
        .font(.system(size: 11, weight: selected ? .medium : .regular))
        .foregroundStyle(selected ? Palette.wisteriaInk : Palette.ink3)
        .lineLimit(1)
        .frame(maxWidth: 160)
        .padding(.horizontal, 8)
        .padding(.vertical, 3.5)
        .background(selected ? Palette.wisteriaSoft : Palette.well.opacity(0.65), in: .rect(cornerRadius: 7))
    }
    .buttonStyle(.plain)
  }

  private var attachmentStrip: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        ForEach(model.attachments) { item in
          HStack(spacing: 6) {
            if let image = item.image {
              Image(nsImage: image)
                .resizable()
                .scaledToFill()
                .frame(width: 28, height: 28)
                .clipShape(.rect(cornerRadius: 5))
            } else {
              Image(systemName: item.symbol)
                .font(.system(size: 12))
                .foregroundStyle(Palette.ink3)
                .frame(width: 24, height: 24)
            }
            Text(item.name)
              .font(.system(size: 11.5))
              .foregroundStyle(Palette.ink2)
              .lineLimit(1)
              .frame(maxWidth: 120)
            Button {
              model.removeAttachment(item.id)
            } label: {
              Image(systemName: "xmark")
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(Palette.ink4)
            }
            .buttonStyle(.plain)
          }
          .padding(.horizontal, 8)
          .padding(.vertical, 5)
          .background(Palette.well, in: .rect(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.line, lineWidth: 0.5))
        }
      }
    }
  }

  private var footer: some View {
    HStack(spacing: 8) {
      Button {
        onImportClipboard()
      } label: {
        Label("带入剪贴板", systemImage: "doc.on.clipboard")
          .font(.system(size: 11.5))
          .foregroundStyle(Palette.ink2)
          .padding(.horizontal, 9)
          .padding(.vertical, 5)
          .background(Palette.well, in: .rect(cornerRadius: 7))
      }
      .buttonStyle(.plain)

      Button {
        onCaptureScreen()
      } label: {
        Label("截一帧", systemImage: "camera.viewfinder")
          .font(.system(size: 11.5))
          .foregroundStyle(Palette.ink2)
          .padding(.horizontal, 9)
          .padding(.vertical, 5)
          .background(Palette.well, in: .rect(cornerRadius: 7))
      }
      .buttonStyle(.plain)

      Spacer(minLength: 8)

      Text("Esc 收起")
        .font(.system(size: 11))
        .foregroundStyle(Palette.ink4)

      Button {
        onSend(false)
      } label: {
        HStack(spacing: 4) {
          if model.sending {
            ProgressView()
              .controlSize(.mini)
          } else {
            Image(systemName: "arrow.up")
              .font(.system(size: 11, weight: .semibold))
          }
          Text("发送")
            .font(.system(size: 11.5, weight: .medium))
        }
        .foregroundStyle(model.hasContent && !model.sending ? Palette.thumb : Palette.ink4)
        .padding(.horizontal, 11)
        .padding(.vertical, 5.5)
        .background(
          model.hasContent && !model.sending ? Palette.wisteria : Palette.well,
          in: .rect(cornerRadius: 8)
        )
      }
      .buttonStyle(.plain)
      .disabled(!model.hasContent || model.sending)
    }
  }
}

/// IME-safe multiline input view for the floating quick panel.
private struct QuickInputTextView: NSViewRepresentable {
  @Binding var text: String
  let focusTrigger: Int
  let placeholder: String
  let onSubmit: (Bool) -> Void
  let onEscape: () -> Void
  let onPasteAttachments: ([ComposerAttachment]) -> Void

  func makeCoordinator() -> Coordinator {
    Coordinator(parent: self)
  }

  func makeNSView(context: Context) -> NSScrollView {
    let scroll = NSScrollView()
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.borderType = .noBorder

    let textView = QuickNSTextView()
    textView.drawsBackground = false
    textView.isRichText = false
    textView.isAutomaticQuoteSubstitutionEnabled = false
    textView.isAutomaticDashSubstitutionEnabled = false
    textView.font = NSFont.systemFont(ofSize: 14)
    textView.textColor = NSColor(Palette.ink)
    textView.insertionPointColor = NSColor(Palette.wisteria)
    textView.textContainerInset = NSSize(width: 2, height: 6)
    textView.isVerticallyResizable = true
    textView.isHorizontallyResizable = false
    textView.autoresizingMask = [.width]
    textView.textContainer?.widthTracksTextView = true
    textView.delegate = context.coordinator
    textView.placeholderText = placeholder
    textView.onSubmit = { openWindow in context.coordinator.parent.onSubmit(openWindow) }
    textView.onEscape = { context.coordinator.parent.onEscape() }
    textView.onPasteAttachments = { items in context.coordinator.parent.onPasteAttachments(items) }

    scroll.documentView = textView
    context.coordinator.textView = textView
    return scroll
  }

  func updateNSView(_ scroll: NSScrollView, context: Context) {
    context.coordinator.parent = self
    guard let textView = context.coordinator.textView else { return }
    if textView.string != text, !textView.hasMarkedText() {
      textView.string = text
      textView.needsDisplay = true
    }
    if context.coordinator.lastFocusTrigger != focusTrigger {
      context.coordinator.lastFocusTrigger = focusTrigger
      DispatchQueue.main.async {
        textView.window?.makeFirstResponder(textView)
      }
    }
  }

  final class Coordinator: NSObject, NSTextViewDelegate {
    var parent: QuickInputTextView
    weak var textView: QuickNSTextView?
    var lastFocusTrigger = -1

    init(parent: QuickInputTextView) {
      self.parent = parent
    }

    func textDidChange(_ notification: Notification) {
      guard let textView, !textView.hasMarkedText() else { return }
      parent.text = textView.string
      textView.needsDisplay = true
    }
  }
}

private final class QuickNSTextView: NSTextView {
  var placeholderText = ""
  var onSubmit: ((Bool) -> Void)?
  var onEscape: (() -> Void)?
  var onPasteAttachments: (([ComposerAttachment]) -> Void)?

  override func keyDown(with event: NSEvent) {
    if event.keyCode == 53, !hasMarkedText() {
      onEscape?()
      return
    }
    if event.keyCode == 36 || event.keyCode == 76 {
      if hasMarkedText() {
        super.keyDown(with: event)
        return
      }
      let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
      if flags.contains(.shift) {
        insertNewline(nil)
        return
      }
      onSubmit?(flags.contains(.command))
      return
    }
    super.keyDown(with: event)
  }

  override func paste(_ sender: Any?) {
    if let items = ComposerAttachment.fromPasteboard(.general), !items.isEmpty {
      onPasteAttachments?(items)
      return
    }
    super.paste(sender)
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    guard string.isEmpty, !hasMarkedText(), !placeholderText.isEmpty else { return }
    let attrs: [NSAttributedString.Key: Any] = [
      .font: font ?? NSFont.systemFont(ofSize: 14),
      .foregroundColor: NSColor(Palette.ink4),
    ]
    let inset = textContainerInset
    let padding = textContainer?.lineFragmentPadding ?? 5
    let rect = NSRect(x: inset.width + padding, y: inset.height, width: bounds.width - (inset.width + padding) * 2, height: bounds.height)
    (placeholderText as NSString).draw(in: rect, withAttributes: attrs)
  }
}
