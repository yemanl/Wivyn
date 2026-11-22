import AppKit
import SwiftUI
import WivynKit

/// Wivyn's words, set by TextKit 2: one text view per reply, so a selection runs across paragraphs, lists and code,
/// and arriving text is appended to the end without laying the whole reply out again.
struct Prose: NSViewRepresentable, Equatable {
  let text: String
  let live: Bool

  /// Room on both sides of the text for what is drawn past it (an inline code ground at the start of a line).
  /// The view is that much wider than the column on each side, so the words still line up with it.
  nonisolated static let bleed: CGFloat = 4
  nonisolated static let lineHeight: CGFloat = 22
  /// A reply's lines: about 1.75 of the reading size, as `Metrics` asks for Chinese. At 22 the inline code grounds of
  /// neighbouring lines were two points apart and a reply full of paths read as one block (WIVYN-116).
  nonisolated static let readingLineHeight: CGFloat = 24
  /// The space an inline code ground takes on each side of its text.
  nonisolated static let chipGap: CGFloat = 3.5

  func makeNSView(context: Context) -> ProseView { ProseView.make() }

  func updateNSView(_ view: ProseView, context: Context) { view.show(text, live: live) }

  static func dismantleNSView(_ view: ProseView, coordinator: ()) { view.stop() }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: ProseView, context: Context) -> CGSize? {
    switch proposal.width {
    case .some(let w) where w <= 0:
      return CGSize(width: 0, height: nsView.height(for: nsView.preferredWidth))
    case .some(let w) where !w.isFinite:
      return CGSize(width: .infinity, height: nsView.height(for: nsView.preferredWidth))
    case .some(let w):
      return CGSize(width: w, height: nsView.height(for: w))
    case .none:
      let ideal = Metrics.column + Prose.bleed * 2
      return CGSize(width: ideal, height: nsView.height(for: ideal))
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
  private var heightCache: [Int: CGFloat] = [:]

  var preferredWidth: CGFloat {
    bounds.width > 0 ? bounds.width : Metrics.column + Prose.bleed * 2
  }

  /// Each reply lays out its full height in place; hiding the outer transcript `NSScrollView` stops TextKit 2's
  /// `NSTextViewportLayoutController` from re-running viewport layout across every reply on every scroll pixel.
  override var enclosingScrollView: NSScrollView? { nil }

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
    clock?.invalidate()
    clock = nil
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
    // What is already there when the reply is first seen is not typed out again.
    if !started || !continues || !(live || clock != nil) || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      started = true
      shown = text.utf16.count
      render(fading: false)
    } else if clock == nil {
      last = CACurrentMediaTime()
      clock = displayLink(target: self, selector: #selector(tick))
      clock?.add(to: .main, forMode: .common)
    }
  }

  @objc private func tick(_ link: CADisplayLink) {
    let now = CACurrentMediaTime()
    let elapsed = min(now - last, 0.05)
    last = now

    // The pace follows the backlog, so bursts from the model come out as a steady flow about a quarter second behind.
    let backlog = target.utf16.count - shown
    if backlog > 0 {
      credit += max(40, Double(backlog) / 0.25) * elapsed
      let step = Int(credit)
      if step > 0 {
        credit -= Double(step)
        let from = String.Index(utf16Offset: shown, in: target)
        shown = (target.index(from, offsetBy: step, limitedBy: target.endIndex) ?? target.endIndex).utf16Offset(in: target)
        render(fading: true, at: now)
      }
    }
    paintFades(at: now)
    if shown == target.utf16.count && fades.isEmpty {
      stop()
      if !live { render(fading: false) }
    }
  }

  private func render(fading: Bool, at now: CFTimeInterval = CACurrentMediaTime()) {
    guard let storage = textStorage, let content = textContentStorage else { return }
    let prefix = String(target[..<String.Index(utf16Offset: shown, in: target)])
    let next = typesetter.set(Markdown.parse(prefix, live: live || shown < target.utf16.count))

    // Only what differs from the text on screen is replaced, so the layout above the change is kept.
    // Compare against canonical `.proseInk` so active fade alphas in `storage` do not force re-layout.
    let same = ((storage.string as NSString).commonPrefix(with: next.string, options: .literal) as NSString).length
    var keep = 0
    while keep < same {
      var old = NSRange(), new = NSRange()
      let before = storage.attributes(at: keep, effectiveRange: &old), after = next.attributes(at: keep, effectiveRange: &new)
      guard Self.sameUnfadedAttributes(before, after) else { break }
      keep = min(same, NSMaxRange(old), NSMaxRange(new))
    }
    let oldLength = storage.length
    content.performEditingTransaction {
      storage.replaceCharacters(in: NSRange(keep..<storage.length), with: next.attributedSubstring(from: NSRange(keep..<next.length)))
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

    let contentChanged = keep < oldLength || keep < next.length || !grown.isEmpty
    if fading {
      fades = fades.compactMap { fade in
        guard fade.range.location < same else { return nil }
        let clampedLength = min(fade.range.length, same - fade.range.location)
        return clampedLength > 0 ? (NSRange(location: fade.range.location, length: clampedLength), fade.began) : nil
      }
      if same < next.length { fades.append((NSRange(same..<next.length), now)) }
    } else {
      fades.removeAll()
      if shown == target.utf16.count { stop() }
    }
    if contentChanged {
      heightCache.removeAll(keepingCapacity: true)
      invalidateIntrinsicContentSize()
    }
  }

  private static func sameUnfadedAttributes(_ a: [NSAttributedString.Key: Any], _ b: [NSAttributedString.Key: Any]) -> Bool {
    var lhs = a, rhs = b
    if let base = lhs[.proseInk] { lhs[.foregroundColor] = base }
    if let base = rhs[.proseInk] { rhs[.foregroundColor] = base }
    return (lhs as NSDictionary).isEqual(to: rhs)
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
  // A panel floating over this text keeps the arrow; while scrolling, skip TextKit link/cursor hit-testing.
  override func mouseMoved(with event: NSEvent) {
    if PanelCover.covers(event) {
      NSCursor.arrow.set()
    } else if !ScrollActivity.isScrolling {
      super.mouseMoved(with: event)
    }
  }

  override func cursorUpdate(with event: NSEvent) {
    if PanelCover.covers(event) {
      NSCursor.arrow.set()
    } else if !ScrollActivity.isScrolling {
      super.cursorUpdate(with: event)
    }
  }

  override func resignFirstResponder() -> Bool {
    setSelectedRange(NSRange(location: 0, length: 0))
    return super.resignFirstResponder()
  }

  private func selectedPlainText() -> String {
    guard let storage = textStorage else { return "" }
    var out = ""
    for value in selectedRanges {
      storage.enumerateAttribute(.attachment, in: value.rangeValue) { attachment, range, _ in
        out += (attachment as? BlockAttachment)?.model.content.plain ?? (storage.string as NSString).substring(with: range)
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
    NotificationCenter.default.post(
      name: .wivynQuoteSelection,
      object: self,
      userInfo: ["text": selected]
    )
  }
}

extension NSAttributedString.Key {
  /// Canonical unfaded text colour, preserved while `.foregroundColor` fades from clear to full ink.
  static let proseInk = NSAttributedString.Key("wivyn.ink")
  /// On inline code: the fragment draws a rounded ground behind it.
  static let proseCode = NSAttributedString.Key("wivyn.code")
  /// On a quoted paragraph: one flag per enclosing quote, true where the quote goes on into the next block.
  static let proseQuote = NSAttributedString.Key("wivyn.quote")
  /// On a rule's paragraph.
  static let proseRule = NSAttributedString.Key("wivyn.rule")
}

/// A paragraph that also draws what text attributes cannot: inline code grounds, quote bars and rules.
final class ProseFragment: NSTextLayoutFragment {
  private var paragraph: NSAttributedString? { (textElement as? NSTextParagraph)?.attributedString }
  private var containerWidth: CGFloat { textLayoutManager?.textContainer?.size.width ?? layoutFragmentFrame.width }

  override var renderingSurfaceBounds: CGRect {
    super.renderingSurfaceBounds.union(CGRect(x: -layoutFragmentFrame.minX, y: 0, width: containerWidth, height: layoutFragmentFrame.height))
  }

  override func draw(at point: CGPoint, in context: CGContext) {
    defer { super.draw(at: point, in: context) }
    guard let paragraph, paragraph.length > 0 else { return }
    let left = point.x - layoutFragmentFrame.minX + Prose.bleed

    if let quotes = paragraph.attribute(.proseQuote, at: 0, effectiveRange: nil) as? [Bool] {
      let textBottom = textLineFragments.last?.typographicBounds.maxY ?? layoutFragmentFrame.height
      context.setFillColor(NSColor(Palette.line2).cgColor)
      for (depth, continues) in quotes.enumerated() {
        let bar = CGRect(x: left + CGFloat(depth) * Typesetter.quoteIndent, y: point.y, width: 2, height: continues ? layoutFragmentFrame.height : textBottom)
        context.addPath(CGPath(roundedRect: bar, cornerWidth: 1, cornerHeight: 1, transform: nil))
      }
      context.fillPath()
    }

    if paragraph.attribute(.proseRule, at: 0, effectiveRange: nil) != nil, let line = textLineFragments.first {
      context.setFillColor(NSColor(Palette.line).cgColor)
      context.fill(CGRect(x: left, y: point.y + line.typographicBounds.midY, width: containerWidth - Prose.bleed * 2, height: 0.5))
    }

    for line in textLineFragments {
      line.attributedString.enumerateAttribute(.proseCode, in: line.characterRange) { value, range, _ in
        guard value != nil, let font = line.attributedString.attribute(.font, at: range.location, effectiveRange: nil) as? NSFont else { return }
        let start = line.locationForCharacter(at: range.location).x
        let endsLine = NSMaxRange(range) >= NSMaxRange(line.characterRange)
        let end = endsLine ? line.typographicBounds.width : line.locationForCharacter(at: NSMaxRange(range)).x - Prose.chipGap
        let lift = line.attributedString.attribute(.baselineOffset, at: range.location, effectiveRange: nil) as? CGFloat ?? 0
        // Centre on the code's capital height above its baseline; the line box includes unrelated leading.
        let centre = line.typographicBounds.minY + line.glyphOrigin.y - lift - font.capHeight / 2
        let origin = CGPoint(x: point.x + line.typographicBounds.minX, y: point.y + centre)
        let chip = CGRect(x: origin.x + start - 3, y: origin.y - 9, width: end - start + 6, height: 18)
        context.addPath(CGPath(roundedRect: chip, cornerWidth: 4.5, cornerHeight: 4.5, transform: nil))
      }
    }
    context.setFillColor(NSColor(Palette.hover).cgColor)
    context.fillPath()
  }
}

/// Blocks to one attributed string. The reading sizes and the space between blocks are decided here.
@MainActor final class Typesetter {
  nonisolated static let quoteIndent: CGFloat = 16
  private static let size = Metrics.body
  private static let codeSize = Metrics.body - 1.25

  private var attachments: [Int: BlockAttachment] = [:]
  /// Attachments kept from the last pass whose content changed in this one.
  private(set) var grown: [BlockAttachment] = []

  func set(_ blocks: [MarkdownBlock]) -> NSAttributedString {
    grown = []
    let out = NSMutableAttributedString()
    for (index, block) in blocks.enumerated() {
      let next = index + 1 < blocks.count ? blocks[index + 1] : nil
      let piece = self.piece(block, at: index)

      let levels = block.list.map { $0.ordered ? 24.0 : 19.0 }
      let indent = CGFloat(block.quote) * Typesetter.quoteIndent + levels.reduce(0, +)
      let style = NSMutableParagraphStyle()
      style.headIndent = indent
      style.firstLineHeadIndent = block.leadsItem ? indent - (levels.last ?? 0) : indent
      // The marker ends just before the text, so "9." and "10." share a right edge.
      style.tabStops = [NSTextTab(textAlignment: .right, location: indent - 7), NSTextTab(textAlignment: .left, location: indent)]
      style.paragraphSpacing = gap(block, next)
      switch block.kind {
      case .paragraph, .heading:
        style.minimumLineHeight = Prose.readingLineHeight
        style.maximumLineHeight = Prose.readingLineHeight
      case .rule:
        style.minimumLineHeight = 9
        style.maximumLineHeight = 9
      case .code, .table, .image: break
      }
      var attributes: [NSAttributedString.Key: Any] = [.paragraphStyle: style]
      if block.quote > 0 {
        attributes[.proseQuote] = (1...block.quote).map { $0 <= (next?.quote ?? 0) }
      }
      piece.addAttributes(attributes, range: NSRange(0..<piece.length))
      out.append(piece)
      if next != nil { out.append(NSAttributedString(string: "\n", attributes: [.paragraphStyle: style])) }
    }
    attachments = attachments.filter { $0.key < blocks.count }
    return out
  }

  private func gap(_ block: MarkdownBlock, _ next: MarkdownBlock?) -> CGFloat {
    guard let next else { return 0 }
    switch (block.kind, next.kind) {
    case (_, .heading(let level, _)): return level <= 2 ? 22 : 18
    case (.heading, _): return 6
    case (.code, _), (_, .code), (.table, _), (_, .table), (.image, _), (_, .image), (.rule, _), (_, .rule): return 14
    default: return block.list.isEmpty || next.list.isEmpty ? 10 : 6
    }
  }

  private func piece(_ block: MarkdownBlock, at index: Int) -> NSMutableAttributedString {
    let out = NSMutableAttributedString()
    if block.leadsItem, let item = block.list.last {
      let marker = item.ordered ? "\(item.ordinal)." : "•"
      let markerInk = NSColor(Palette.ink3)
      out.append(NSAttributedString(string: "\t\(marker)\t", attributes: [
        .font: NSFont.monospacedDigitSystemFont(ofSize: Typesetter.size, weight: .regular),
        .foregroundColor: markerInk,
        .proseInk: markerInk,
        .baselineOffset: Typesetter.lift,
      ]))
    }
    switch block.kind {
    case .paragraph(let text):
      out.append(inline(text, size: Typesetter.size, weight: .regular, color: block.quote > 0 ? Palette.ink2 : Palette.ink))
    case .heading(let level, let text):
      // Headings barely grow: weight and the space above carry them.
      out.append(inline(text, size: Typesetter.size + [1.5, 0.75][min(level, 3) - 1, default: 0], weight: .semibold, color: Palette.ink))
    case .rule:
      out.append(NSAttributedString(string: " ", attributes: [.proseRule: true, .font: NSFont.systemFont(ofSize: 4)]))
    case .code(let language, let text):
      out.append(attachment(.code(language: language, text: text), at: index))
    case .table(let table):
      out.append(attachment(.table(table), at: index))
    case .image(let alt, let url):
      out.append(attachment(.image(alt: alt, url: url), at: index))
    }
    return out
  }

  /// A block still being written keeps its attachment, so its view is not rebuilt on every word.
  private func attachment(_ content: BlockModel.Content, at index: Int) -> NSAttributedString {
    if let kept = attachments[index], kept.model.content.sameKind(as: content) {
      if kept.model.content != content {
        kept.model.content = content
        grown.append(kept)
      }
      return NSAttributedString(attachment: kept)
    }
    let made = BlockAttachment(model: BlockModel(content: content))
    attachments[index] = made
    return NSAttributedString(attachment: made)
  }

  /// Lifts the text to the middle of its fixed line; TextKit otherwise rests it on the bottom.
  private static let lift: CGFloat = 2.5

  private func inline(_ text: AttributedString, size: CGFloat, weight: NSFont.Weight, color: Color) -> NSAttributedString {
    let out = NSMutableAttributedString()
    for run in text.runs {
      let intent = run.inlinePresentationIntent ?? []
      let code = intent.contains(.code)
      let weight = intent.contains(.stronglyEmphasized) ? .semibold : weight
      var font = code ? NSFont.monospacedSystemFont(ofSize: Typesetter.codeSize, weight: weight) : NSFont.systemFont(ofSize: size, weight: weight)
      if intent.contains(.emphasized) { font = NSFontManager.shared.convert(font, toHaveTrait: .italicFontMask) }
      let ink = NSColor(intent.contains(.strikethrough) ? Palette.ink3 : run.link != nil ? Palette.wisteriaInk : color)
      var attributes: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: ink,
        .proseInk: ink,
        .kern: code ? 0 : Metrics.bodyTracking,
        .baselineOffset: Typesetter.lift,
      ]
      if code { attributes[.proseCode] = true }
      if intent.contains(.strikethrough) {
        attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        attributes[.strikethroughColor] = NSColor(Palette.ink4)
      }
      if let link = run.link { attributes[.link] = link }
      let string = intent.contains(.lineBreak) ? "\u{2028}" : String(text[run.range].characters)
      out.append(NSAttributedString(string: string, attributes: attributes))
    }

    // Room for the code ground: after its last character, and after the character before it.
    out.enumerateAttribute(.proseCode, in: NSRange(0..<out.length)) { value, range, _ in
      guard value != nil else { return }
      out.addAttribute(.kern, value: Prose.chipGap, range: NSRange(location: NSMaxRange(range) - 1, length: 1))
      if range.location > 0 { out.addAttribute(.kern, value: Prose.chipGap, range: NSRange(location: range.location - 1, length: 1)) }
    }
    return out
  }
}

private extension Array {
  subscript(index: Int, default fallback: Element) -> Element { indices.contains(index) ? self[index] : fallback }
}
