import AppKit
import QuartzCore
import SwiftUI
import WivynKit

/// Wivyn's words, set by TextKit 2: one text view per reply, so a selection runs across paragraphs, lists and code,
/// and arriving text is appended to the end without laying the whole reply out again.
struct Prose: NSViewRepresentable, Equatable {
  let text: String
  let live: Bool
  var fitMaxWidth: CGFloat? = nil

  /// Room on both sides of the text for what is drawn past it (an inline code ground at the start of a line).
  /// The view is that much wider than the column on each side, so the words still line up with it.
  nonisolated static let bleed: CGFloat = 4
  /// Composer line step: natural 16pt fragments at 13pt + 5pt `Metrics.bodyLeading`.
  nonisolated static let lineHeight: CGFloat = 21
  /// A reply's extra leading between wrapped lines: natural 16pt fragments at 13pt + 6pt leading = 22pt line step,
  /// keeping glyphs and selection highlights vertically centred instead of pinned to the bottom of a fixed line box.
  nonisolated static let readingLineSpacing: CGFloat = 6.0
  /// The space an inline code chip adds beside directly adjacent CJK/Latin characters, punctuation, or spaces.
  nonisolated static let chipGap: CGFloat = 2.75
  nonisolated static let chipPunctuationGap: CGFloat = 1.0
  nonisolated static let chipSpaceGap: CGFloat = 0.5

  func makeNSView(context: Context) -> ProseIsolationContainerView { ProseIsolationContainerView() }

  func updateNSView(_ container: ProseIsolationContainerView, context: Context) {
    container.proseView.fitMaxWidth = fitMaxWidth
    container.proseView.show(text, live: live)
    container.syncFrameIfNeeded()
  }

  static func dismantleNSView(_ container: ProseIsolationContainerView, coordinator: ()) { container.proseView.stop() }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: ProseIsolationContainerView, context: Context) -> CGSize? {
    let view = nsView.proseView
    if let fitMaxWidth {
      let limit: CGFloat
      switch proposal.width {
      case .some(let w) where w > 0 && w.isFinite: limit = min(w, fitMaxWidth)
      default: limit = fitMaxWidth
      }
      return view.fittedSize(for: limit)
    }
    switch proposal.width {
    case .some(let w) where w <= 0:
      return CGSize(width: 0, height: view.height(for: view.preferredWidth))
    case .some(let w) where !w.isFinite:
      return CGSize(width: .infinity, height: view.height(for: view.preferredWidth))
    case .some(let w):
      return CGSize(width: w, height: view.height(for: w))
    case .none:
      let ideal = Metrics.column + Prose.bleed * 2
      return CGSize(width: ideal, height: view.height(for: ideal))
    }
  }
}

final class ProseView: NSTextView, NSTextLayoutManagerDelegate {
  private let typesetter = Typesetter()
  private var target = ""
  private var live = false
  private var started = false
  /// How much of `target` is on screen, in UTF-16 units. Arriving text is let out at an even pace.
  private var shown = 0
  private var credit = 0.0
  private var fades: [(range: NSRange, began: CFTimeInterval)] = []
  private var clock: CADisplayLink?
  private var last: CFTimeInterval = 0
  private var lastRenderAt: CFTimeInterval = 0
  private var lastFadeAt: CFTimeInterval = 0
  var fitMaxWidth: CGFloat?
  private var heightCache: [Int: CGFloat] = [:]
  private var lastReportedHeight: CGFloat = -1
  private var lastReportedWidth: CGFloat = -1
  private var pendingIntrinsicInvalidation = false
  private var scrollObserverId: UUID?
  private var lastCursorPoint: CGPoint?

  var preferredWidth: CGFloat {
    bounds.width > 0 ? bounds.width : Metrics.column + Prose.bleed * 2
  }

  /// Each reply lays out its full height in place; hiding the outer transcript `NSScrollView` stops TextKit 2's
  /// `NSTextViewportLayoutController` from re-running viewport layout across every reply on every scroll pixel.
  override var enclosingScrollView: NSScrollView? { nil }

  override var needsUpdateConstraints: Bool {
    get { super.needsUpdateConstraints }
    set { if !(newValue && ScrollActivity.isScrolling) { super.needsUpdateConstraints = newValue } }
  }

  override func updateTrackingAreas() {
    guard !ScrollActivity.isScrolling else { return }
    super.updateTrackingAreas()
  }

  override func resetCursorRects() {
    guard !ScrollActivity.isScrolling else { return }
    super.resetCursorRects()
  }

  /// Forward scroll gestures directly to the enclosing page `NSScrollView`, skipping `NSTextView`'s per-event
  /// autoscroll and viewport responder work.
  override func scrollWheel(with event: NSEvent) {
    var ancestor = superview
    while let view = ancestor {
      if let scroll = view as? NSScrollView {
        scroll.scrollWheel(with: event)
        return
      }
      ancestor = view.superview
    }
    super.scrollWheel(with: event)
  }

  /// Expose embedded SwiftUI block hosts (video players, images, diagrams, code blocks) to VoiceOver and AX drivers.
  override func accessibilityChildren() -> [Any]? {
    let base = super.accessibilityChildren() ?? []
    let hosts = subviews.filter { $0 is BlockHostView }
    guard !hosts.isEmpty else { return base.isEmpty ? nil : base }
    return base + hosts
  }

  static func make() -> ProseView {
    let view = ProseView(usingTextLayoutManager: true)
    view.isEditable = false
    view.isSelectable = true
    view.drawsBackground = false
    view.isVerticallyResizable = false
    view.isHorizontallyResizable = false
    view.textContainerInset = .zero
    view.textContainer?.lineFragmentPadding = Prose.bleed
    view.textContainer?.widthTracksTextView = false
    view.selectedTextAttributes = [.backgroundColor: NSColor(Palette.select)]
    view.linkTextAttributes = [
      .underlineStyle: NSUnderlineStyle.single.rawValue,
      .underlineColor: NSColor(Palette.petal).withAlphaComponent(0.55),
      .cursor: NSCursor.pointingHand,
    ]
    view.textLayoutManager?.delegate = view
    view.setAccessibilityIdentifier("transcript.wivyn")
    return view
  }

  // MARK: Showing text

  func stop() {
    stopClock()
    if let scrollObserverId {
      ScrollActivity.removeObserver(scrollObserverId)
      self.scrollObserverId = nil
    }
    pendingIntrinsicInvalidation = false
  }

  private func stopClock() {
    clock?.invalidate()
    clock = nil
  }

  private func ensureScrollObserver() {
    guard scrollObserverId == nil else { return }
    scrollObserverId = ScrollActivity.addObserver { [weak self] scrolling in
      guard let self, !scrolling, self.pendingIntrinsicInvalidation else { return }
      self.pendingIntrinsicInvalidation = false
      self.invalidateIntrinsicContentSizeIfHeightChanged(force: true)
    }
  }

  private func invalidateIntrinsicContentSizeIfHeightChanged(force: Bool = false) {
    if ScrollActivity.isScrolling {
      pendingIntrinsicInvalidation = true
      ensureScrollObserver()
      return
    }
    if let fitMaxWidth {
      let limit = bounds.width > 0 ? min(bounds.width, fitMaxWidth) : fitMaxWidth
      let measured = fittedSize(for: limit)
      if force || abs(measured.height - lastReportedHeight) > 0.5 || abs(measured.width - lastReportedWidth) > 0.5 {
        lastReportedHeight = measured.height
        lastReportedWidth = measured.width
        invalidateIntrinsicContentSize()
        superview?.invalidateIntrinsicContentSize()
      }
      return
    }
    let measured = height(for: preferredWidth)
    if force || abs(measured - lastReportedHeight) > 0.5 {
      lastReportedHeight = measured
      invalidateIntrinsicContentSize()
      superview?.invalidateIntrinsicContentSize()
    }
  }

  func show(_ text: String, live: Bool) {
    let wasLive = self.live
    self.live = live
    if text == target && started {
      if wasLive && !live && shown == target.utf16.count && clock == nil {
        render(fading: false)
      }
      return
    }
    let continues = started && text.utf16.prefix(shown).elementsEqual(target.utf16.prefix(shown))
    target = text
    // What is already there when the reply is first seen (or while offscreen for measurement) is not typed out again.
    if !started || !continues || !(live || clock != nil) || window == nil || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      stopClock()
      started = true
      shown = text.utf16.count
      render(fading: false)
    } else if clock == nil {
      last = CACurrentMediaTime()
      lastRenderAt = 0
      lastFadeAt = 0
      let maxHz = max(60, window?.screen?.maximumFramesPerSecond ?? NSScreen.main?.maximumFramesPerSecond ?? 120)
      let link = displayLink(target: self, selector: #selector(tick))
      link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: Float(maxHz), preferred: Float(maxHz))
      link.add(to: .main, forMode: .common)
      clock = link
    }
  }

  @objc private func tick(_ link: CADisplayLink) {
    let now = CACurrentMediaTime()
    if ScrollActivity.isScrolling { last = now; return }
    let elapsed = min(now - last, 0.05)
    last = now

    // Pace Markdown re-parse & typesetting at ~30Hz while keeping poured-ink alpha fades silky at ~60Hz.
    let backlog = target.utf16.count - shown
    if backlog > 0 {
      credit += max(40, Double(backlog) / 0.25) * elapsed
      let step = Int(credit)
      if step > 0, (now - lastRenderAt >= 0.032 || step >= backlog) {
        credit -= Double(step)
        lastRenderAt = now
        let from = String.Index(utf16Offset: shown, in: target)
        shown = (target.index(from, offsetBy: step, limitedBy: target.endIndex) ?? target.endIndex).utf16Offset(in: target)
        render(fading: true, at: now)
      }
    }
    if !fades.isEmpty, now - lastFadeAt >= 0.0155 {
      lastFadeAt = now
      paintFades(at: now)
    }
    if shown == target.utf16.count && fades.isEmpty {
      stopClock()
      if !live { render(fading: false) }
    }
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    if started { render(fading: false) }
  }

  private func render(fading: Bool, at now: CFTimeInterval = CACurrentMediaTime()) {
    guard let storage = textStorage, let content = textContentStorage else { return }
    let prefix = String(target[..<String.Index(utf16Offset: shown, in: target)])
    let oldLength = storage.length
    let update = typesetter.setIncremental(
      Markdown.parse(prefix, live: live || shown < target.utf16.count),
      appearance: effectiveAppearance,
      storageLength: oldLength
    )
    let prefixUTF16 = min(update.unchangedPrefixUTF16, oldLength)
    let tail = update.tail

    // Only what differs from the text on screen is replaced, so the layout above the change is kept.
    // Settled prefix blocks already matched by `Typesetter.blockCache` are skipped in O(1).
    let tailSame: Int
    if prefixUTF16 == oldLength || tail.length == 0 {
      tailSame = 0
    } else {
      let storageTail = (storage.string as NSString).substring(from: prefixUTF16) as NSString
      tailSame = (storageTail.commonPrefix(with: tail.string, options: .literal) as NSString).length
    }
    let same = prefixUTF16 + tailSame
    var keep = prefixUTF16
    while keep < same {
      var old = NSRange(), new = NSRange()
      let before = storage.attributes(at: keep, effectiveRange: &old)
      let after = tail.attributes(at: keep - prefixUTF16, effectiveRange: &new)
      guard Self.sameUnfadedAttributes(before, after) else { break }
      keep = min(same, NSMaxRange(old), prefixUTF16 + NSMaxRange(new))
    }
    let tailReplaceStart = keep - prefixUTF16
    content.performEditingTransaction {
      if keep < oldLength || tailReplaceStart < tail.length {
        let replacement = tailReplaceStart == 0
          ? tail
          : tail.attributedSubstring(from: NSRange(tailReplaceStart..<tail.length))
        storage.replaceCharacters(in: NSRange(keep..<storage.length), with: replacement)
      }
      if !fading {
        for fade in fades {
          let preserved = NSIntersectionRange(fade.range, NSRange(0..<min(keep, storage.length)))
          guard preserved.length > 0 else { continue }
          storage.enumerateAttribute(.proseInk, in: preserved) { value, subrange, _ in
            if let base = value as? NSColor { storage.addAttribute(.foregroundColor, value: base, range: subrange) }
          }
        }
      }
    }

    // A block that grew in place (a code block still being written) keeps its view; the line is laid out again only when it needs a new height.
    let grown = typesetter.grown.filter(\.outgrown)
    if !grown.isEmpty {
      storage.enumerateAttribute(.attachment, in: NSRange(0..<min(keep, storage.length))) { value, range, _ in
        guard let block = value as? BlockAttachment, grown.contains(where: { $0 === block }), let range = textRange(range) else { return }
        textLayoutManager?.invalidateLayout(for: range)
      }
    }

    let contentChanged = keep < oldLength || keep < update.totalLength || !grown.isEmpty
    if fading {
      fades = fades.compactMap { fade in
        guard fade.range.location < same else { return nil }
        let clampedLength = min(fade.range.length, same - fade.range.location)
        return clampedLength > 0 ? (NSRange(location: fade.range.location, length: clampedLength), fade.began) : nil
      }
      if same < update.totalLength { fades.append((NSRange(same..<update.totalLength), now)) }
    } else {
      fades.removeAll()
      if shown == target.utf16.count { stopClock() }
    }
    if contentChanged {
      heightCache.removeAll(keepingCapacity: true)
      if fading {
        invalidateIntrinsicContentSizeIfHeightChanged(force: false)
      } else {
        lastReportedHeight = -1
        invalidateIntrinsicContentSizeIfHeightChanged(force: true)
      }
    }
  }

  private static func sameUnfadedAttributes(_ a: [NSAttributedString.Key: Any], _ b: [NSAttributedString.Key: Any]) -> Bool {
    guard a.count == b.count else { return false }
    let aHasInk = a[.proseInk] != nil
    let bHasInk = b[.proseInk] != nil
    for (key, aVal) in a {
      if key == .foregroundColor, aHasInk, bHasInk { continue }
      guard let bVal = b[key] else { return false }
      let aObj = aVal as AnyObject
      let bObj = bVal as AnyObject
      if aObj === bObj { continue }
      guard aObj.isEqual(bObj) else { return false }
    }
    return true
  }

  /// New words come in from clear to ink over a moment, which is what makes arriving text feel poured, not typed.
  /// Driven through `NSTextStorage` inside `performEditingTransaction` because AppKit's TextKit 2 surface cache
  /// (`_NSTextRenderingSurfacesGroupView`) does not redraw already-ended paragraph fragments on `NSTextLayoutManager`
  /// rendering-attribute changes alone.
  private func paintFades(at now: CFTimeInterval) {
    guard let storage = textStorage, let content = textContentStorage else { return }
    let length = storage.length
    guard length > 0, !fades.isEmpty else {
      fades.removeAll()
      return
    }
    effectiveAppearance.performAsCurrentDrawingAppearance {
      content.performEditingTransaction {
        for fade in fades {
          let range = NSIntersectionRange(fade.range, NSRange(0..<length))
          guard range.length > 0 else { continue }
          let progress = (now - fade.began) / 0.3
          storage.enumerateAttribute(.proseInk, in: range) { value, subrange, _ in
            guard let base = value as? NSColor else { return }
            if progress >= 1 {
              storage.addAttribute(.foregroundColor, value: base, range: subrange)
            } else {
              let t = max(0, progress)
              let alpha = t * (2 - t)
              storage.addAttribute(.foregroundColor, value: base.withAlphaComponent(base.alphaComponent * alpha), range: subrange)
            }
          }
        }
      }
    }
    fades.removeAll { now - $0.began >= 0.3 || $0.range.location >= length }
    needsDisplay = true
  }

  private func textRange(_ range: NSRange) -> NSTextRange? {
    guard let manager = textLayoutManager,
      let start = manager.location(manager.documentRange.location, offsetBy: range.location),
      let end = manager.location(start, offsetBy: range.length)
    else { return nil }
    return NSTextRange(location: start, end: end)
  }

  // MARK: Size

  func height(for width: CGFloat) -> CGFloat {
    let clamped = max(160, width)
    let key = Int((clamped * 2).rounded())
    if let cached = heightCache[key] { return cached }
    guard let manager = textLayoutManager, let container = textContainer else { return 0 }
    if abs(container.size.width - clamped) > 0.25 {
      container.size = CGSize(width: clamped, height: 0)
    }
    manager.ensureLayout(for: manager.documentRange)
    placeBlocks()
    let measured = ceil(manager.usageBoundsForTextContainer.maxY)
    heightCache[key] = measured
    return measured
  }

  /// SwiftUI asks for the height at several widths and may ask about a narrow one last; the words are set for the
  /// width the view actually gets, not for the last one asked about.
  override func setFrameSize(_ size: NSSize) {
    let previousWidth = bounds.width
    super.setFrameSize(size)
    guard size.width > 0, let container = textContainer else { return }
    if abs(container.size.width - size.width) > 0.25 {
      container.size = CGSize(width: size.width, height: 0)
      if let manager = textLayoutManager {
        manager.ensureLayout(for: manager.documentRange)
      }
      placeBlocks()
    } else if abs(previousWidth - size.width) > 0.25 {
      placeBlocks()
    }
  }

  /// Puts each code block, table and image over the room its attachment takes.
  private func placeBlocks() {
    guard let storage = textStorage, let manager = textLayoutManager else { return }
    var placed: [NSView] = []
    storage.enumerateAttribute(.attachment, in: NSRange(0..<storage.length)) { value, range, _ in
      guard let block = value as? BlockAttachment, let location = textRange(range)?.location,
        let fragment = manager.textLayoutFragment(for: location)
      else { return }
      block.bindHeightChange { [weak self, weak block] in
        guard let self, let block else { return }
        self.invalidateAttachment(block)
      }
      let origin = fragment.layoutFragmentFrame.origin
      let frame = fragment.frameForTextAttachment(at: location).offsetBy(dx: origin.x, dy: origin.y)
      if block.host.superview !== self { addSubview(block.host) }
      if block.host.frame != frame { block.host.frame = frame }
      placed.append(block.host)
    }
    for view in subviews where view is NSHostingView<BlockView> && !placed.contains(view) { view.removeFromSuperview() }
  }

  private func invalidateAttachment(_ target: BlockAttachment) {
    guard let storage = textStorage else { return }
    var invalidated = false
    storage.enumerateAttribute(.attachment, in: NSRange(0..<storage.length)) { value, range, stop in
      guard (value as? BlockAttachment) === target, let textRange = textRange(range) else { return }
      textLayoutManager?.invalidateLayout(for: textRange)
      invalidated = true
      stop.pointee = true
    }
    if invalidated {
      heightCache.removeAll(keepingCapacity: true)
      lastReportedHeight = -1
      if let manager = textLayoutManager {
        manager.ensureLayout(for: manager.documentRange)
      }
      placeBlocks()
      invalidateIntrinsicContentSize()
    }
  }

  nonisolated func textLayoutManager(
    _ textLayoutManager: NSTextLayoutManager, textLayoutFragmentFor location: any NSTextLocation, in textElement: NSTextElement
  ) -> NSTextLayoutFragment {
    ProseFragment(textElement: textElement, range: textElement.elementRange)
  }

  // MARK: Selection

  /// A selection belongs to the reply being read; leaving it for another clears it, so two replies never both look selected.
  /// Handles hover cursors locally via TextKit 2 without calling `super.mouseMoved(with:)`, which invokes
  /// `+[NSWindow windowNumberAtPoint:belowWindowWithWindowNumber:]` and blocks the main thread on WindowServer IPC.
  override func mouseMoved(with event: NSEvent) {
    guard !ScrollActivity.isScrolling else { return }
    if PanelCover.covers(event) {
      NSCursor.arrow.set()
      return
    }
    updateLocalCursor(for: event, force: false)
  }

  override func cursorUpdate(with event: NSEvent) {
    guard !ScrollActivity.isScrolling else { return }
    if PanelCover.covers(event) {
      NSCursor.arrow.set()
      return
    }
    updateLocalCursor(for: event, force: true)
  }

  override func mouseExited(with event: NSEvent) {
    lastCursorPoint = nil
    super.mouseExited(with: event)
  }

  private func updateLocalCursor(for event: NSEvent, force: Bool) {
    let pt = convert(event.locationInWindow, from: nil)
    guard !visibleRect.isEmpty, visibleRect.contains(pt) else { return }
    if !force, let last = lastCursorPoint, hypot(pt.x - last.x, pt.y - last.y) < 2.0 {
      return
    }
    lastCursorPoint = pt
    if isPointOverLink(pt) {
      NSCursor.pointingHand.set()
    } else {
      NSCursor.iBeam.set()
    }
  }

  private func isPointOverLink(_ point: CGPoint) -> Bool {
    guard let manager = textLayoutManager,
          let content = textContentStorage,
          let storage = textStorage,
          storage.length > 0
    else { return false }
    let containerPoint = CGPoint(x: point.x - textContainerOrigin.x, y: point.y - textContainerOrigin.y)
    guard let fragment = manager.textLayoutFragment(for: containerPoint) else { return false }
    let fragOrigin = fragment.layoutFragmentFrame.origin
    let localY = containerPoint.y - fragOrigin.y
    for line in fragment.textLineFragments {
      guard line.typographicBounds.minY <= localY && localY <= line.typographicBounds.maxY else { continue }
      let linePoint = CGPoint(x: containerPoint.x - fragOrigin.x, y: localY)
      guard line.typographicBounds.contains(linePoint) else { return false }
      let charOffset = line.characterIndex(for: linePoint)
      let baseOffset = content.offset(from: content.documentRange.location, to: fragment.rangeInElement.location)
      let index = baseOffset + charOffset
      guard index >= 0 && index < storage.length else { return false }
      return storage.attribute(.link, at: index, effectiveRange: nil) != nil
    }
    return false
  }

  override func resignFirstResponder() -> Bool {
    setSelectedRange(NSRange(location: 0, length: 0))
    NotificationCenter.default.post(name: .wivynSelectionChanged, object: self, userInfo: nil)
    return super.resignFirstResponder()
  }

  override func mouseDown(with event: NSEvent) {
    // Embedded block hosts (tables, math, media) do not accept first responder, so mouseDown
    // bubbles here without NSWindow promoting ProseView; claim first responder so selection
    // draws with Palette.select instead of the unfocused system grey and clears on blur.
    if window?.firstResponder !== self {
      window?.makeFirstResponder(self)
    }
    NotificationCenter.default.post(name: .wivynSelectionChanged, object: self, userInfo: nil)
    super.mouseDown(with: event)
    // NSTextView tracks drag-selection in a modal loop inside super.mouseDown and consumes mouseUp.
    publishSelectionPopover()
  }

  override func mouseUp(with event: NSEvent) {
    super.mouseUp(with: event)
    publishSelectionPopover()
  }

  override func keyUp(with event: NSEvent) {
    super.keyUp(with: event)
    if event.modifierFlags.contains(.shift) || event.keyCode == 53 { // Shift+Arrow or Esc
      publishSelectionPopover()
    }
  }

  private func publishSelectionPopover() {
    let selected = selectedPlainText().trimmingCharacters(in: .whitespacesAndNewlines)
    guard !selected.isEmpty, selectedRange().length > 0 else {
      NotificationCenter.default.post(name: .wivynSelectionChanged, object: self, userInfo: nil)
      return
    }
    var actualRange = NSRange(location: 0, length: 0)
    var screenRect = firstRect(forCharacterRange: selectedRange(), actualRange: &actualRange)
    if screenRect.width == 0 && screenRect.height == 0, let win = window {
      let winPt = win.mouseLocationOutsideOfEventStream
      let screenPt = win.convertPoint(toScreen: winPt)
      screenRect = CGRect(x: screenPt.x - 40, y: screenPt.y - 10, width: 80, height: 20)
    }
    let payload = SelectionPopoverPayload(text: selected, screenRect: screenRect)
    NotificationCenter.default.post(
      name: .wivynSelectionChanged,
      object: self,
      userInfo: ["payload": payload]
    )
  }

  private func selectedPlainText() -> String {
    guard let storage = textStorage else { return "" }
    var out = ""
    for value in selectedRanges {
      storage.enumerateAttribute(.attachment, in: value.rangeValue) { attachment, range, _ in
        if let block = attachment as? BlockAttachment {
          out += block.model.content.plain
        } else if let math = attachment as? InlineMathAttachment {
          out += math.plain
        } else {
          out += (storage.string as NSString).substring(with: range)
        }
      }
    }
    return out.replacingOccurrences(of: "\u{2028}", with: "\n")
      .replacingOccurrences(of: #"(?m)^\t(\S+)\t"#, with: "$1 ", options: .regularExpression)
  }

  /// Copies what was written: code and tables as their text, list markers without the tabs that align them.
  override func copy(_ sender: Any?) {
    guard textStorage != nil else { return }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(selectedPlainText(), forType: .string)
  }

  override func menu(for event: NSEvent) -> NSMenu? {
    let base = super.menu(for: event)
    let selected = selectedPlainText().trimmingCharacters(in: .whitespacesAndNewlines)
    guard !selected.isEmpty else { return base }
    let menu = base ?? NSMenu()
    let item = NSMenuItem(title: "引用到输入框", action: #selector(quoteSelection(_:)), keyEquivalent: "")
    item.target = self
    item.representedObject = selected
    if !menu.items.isEmpty { menu.insertItem(.separator(), at: 0) }
    menu.insertItem(item, at: 0)
    return menu
  }

  @objc private func quoteSelection(_ sender: NSMenuItem) {
    let selected = (sender.representedObject as? String)
      ?? selectedPlainText().trimmingCharacters(in: .whitespacesAndNewlines)
    guard !selected.isEmpty else { return }
    var info: [String: Any] = ["text": selected]
    if selectedRange().length > 0 {
      var actualRange = NSRange(location: 0, length: 0)
      let screenRect = firstRect(forCharacterRange: selectedRange(), actualRange: &actualRange)
      if screenRect.width > 0 || screenRect.height > 0 {
        info["screenRect"] = NSValue(rect: screenRect)
      }
    }
    NotificationCenter.default.post(name: .wivynSelectionChanged, object: self, userInfo: nil)
    NotificationCenter.default.post(
      name: .wivynQuoteSelection,
      object: self,
      userInfo: info
    )
  }
}

/// One enclosing blockquote level's boundary state for continuous bar & surface drawing.
struct ProseQuoteLevel: Sendable {
  let starts: Bool
  let continues: Bool
}

extension NSAttributedString.Key {
  /// Canonical unfaded text colour, preserved while `.foregroundColor` fades from clear to full ink.
  static let proseInk = NSAttributedString.Key("wivyn.ink")
  /// On inline code: the fragment draws a rounded ground behind it.
  static let proseCode = NSAttributedString.Key("wivyn.code")
  /// On a quoted paragraph: one entry per enclosing quote level, marking start/continuation across blocks.
  static let proseQuote = NSAttributedString.Key("wivyn.quote")
  /// On a rule's paragraph.
  static let proseRule = NSAttributedString.Key("wivyn.rule")
}

/// A paragraph that also draws what text attributes cannot: inline code grounds, quote bars and rules.
final class ProseFragment: NSTextLayoutFragment {
  private var paragraph: NSAttributedString? { (textElement as? NSTextParagraph)?.attributedString }
  private var containerWidth: CGFloat { textLayoutManager?.textContainer?.size.width ?? layoutFragmentFrame.width }

  override var renderingSurfaceBounds: CGRect {
    super.renderingSurfaceBounds.union(CGRect(x: -layoutFragmentFrame.minX, y: -4, width: containerWidth, height: layoutFragmentFrame.height + 8))
  }

  override func draw(at point: CGPoint, in context: CGContext) {
    defer { super.draw(at: point, in: context) }
    guard let paragraph, paragraph.length > 0 else { return }
    let left = point.x - layoutFragmentFrame.minX + Prose.bleed
    let contentWidth = containerWidth - Prose.bleed * 2

    if let quotes = paragraph.attribute(.proseQuote, at: 0, effectiveRange: nil) as? [ProseQuoteLevel], !quotes.isEmpty {
      let textBottom = textLineFragments.last?.typographicBounds.maxY ?? layoutFragmentFrame.height
      let outer = quotes[0]
      let topPad: CGFloat = outer.starts ? 3 : 0
      let bottomY = outer.continues ? point.y + layoutFragmentFrame.height : point.y + textBottom + 3
      let tintRect = CGRect(x: left, y: point.y - topPad, width: contentWidth, height: max(0, bottomY - (point.y - topPad)))
      context.saveGState()
      context.setFillColor(NSColor(Palette.quoteFill).cgColor)
      context.addPath(CGPath(roundedRect: tintRect, cornerWidth: 4, cornerHeight: 4, transform: nil))
      context.fillPath()
      context.restoreGState()

      for (depth, level) in quotes.enumerated() {
        let barTop = level.starts ? point.y - (depth == 0 ? 3 : 1) : point.y
        let barBottom = level.continues ? point.y + layoutFragmentFrame.height : point.y + textBottom + (depth == 0 ? 3 : 1)
        let barWidth: CGFloat = depth == 0 ? 2 : 1.5
        let bar = CGRect(x: left + CGFloat(depth) * Typesetter.quoteIndent, y: barTop, width: barWidth, height: max(0, barBottom - barTop))
        context.setFillColor(NSColor(depth == 0 ? Palette.quoteBar : Palette.line2).cgColor)
        context.addPath(CGPath(roundedRect: bar, cornerWidth: barWidth / 2, cornerHeight: barWidth / 2, transform: nil))
        context.fillPath()
      }
    }

    if paragraph.attribute(.proseRule, at: 0, effectiveRange: nil) != nil, let line = textLineFragments.first {
      context.setFillColor(NSColor(Palette.line2).cgColor)
      context.fill(CGRect(x: left, y: point.y + line.typographicBounds.midY, width: contentWidth, height: 0.5))
    }

    var chipPaths: [CGRect] = []
    for line in textLineFragments {
      line.attributedString.enumerateAttribute(.proseCode, in: line.characterRange) { value, range, _ in
        guard value != nil, let font = line.attributedString.attribute(.font, at: range.location, effectiveRange: nil) as? NSFont else { return }
        let start = line.locationForCharacter(at: range.location).x
        let endsLine = NSMaxRange(range) >= NSMaxRange(line.characterRange)
        let trailingKern = (line.attributedString.attribute(.kern, at: NSMaxRange(range) - 1, effectiveRange: nil) as? CGFloat) ?? 0
        let end = endsLine ? line.typographicBounds.width : line.locationForCharacter(at: NSMaxRange(range)).x - trailingKern
        let lift = line.attributedString.attribute(.baselineOffset, at: range.location, effectiveRange: nil) as? CGFloat ?? 0
        // Centre on the code's capital height above its baseline; the line box includes unrelated leading.
        let centre = line.typographicBounds.minY + line.glyphOrigin.y - lift - font.capHeight / 2
        let origin = CGPoint(x: point.x + line.typographicBounds.minX, y: point.y + centre)
        let chip = CGRect(x: origin.x + start - 3, y: origin.y - 8, width: max(8, end - start + 6), height: 16)
        chipPaths.append(chip)
      }
    }
    if !chipPaths.isEmpty {
      context.saveGState()
      context.setFillColor(NSColor(Palette.codeFill).cgColor)
      for chip in chipPaths {
        context.addPath(CGPath(roundedRect: chip, cornerWidth: 4, cornerHeight: 4, transform: nil))
      }
      context.fillPath()
      context.setStrokeColor(NSColor(Palette.codeBorder).cgColor)
      context.setLineWidth(0.5)
      for chip in chipPaths {
        let inset = chip.insetBy(dx: 0.25, dy: 0.25)
        context.addPath(CGPath(roundedRect: inset, cornerWidth: 3.75, cornerHeight: 3.75, transform: nil))
      }
      context.strokePath()
      context.restoreGState()
    }
  }
}

