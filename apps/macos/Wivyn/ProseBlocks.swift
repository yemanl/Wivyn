import AppKit
import Observation
import SwiftUI
import WivynKit

/// What a code block or a table shows. Its view watches it, so the block can grow while the reply arrives.
@MainActor @Observable final class BlockModel {
  enum Content: Equatable {
    case code(language: String?, text: String)
    case table(MarkdownTable)

    func sameKind(as other: Content) -> Bool {
      switch (self, other) {
      case (.code, .code), (.table, .table): true
      default: false
      }
    }

    /// What a copy of the surrounding text carries for this block.
    var plain: String {
      switch self {
      case .code(_, let text): text
      case .table(let table):
        ([table.header] + table.rows).map { $0.map { String($0.characters) }.joined(separator: "\t") }.joined(separator: "\n")
      }
    }
  }

  var content: Content
  init(content: Content) { self.content = content }
}

/// A code block or a table standing in the text as one character, as wide as the line it is on. The attachment only
/// takes the room.
final class BlockAttachment: NSTextAttachment {
  let model: BlockModel
  private var measured: (content: BlockModel.Content, width: CGFloat, height: CGFloat)?
  /// One view for the attachment's whole life, placed by `ProseView` over the room the attachment takes in the text.
  /// TextKit's own attachment views are not used: the text view does not load them for a block that arrives in a
  /// later edit, below the frame it had when it last laid out.
  @MainActor private(set) lazy var host: NSHostingView<BlockView> = {
    let host = NSHostingView(rootView: BlockView(model: model))
    host.sizingOptions = []
    return host
  }()

  init(model: BlockModel) {
    self.model = model
    super.init(data: nil, ofType: nil)
    // Without an image TextKit draws its document icon under the view.
    image = NSImage(size: CGSize(width: 1, height: 1))
  }

  required init?(coder: NSCoder) { nil }

  /// Whether the content no longer fits the height it was laid out at.
  @MainActor var outgrown: Bool {
    guard let measured else { return false }
    return height(for: measured.width) != measured.height
  }

  @MainActor private func height(for width: CGFloat) -> CGFloat {
    NSHostingController(rootView: BlockView(model: model)).sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height
  }

  override func attachmentBounds(
    for attributes: [NSAttributedString.Key: Any], location: any NSTextLocation, textContainer: NSTextContainer?,
    proposedLineFragment: CGRect, position: CGPoint
  ) -> CGRect {
    let width = max(160, proposedLineFragment.width - position.x)
    // TextKit names no actor here, and always calls on the main thread.
    nonisolated(unsafe) let attachment = self
    return MainActor.assumeIsolated {
      let model = attachment.model
      if let measured = attachment.measured, measured.content == model.content, measured.width == width {
        return CGRect(x: 0, y: 0, width: width, height: measured.height)
      }
      let height = attachment.height(for: width)
      attachment.measured = (model.content, width, height)
      return CGRect(x: 0, y: 0, width: width, height: height)
    }
  }
}

struct BlockView: View {
  let model: BlockModel

  var body: some View {
    switch model.content {
    case .code(let language, let text): CodeBlock(language: language, text: text)
    case .table(let table): TableBlock(table: table)
    }
  }
}

/// Code on an inset ground. Long lines scroll sideways instead of wrapping; the corner names the language and, under
/// the pointer, copies.
private struct CodeBlock: View {
  let language: String?
  let text: String
  @State private var hovered = false
  @State private var copied = false

  var body: some View {
    ScrollView(.horizontal) {
      Text(Highlighter.paint(text, language: language))
        .font(.system(size: Metrics.body - 1.5, design: .monospaced))
        .lineSpacing(4.5)
        .foregroundStyle(Palette.ink)
        .textSelection(.enabled)
        .fixedSize()
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.well, in: .rect(cornerRadius: Metrics.smallRadius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(Palette.line, lineWidth: 0.5))
    .overlay(alignment: .topTrailing) { corner }
    .onHover { hovered = $0 }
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
    ScrollView(.horizontal) {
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
              self.cell(cell, column: column).font(.system(size: Metrics.ui).monospacedDigit()).foregroundStyle(Palette.ink)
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

  private static func pattern(hash: Bool) -> NSRegularExpression {
    let comment = hash ? #"#[^\n]*"# : #"//[^\n]*|/\*[\s\S]*?\*/"#
    let string = #""(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`"#
    // swiftlint:disable:next force_try
    return try! NSRegularExpression(pattern: "(\(comment))|(\(string))|\\b(\\d[\\w.]*)\\b|\\b([A-Za-z_]\\w*)\\b")
  }
  private static let slashes = pattern(hash: false)
  private static let hashes = pattern(hash: true)

  static func paint(_ code: String, language: String?) -> AttributedString {
    var out = AttributedString(code)
    let language = language?.lowercased() ?? ""
    if language.isEmpty || plain.contains(language) { return out }
    let paint = { (range: NSRange, color: Color) in
      if let range = Range(range, in: code), let lower = AttributedString.Index(range.lowerBound, within: out), let upper = AttributedString.Index(range.upperBound, within: out) {
        out[lower..<upper].swiftUI.foregroundColor = color
      }
    }

    if language == "diff" {
      (code as NSString).enumerateSubstrings(in: NSRange(0..<(code as NSString).length), options: .byLines) { line, range, _, _ in
        if line?.hasPrefix("+") == true { paint(range, Palette.moss) } else if line?.hasPrefix("-") == true { paint(range, Palette.roseInk) } else if line?.hasPrefix("@@") == true { paint(range, Palette.ink4) }
      }
      return out
    }

    let expression = hashComments.contains(language) ? hashes : slashes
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
    return out
  }
}
