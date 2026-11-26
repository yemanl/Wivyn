import AppKit
import Observation
import SwiftUI
import WivynKit

/// What a code block or a table shows. Its view watches it, so the block can grow while the reply arrives.
@MainActor @Observable final class BlockModel {
  enum Content: Equatable {
    case code(language: String?, text: String)
    case table(MarkdownTable)
    case image(alt: String, url: URL)
    case video(title: String, url: URL)
    case math(String)

    func sameKind(as other: Content) -> Bool {
      switch (self, other) {
      case (.code, .code), (.table, .table), (.image, .image), (.video, .video), (.math, .math): true
      default: false
      }
    }

    /// What a copy of the surrounding text carries for this block.
    var plain: String {
      switch self {
      case .code(_, let text): text
      case .table(let table):
        ([table.header] + table.rows).map { $0.map { String($0.characters) }.joined(separator: "\t") }.joined(separator: "\n")
      case .image(let alt, let url):
        alt.isEmpty ? url.absoluteString : "![\(alt)](\(url.absoluteString))"
      case .video(let title, let url):
        title.isEmpty ? url.absoluteString : "![\(title)](\(url.absoluteString))"
      case .math(let latex):
        "$$\n\(latex)\n$$"
      }
    }
  }

  var onLayoutChange: (@MainActor () -> Void)?
  var layoutRevision = 0
  var showingDiagramSource = false {
    didSet {
      if showingDiagramSource != oldValue {
        onLayoutChange?()
      }
    }
  }

  var content: Content {
    didSet {
      if content != oldValue { refreshPainted() }
    }
  }
  private(set) var painted: AttributedString = AttributedString()

  init(content: Content) {
    self.content = content
    refreshPainted()
  }

  private func refreshPainted() {
    if case .code(let language, let text) = content {
      painted = Highlighter.paint(text, language: language)
    } else {
      painted = AttributedString()
    }
  }
}

/// Hosting view for an embedded code block or table that passes vertical scroll gestures straight to the outer
/// transcript `NSScrollView` in one hop whenever no inner horizontal `NSScrollView` is handling them.
final class BlockHostView: NSHostingView<BlockView> {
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
}

/// A code block or a table standing in the text as one character, as wide as the line it is on. The attachment only
/// takes the room.
final class BlockAttachment: NSTextAttachment {
  let model: BlockModel
  var onHeightChange: (@MainActor () -> Void)?
  private var measuredContent: BlockModel.Content?
  private var heightsByWidth: [Int: CGFloat] = [:]
  private var lastMeasured: (width: CGFloat, height: CGFloat)?
  /// One view for the attachment's whole life, placed by `ProseView` over the room the attachment takes in the text.
  /// TextKit's own attachment views are not used: the text view does not load them for a block that arrives in a
  /// later edit, below the frame it had when it last laid out.
  @MainActor private(set) lazy var host: BlockHostView = {
    let host = BlockHostView(rootView: BlockView(model: model, measuring: false))
    host.sizingOptions = []
    return host
  }()
  @MainActor private var cachedSizer: NSHostingController<BlockView>?
  @MainActor private var sizer: NSHostingController<BlockView> {
    if let cachedSizer { return cachedSizer }
    let controller = NSHostingController(rootView: BlockView(model: model, measuring: true))
    controller.sizingOptions = []
    cachedSizer = controller
    return controller
  }

  init(model: BlockModel) {
    self.model = model
    super.init(data: nil, ofType: nil)
    // Without an image TextKit draws its document icon under the view.
    image = NSImage(size: CGSize(width: 1, height: 1))
  }

  @MainActor func bindHeightChange(_ handler: @escaping @MainActor () -> Void) {
    onHeightChange = handler
    model.onLayoutChange = { [weak self] in
      self?.invalidateHeight()
    }
  }

  @MainActor private func invalidateHeight() {
    heightsByWidth.removeAll(keepingCapacity: true)
    lastMeasured = nil
    model.layoutRevision &+= 1
    cachedSizer = nil
    onHeightChange?()
  }

  required init?(coder: NSCoder) { nil }

  /// Whether the content no longer fits the height it was laid out at.
  @MainActor var outgrown: Bool {
    guard let lastMeasured else { return false }
    return height(for: lastMeasured.width) != lastMeasured.height
  }

  @MainActor private func height(for width: CGFloat) -> CGFloat {
    let key = Int((width * 2).rounded())
    if measuredContent == model.content, let cached = heightsByWidth[key] {
      return cached
    }
    if measuredContent != model.content {
      measuredContent = model.content
      heightsByWidth.removeAll(keepingCapacity: true)
    }
    let measured = ceil(sizer.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height)
    heightsByWidth[key] = measured
    return measured
  }

  override func attachmentBounds(
    for attributes: [NSAttributedString.Key: Any], location: any NSTextLocation, textContainer: NSTextContainer?,
    proposedLineFragment: CGRect, position: CGPoint
  ) -> CGRect {
    let width = max(160, proposedLineFragment.width - position.x)
    // TextKit names no actor here, and always calls on the main thread.
    nonisolated(unsafe) let attachment = self
    return MainActor.assumeIsolated {
      let height = attachment.height(for: width)
      attachment.lastMeasured = (width, height)
      return CGRect(x: 0, y: 0, width: width, height: height)
    }
  }
}

/// An inline LaTeX formula standing inside a TextKit 2 paragraph with exact TeX baseline alignment.
final class InlineMathAttachment: NSTextAttachment {
  let latex: String
  let rendered: RenderedMath

  var plain: String { "$\(latex)$" }

  init(latex: String, rendered: RenderedMath) {
    self.latex = latex
    self.rendered = rendered
    super.init(data: nil, ofType: nil)
    self.image = rendered.image
    self.bounds = CGRect(x: 0, y: -rendered.descent, width: rendered.width, height: rendered.size.height)
  }

  required init?(coder: NSCoder) { nil }

  override func isEqual(_ object: Any?) -> Bool {
    guard let other = object as? InlineMathAttachment else { return false }
    return latex == other.latex && image === other.image && bounds == other.bounds
  }

  override var hash: Int {
    var hasher = Hasher()
    hasher.combine(latex)
    hasher.combine(bounds.width)
    hasher.combine(bounds.height)
    return hasher.finalize()
  }

  /// Builds an attributed inline math attachment or falls back to monospace when `SwiftMath` cannot parse the LaTeX.
  @MainActor static func attributed(
    latex: String,
    fontSize: CGFloat,
    codeSize: CGFloat,
    lift: CGFloat,
    color: Color,
    link: URL?,
    appearance: NSAppearance?
  ) -> NSAttributedString {
    let baseInk = NSColor(color)
    var resolvedInk = baseInk
    if let appearance {
      appearance.performAsCurrentDrawingAppearance {
        resolvedInk = baseInk.usingColorSpace(.sRGB) ?? baseInk
      }
    }
    if let rendered = MathRenderer.render(latex, fontSize: fontSize + 0.5, display: false, color: resolvedInk) {
      let mathStr = NSMutableAttributedString(attachment: InlineMathAttachment(latex: latex, rendered: rendered))
      var attrs: [NSAttributedString.Key: Any] = [
        .baselineOffset: lift,
        .foregroundColor: baseInk,
        .proseInk: baseInk,
      ]
      if let link { attrs[.link] = link }
      mathStr.addAttributes(attrs, range: NSRange(0..<mathStr.length))
      return mathStr
    }
    let fallbackInk = NSColor(Palette.codeInk)
    return NSAttributedString(string: latex, attributes: [
      .font: NSFont.monospacedSystemFont(ofSize: codeSize, weight: .regular),
      .foregroundColor: fallbackInk,
      .proseInk: fallbackInk,
      .proseCode: true,
      .baselineOffset: lift,
    ])
  }
}

struct BlockView: View {
  let model: BlockModel
  var measuring: Bool = false

  private var showDiagramSourceBinding: Binding<Bool> {
    Binding(
      get: { model.showingDiagramSource },
      set: { model.showingDiagramSource = $0 }
    )
  }

  var body: some View {
    let _ = model.layoutRevision
    switch model.content {
    case .code(let language, let text):
      if language?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "mermaid" {
        DiagramBlock(
          source: text,
          paintedSource: model.painted,
          showSource: showDiagramSourceBinding,
          measuring: measuring,
          onLayoutChange: model.onLayoutChange
        )
      } else {
        CodeBlock(language: language, text: text, painted: model.painted)
      }
    case .table(let table): TableBlock(table: table)
    case .image(let alt, let url): ImageBlock(alt: alt, url: url, onLayoutChange: model.onLayoutChange)
    case .video(let title, let url): VideoBlock(title: title, url: url, measuring: measuring, onLayoutChange: model.onLayoutChange)
    case .math(let latex): MathBlock(latex: latex)
    }
  }
}

/// Display math block (`$$...$$` / `\[...\]`): centered vector TeX with horizontal scroll for wide equations
/// and a quiet hover copy button that copies raw LaTeX.
private struct MathBlock: View {
  let latex: String
  @Environment(\.colorScheme) private var colorScheme
  @State private var hovered = false
  @State private var copied = false

  var body: some View {
    let resolvedColor = resolvedInkColor()
    let rendered = MathRenderer.render(latex, fontSize: Metrics.body + 2.5, display: true, color: resolvedColor)

    Group {
      if let rendered {
        SidewaysScroll {
          Image(nsImage: rendered.image)
            .interpolation(.high)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .frame(minWidth: Metrics.column - 16, alignment: .center)
        }
      } else {
        SidewaysScroll {
          Text(latex)
            .font(.system(size: Metrics.body - 1.5, design: .monospaced))
            .foregroundStyle(Palette.inkBody)
            .textSelection(.enabled)
            .fixedSize()
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .center)
    .background(Palette.well.opacity(0.45), in: .rect(cornerRadius: Metrics.smallRadius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
    .overlay(alignment: .topTrailing) { copyCorner }
    .scrollSafeHover { hovered = $0 }
  }

  private func resolvedInkColor() -> NSColor {
    let appearance = NSAppearance(named: colorScheme == .dark ? .darkAqua : .aqua)
    var color = NSColor(Palette.inkBody)
    appearance?.performAsCurrentDrawingAppearance {
      color = NSColor(Palette.inkBody).usingColorSpace(.sRGB) ?? NSColor(Palette.inkBody)
    }
    return color
  }

  private var copyCorner: some View {
    Button {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(latex, forType: .string)
      copied = true
      Task {
        try? await Task.sleep(for: .seconds(1.4))
        copied = false
      }
    } label: {
      Text(copied ? "已复制" : "复制 LaTeX")
        .font(.system(size: Metrics.meta))
        .foregroundStyle(Palette.ink2)
        .padding(.horizontal, 6)
        .frame(height: 20)
        .background(Palette.well, in: .rect(cornerRadius: 5))
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .padding(5)
    .opacity(hovered || copied ? 1 : 0)
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
  }
}

/// Code on an inset ground. Long lines scroll sideways instead of wrapping; the corner names the language and, under
/// the pointer, copies.
private struct CodeBlock: View {
  let language: String?
  let text: String
  let painted: AttributedString
  @State private var hovered = false
  @State private var copied = false

  var body: some View {
    SidewaysScroll {
      Text(painted)
        .font(.system(size: Metrics.body - 1.5, design: .monospaced))
        .lineSpacing(4.5)
        .foregroundStyle(Palette.inkBody)
        .textSelection(.enabled)
        .fixedSize()
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.well, in: .rect(cornerRadius: Metrics.smallRadius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(Palette.line, lineWidth: 0.5))
    .overlay(alignment: .topTrailing) { corner }
    .scrollSafeHover { hovered = $0 }
  }

  private var corner: some View {
    Button {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
      copied = true
      Task {
        try? await Task.sleep(for: .seconds(1.4))
        copied = false
      }
    } label: {
      Text(copied ? "已复制" : hovered ? "复制" : language ?? "")
        .font(.system(size: Metrics.meta))
        .foregroundStyle(hovered ? Palette.ink2 : Palette.ink4)
        .padding(.horizontal, 6)
        .frame(height: 20)
        // The label sits over the first line of code, so it carries the ground with it.
        .background(Palette.well, in: .rect(cornerRadius: 5))
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .padding(5)
    .opacity(hovered || language != nil ? 1 : 0)
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
  }
}

/// A table with hairlines under its rows and nothing else: no box, no column rules. Wider than the column, it scrolls.
private struct TableBlock: View {
  let table: MarkdownTable

  var body: some View {
    SidewaysScroll {
      Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 28, verticalSpacing: 0) {
        GridRow {
          ForEach(Array(table.header.enumerated()), id: \.offset) { column, cell in
            self.cell(cell, column: column).font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.ink3)
          }
        }
        rule(Palette.line2)
        ForEach(Array(table.rows.enumerated()), id: \.offset) { index, row in
          GridRow {
            ForEach(Array(row.enumerated()), id: \.offset) { column, cell in
              self.cell(cell, column: column).font(.system(size: Metrics.ui).monospacedDigit()).foregroundStyle(Palette.inkBody)
            }
          }
          if index < table.rows.count - 1 { rule(Palette.lineSoft) }
        }
      }
      .padding(.bottom, 1)
    }
  }

  private func rule(_ color: Color) -> some View {
    Rectangle().fill(color).frame(height: 0.5).gridCellUnsizedAxes(.horizontal)
  }

  private func cell(_ text: AttributedString, column: Int) -> some View {
    let alignment = table.alignments.indices.contains(column) ? table.alignments[column] : .leading
    // An empty cell still holds a line, so its row keeps the height and baseline of the others.
    return Text(text.characters.isEmpty ? AttributedString(" ") : text)
      .lineSpacing(4)
      .tint(Palette.wisteriaInk)
      .textSelection(.enabled)
      .multilineTextAlignment(alignment == .trailing ? .trailing : alignment == .center ? .center : .leading)
      .frame(maxWidth: 280, alignment: alignment == .trailing ? .trailing : alignment == .center ? .center : .leading)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.vertical, 7)
      .gridColumnAlignment(alignment == .trailing ? .trailing : alignment == .center ? .center : .leading)
  }
}

/// A light, language-blind highlight: comments recede, strings and keywords take one quiet colour each.
/// It is no parser; it only has to make the shape of the code readable at a glance.
enum Highlighter {
  private static let hashComments: Set<String> = ["python", "py", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml", "ruby", "rb", "r", "dockerfile", "makefile", "perl"]
  private static let plain: Set<String> = ["text", "txt", "plaintext", "console", "output", "markdown", "md"]
  private static let keywords: Set<String> = [
    "let", "var", "const", "func", "function", "def", "class", "struct", "enum", "protocol", "extension", "interface", "type",
    "import", "from", "export", "package", "return", "if", "else", "elif", "for", "while", "switch", "case", "default", "break",
    "continue", "do", "try", "catch", "throw", "throws", "finally", "except", "raise", "async", "await", "in", "of", "new",
    "nil", "null", "undefined", "true", "false", "self", "this", "super", "public", "private", "static", "final", "extends",
    "implements", "guard", "defer", "where", "as", "is", "fn", "impl", "pub", "use", "mod", "match", "mut", "go", "select",
    "range", "lambda", "pass", "with", "yield", "not", "and", "or", "then", "fi", "done", "init", "actor", "nonisolated",
  ]

  private static func pattern(hash: Bool) -> NSRegularExpression? {
    let comment = hash ? #"#[^\n]*"# : #"//[^\n]*|/\*[\s\S]*?\*/"#
    let string = #""(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`"#
    return try? NSRegularExpression(pattern: "(\(comment))|(\(string))|\\b(\\d[\\w.]*)\\b|\\b([A-Za-z_]\\w*)\\b")
  }
  private static let slashes = pattern(hash: false)
  private static let hashes = pattern(hash: true)

  private struct CacheKey: Hashable {
    let language: String
    let code: String
  }
  @MainActor private static var cache: [CacheKey: AttributedString] = [:]

  @MainActor static func paint(_ code: String, language: String?) -> AttributedString {
    let normalized = language?.lowercased() ?? ""
    if normalized.isEmpty || plain.contains(normalized) { return AttributedString(code) }
    let key = CacheKey(language: normalized, code: code)
    if let hit = cache[key] { return hit }

    var out = AttributedString(code)
    let paint = { (range: NSRange, color: Color) in
      if let range = Range(range, in: code), let lower = AttributedString.Index(range.lowerBound, within: out), let upper = AttributedString.Index(range.upperBound, within: out) {
        out[lower..<upper].swiftUI.foregroundColor = color
      }
    }

    if normalized == "diff" {
      (code as NSString).enumerateSubstrings(in: NSRange(0..<(code as NSString).length), options: .byLines) { line, range, _, _ in
        if line?.hasPrefix("+") == true { paint(range, Palette.moss) } else if line?.hasPrefix("-") == true { paint(range, Palette.roseInk) } else if line?.hasPrefix("@@") == true { paint(range, Palette.ink4) }
      }
      if cache.count >= 256 { cache.removeAll(keepingCapacity: true) }
      cache[key] = out
      return out
    }

    guard let expression = hashComments.contains(normalized) ? hashes : slashes else { return out }
    for match in expression.matches(in: code, range: NSRange(0..<(code as NSString).length)) {
      if match.range(at: 1).location != NSNotFound {
        paint(match.range, Palette.ink4)
      } else if match.range(at: 2).location != NSNotFound {
        paint(match.range, Palette.moss)
      } else if match.range(at: 3).location != NSNotFound {
        paint(match.range, Palette.fog)
      } else if keywords.contains((code as NSString).substring(with: match.range)) {
        paint(match.range, Palette.wisteriaInk)
      }
    }
    if cache.count >= 256 { cache.removeAll(keepingCapacity: true) }
    cache[key] = out
    return out
  }
}
