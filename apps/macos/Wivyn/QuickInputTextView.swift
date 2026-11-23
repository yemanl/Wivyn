import AppKit
import SwiftUI
import WivynKit

struct QuickInputTextView: NSViewRepresentable {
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
    textView.textColor = NSColor(Palette.inkBody)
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
      Task { @MainActor in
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

final class QuickNSTextView: NSTextView {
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
