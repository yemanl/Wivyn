import AppKit
import SwiftUI

/// What the owner is typing a suggestion for: `@` anywhere in the text, `/` only as the message's first word.
struct Trigger: Equatable {
  enum Kind { case mention, command }
  var kind: Kind
  var query: String
  /// The mark and the query after it, which a chosen suggestion replaces.
  var range: NSRange
}

enum ComposerKey { case enter, up, down, tab, escape }

/// The composer's hand on its text view: replacing what a suggestion stands for, and taking the keyboard.
@MainActor final class ComposerProxy {
  fileprivate weak var view: NSTextView?

  func replace(_ range: NSRange, with text: String) {
    guard let view, view.shouldChangeText(in: range, replacementString: text) else { return }
    view.replaceCharacters(in: range, with: text)
    view.didChangeText()
  }

  func focus() { view?.window?.makeFirstResponder(view) }
}

/// The writing area. An AppKit text view rather than a SwiftUI field, because the composer needs what a field hides:
/// Return sends but never while an input method is composing, the caret's word drives the suggestions, and a paste may
/// be a file or an image rather than text.
struct ComposerInput: NSViewRepresentable {
  @Binding var text: String
  var minLines = 1
  let proxy: ComposerProxy
  var onTrigger: (Trigger?) -> Void
  /// Returns whether the composer took the key; otherwise the text view does what it always does.
  var onKey: (ComposerKey) -> Bool
  var onPaste: (NSPasteboard) -> Bool
  var onFocus: (Bool) -> Void

  static let maxLines = 10

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeNSView(context: Context) -> NSScrollView {
    let scroll = InputView.scrollableTextView()
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.scrollerStyle = .overlay
    scroll.verticalScrollElasticity = .none
    guard let view = scroll.documentView as? InputView else { return scroll }
    view.delegate = context.coordinator
    view.drawsBackground = false
    view.isRichText = false
    view.importsGraphics = false
    view.allowsUndo = true
    view.isAutomaticQuoteSubstitutionEnabled = false
    view.isAutomaticDashSubstitutionEnabled = false
    view.textContainerInset = .zero
    view.textContainer?.lineFragmentPadding = 0
    view.typingAttributes = InputView.attributes
    view.insertionPointColor = NSColor(Palette.wisteria)
    view.selectedTextAttributes = [.backgroundColor: NSColor(Palette.select)]
    view.string = text
    view.setAccessibilityLabel("消息")
    view.setAccessibilityIdentifier("composer.input")
    proxy.view = view
    return scroll
  }

  func updateNSView(_ scroll: NSScrollView, context: Context) {
    context.coordinator.parent = self
    guard let view = scroll.documentView as? InputView else { return }
    view.onPaste = onPaste
    view.onFocus = onFocus
    // The text changed from outside (sent, or a sample filled in): the caret goes to its end.
    if view.string != text {
      if view.hasMarkedText() { view.unmarkText() }
      view.string = text
      view.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
      context.coordinator.refresh(view)
    }
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSScrollView, context: Context) -> CGSize? {
    guard let width = proposal.width, width > 0, width.isFinite else { return nil }
    // A last empty line has nothing to measure, so it is given a space.
    let measured = NSAttributedString(string: text.isEmpty || text.hasSuffix("\n") ? text + " " : text, attributes: InputView.attributes)
      .boundingRect(with: CGSize(width: width, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin]).height
    let lines = min(max((measured / Prose.lineHeight).rounded(), CGFloat(minLines)), CGFloat(Self.maxLines))
    return CGSize(width: width, height: lines * Prose.lineHeight)
  }

  @MainActor final class Coordinator: NSObject, NSTextViewDelegate {
    var parent: ComposerInput
    private static let marks = try? NSRegularExpression(pattern: #"@[^\s@]+|\A/[\w-]+"#)

    init(_ parent: ComposerInput) { self.parent = parent }

    func textDidChange(_ notification: Notification) {
      guard let view = notification.object as? NSTextView else { return }
      parent.text = view.string
      refresh(view)
    }

    func textViewDidChangeSelection(_ notification: Notification) {
      guard let view = notification.object as? NSTextView else { return }
      report(view)
    }

    func textView(_ view: NSTextView, doCommandBy selector: Selector) -> Bool {
      switch selector {
      // Shift+Return is a new line. While an input method composes, Return never arrives here: it belongs to the candidates.
      case #selector(NSResponder.insertNewline(_:)): NSApp.currentEvent?.modifierFlags.contains(.shift) == true ? false : parent.onKey(.enter)
      case #selector(NSResponder.moveUp(_:)): parent.onKey(.up)
      case #selector(NSResponder.moveDown(_:)): parent.onKey(.down)
      case #selector(NSResponder.insertTab(_:)): parent.onKey(.tab)
      case #selector(NSResponder.cancelOperation(_:)): parent.onKey(.escape)
      default: false
      }
    }

    /// Colours the mentions and the command, and says what the caret's word asks for.
    func refresh(_ view: NSTextView) {
      // Touching the text while an input method composes would break its marked text.
      if !view.hasMarkedText(), let storage = view.textStorage {
        let all = NSRange(location: 0, length: storage.length)
        storage.setAttributes(InputView.attributes, range: all)
        Self.marks?.enumerateMatches(in: storage.string, range: all) { match, _, _ in
          if let match { storage.addAttribute(.foregroundColor, value: NSColor(Palette.wisteriaInk), range: match.range) }
        }
        view.typingAttributes = InputView.attributes
      }
      report(view)
    }

    private func report(_ view: NSTextView) {
      let trigger = Self.trigger(in: view)
      // Out of the view update this may have been called in.
      DispatchQueue.main.async { [parent] in parent.onTrigger(trigger) }
    }

    private static func trigger(in view: NSTextView) -> Trigger? {
      let caret = view.selectedRange()
      guard caret.length == 0, !view.hasMarkedText() else { return nil }
      let string = view.string as NSString
      var start = caret.location
      while start > 0 {
        let character = string.character(at: start - 1)
        if let scalar = Unicode.Scalar(character), CharacterSet.whitespacesAndNewlines.contains(scalar) { break }
        start -= 1
        // Chinese has no spaces, so a mention starts at its mark wherever that stands in the word.
        if character == 0x40 {
          return Trigger(kind: .mention, query: string.substring(with: NSRange(location: start + 1, length: caret.location - start - 1)), range: NSRange(location: start, length: caret.location - start))
        }
      }
      guard start == 0, caret.location > 0, string.character(at: 0) == 0x2F else { return nil }
      return Trigger(kind: .command, query: string.substring(with: NSRange(location: 1, length: caret.location - 1)), range: NSRange(location: 0, length: caret.location))
    }
  }
}

private final class InputView: NSTextView {
  var onPaste: ((NSPasteboard) -> Bool)?
  var onFocus: ((Bool) -> Void)?

  /// The reading size on the transcript's fixed line, so a draft and the message it becomes are set alike.
  static var attributes: [NSAttributedString.Key: Any] {
    let style = NSMutableParagraphStyle()
    style.minimumLineHeight = Prose.lineHeight
    style.maximumLineHeight = Prose.lineHeight
    return [
      .font: NSFont.systemFont(ofSize: Metrics.body), .foregroundColor: NSColor(Palette.ink), .paragraphStyle: style,
      .kern: Metrics.bodyTracking, .baselineOffset: 1.5,
    ]
  }

  // Drops belong to the whole sheet, which shows where they land; the text view would insert a file's path instead.
  override var acceptableDragTypes: [NSPasteboard.PasteboardType] { [] }

  override func paste(_ sender: Any?) {
    if onPaste?(.general) != true { pasteAsPlainText(sender) }
  }

  // A panel floating over this text keeps the arrow.
  override func mouseMoved(with event: NSEvent) {
    if PanelCover.covers(event) { NSCursor.arrow.set() } else { super.mouseMoved(with: event) }
  }

  override func cursorUpdate(with event: NSEvent) {
    if PanelCover.covers(event) { NSCursor.arrow.set() } else { super.cursorUpdate(with: event) }
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    DispatchQueue.main.async { [weak self] in self?.window?.makeFirstResponder(self) }
  }

  override func becomeFirstResponder() -> Bool {
    let became = super.becomeFirstResponder()
    if became { DispatchQueue.main.async { [onFocus] in onFocus?(true) } }
    return became
  }

  override func resignFirstResponder() -> Bool {
    let resigned = super.resignFirstResponder()
    if resigned { DispatchQueue.main.async { [onFocus] in onFocus?(false) } }
    return resigned
  }
}
