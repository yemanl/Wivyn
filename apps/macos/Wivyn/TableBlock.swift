import AppKit
import SwiftUI
import WivynKit

/// A table with hairlines under its rows and nothing else: no box, no column rules. Column widths are measured from
/// the cell text (respecting inline `<br>` line breaks), shrink fairly to fit the reading column, and only scroll
/// sideways when even the minimum widths exceed it.
struct TableBlock: View {
  let table: MarkdownTable
  /// The width the prose column actually gives this block (personal bubbles are narrower than the reading column).
  var availableWidth: CGFloat = Metrics.column
  private let metrics: TableMetrics

  init(table: MarkdownTable, availableWidth: CGFloat = Metrics.column) {
    self.table = table
    self.availableWidth = availableWidth
    self.metrics = TableMetrics(table: table, availableWidth: availableWidth)
  }

  var body: some View {
    let columns = metrics.columns
    let widths = metrics.widths
    SidewaysScroll {
      Grid(alignment: .topLeading, horizontalSpacing: metrics.spacing, verticalSpacing: 0) {
        GridRow {
          ForEach(0..<columns, id: \.self) { column in
            cell(metrics.headerRow[column], column: column, header: true)
              .frame(width: widths[column], alignment: frameAlignment(column))
          }
        }
        rule(Palette.line2)
        ForEach(Array(metrics.rows.enumerated()), id: \.offset) { index, row in
          GridRow {
            ForEach(0..<columns, id: \.self) { column in
              cell(row[column], column: column, header: false)
                .frame(width: widths[column], alignment: frameAlignment(column))
            }
          }
          if index < metrics.rows.count - 1 { rule(Palette.lineSoft) }
        }
      }
      .frame(width: metrics.totalWidth, alignment: .leading)
      .padding(.bottom, 1)
    }
  }

  private func columnAlignment(_ column: Int) -> MarkdownTable.Alignment {
    table.alignments.indices.contains(column) ? table.alignments[column] : .leading
  }

  private func frameAlignment(_ column: Int) -> Alignment {
    switch columnAlignment(column) {
    case .trailing: .trailing
    case .center: .center
    case .leading: .leading
    }
  }

  private func rule(_ color: Color) -> some View {
    Rectangle().fill(color).frame(height: 0.5).gridCellUnsizedAxes(.horizontal)
  }

  private func cell(_ text: AttributedString, column: Int, header: Bool) -> some View {
    let alignment = columnAlignment(column)
    let multiline: TextAlignment = alignment == .trailing ? .trailing : alignment == .center ? .center : .leading
    let display = DisplayText.newlines(text)
    return Text(display.characters.isEmpty ? AttributedString(" ") : display)
      .font(header ? .system(size: Metrics.ui, weight: .medium) : .system(size: Metrics.body - 1.5).monospacedDigit())
      .foregroundStyle(header ? Palette.ink3 : Palette.inkBody)
      .lineSpacing(4)
      .tint(Palette.wisteriaInk)
      .textSelection(.enabled)
      .multilineTextAlignment(multiline)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.vertical, 9)
      .gridColumnAlignment(alignment == .trailing ? .trailing : alignment == .center ? .center : .leading)
  }
}

/// Cell display text: the typesetter's line separator becomes a newline SwiftUI `Text` lays out as a line break.
enum DisplayText {
  static func newlines(_ text: AttributedString) -> AttributedString {
    guard text.characters.contains("\u{2028}") else { return text }
    var out = text
    while let index = out.characters.firstIndex(of: "\u{2028}") {
      let next = out.characters.index(after: index)
      out.characters.replaceSubrange(index..<next, with: "\n")
    }
    return out
  }
}

/// Measures a table once per render and computes deterministic column widths for the reading column.
struct TableMetrics {
  let columns: Int
  let widths: [CGFloat]
  let spacing: CGFloat
  let headerRow: [AttributedString]
  let rows: [[AttributedString]]

  var totalWidth: CGFloat {
    widths.reduce(0, +) + spacing * CGFloat(max(0, columns - 1))
  }

  init(table: MarkdownTable, availableWidth: CGFloat = Metrics.column) {
    let headerFont = NSFont.systemFont(ofSize: Metrics.ui, weight: .medium)
    let bodyFont = NSFont.monospacedDigitSystemFont(ofSize: Metrics.body - 1.5, weight: .regular)
    let columns = max(table.alignments.count, table.header.count, table.rows.map(\.count).max() ?? 0)
    let spacing: CGFloat = columns <= 4 ? 24 : 20
    let header = (0..<columns).map { $0 < table.header.count ? table.header[$0] : AttributedString() }
    let rows = table.rows.map { row in (0..<columns).map { $0 < row.count ? row[$0] : AttributedString() } }
    self.columns = columns
    self.spacing = spacing
    self.headerRow = header
    self.rows = rows

    guard columns > 0 else {
      self.widths = []
      return
    }

    var rawWidths: [CGFloat] = []
    var natural: [CGFloat] = []
    natural.reserveCapacity(columns)
    for column in 0..<columns {
      var widest = TableMetrics.singleLineWidth(header[column], font: headerFont)
      for row in rows {
        widest = max(widest, TableMetrics.singleLineWidth(row[column], font: bodyFont))
      }
      rawWidths.append(widest)
      let slack = widest > 0 ? ceil(widest * 1.04 + 6) : 24
      natural.append(max(24, min(slack, 360)))
    }

    let width = availableWidth.isFinite && availableWidth > 0 ? availableWidth : Metrics.column
    let usable = max(120, width - spacing * CGFloat(columns - 1))
    let sum = natural.reduce(0, +)
    var result = natural
    if sum <= usable {
      let extra = usable - sum
      let total = max(1, sum)
      result = natural.map { $0 + extra * ($0 / total) }
    } else {
      let hardMins = natural.map { min($0, 52) }
      // Only prose-heavy columns (a line wider than 200pt) absorb wrapping pressure first; short columns stay whole.
      let elasticMins = natural.indices.map { index -> CGFloat in
        rawWidths[index] > 200 ? min(natural[index], 140) : natural[index]
      }
      var excess = sum - usable
      func shrink(to limits: [CGFloat]) {
        while excess > 0.05 {
          let open = (0..<columns).filter { result[$0] > limits[$0] + 0.05 }
          if open.isEmpty { break }
          let capacity = open.reduce(CGFloat(0)) { $0 + (result[$1] - limits[$1]) }
          if capacity <= excess {
            for index in open {
              excess -= result[index] - limits[index]
              result[index] = limits[index]
            }
          } else {
            let ratio = excess / capacity
            for index in open {
              result[index] -= (result[index] - limits[index]) * ratio
            }
            excess = 0
          }
        }
      }
      shrink(to: elasticMins)
      if excess > 0.05 { shrink(to: hardMins) }
    }
    self.widths = result
  }

  private static func singleLineWidth(_ text: AttributedString, font: NSFont) -> CGFloat {
    let raw = String(text.characters).replacingOccurrences(of: "\u{2028}", with: "\n")
    guard !raw.isEmpty else { return 0 }
    let attributes: [NSAttributedString.Key: Any] = [.font: font]
    var widest: CGFloat = 0
    for line in raw.split(separator: "\n", omittingEmptySubsequences: false) {
      let width = (String(line) as NSString).size(withAttributes: attributes).width
      if width > widest { widest = width }
    }
    return widest
  }
}
