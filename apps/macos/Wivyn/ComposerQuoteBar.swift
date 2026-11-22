import Foundation
import SwiftUI

struct QuoteDraft: Identifiable, Equatable, Hashable, Sendable {
  let id: UUID
  let text: String
  let sourceLabel: String?

  init(id: UUID = UUID(), text: String, sourceLabel: String? = nil) {
    self.id = id
    self.text = text
    self.sourceLabel = sourceLabel
  }
}

extension Notification.Name {
  static let wivynQuoteSelection = Notification.Name("wivyn.quoteSelection")
}

/// Formats one or more quoted excerpts as Markdown blockquotes to prepend to a submitted message.
func formattedQuotePrefix(_ quotes: [QuoteDraft]) -> String {
  let blocks: [String] = quotes.compactMap { quote in
    let trimmed = quote.text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    let normalized = trimmed
      .replacingOccurrences(of: "\r\n", with: "\n")
      .replacingOccurrences(of: "\r", with: "\n")
    let lines = normalized.components(separatedBy: "\n").map { line in
      line.isEmpty ? ">" : "> \(line)"
    }
    return lines.joined(separator: "\n")
  }
  guard !blocks.isEmpty else { return "" }
  return blocks.joined(separator: "\n\n") + "\n\n"
}

/// Displays pending quoted excerpts above the composer input, each with a subtle wisteria bar,
/// a 2-line preview, and a dismiss button.
struct ComposerQuoteBar: View {
  let quotes: [QuoteDraft]
  let onRemove: (UUID) -> Void

  var body: some View {
    if !quotes.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        ForEach(quotes) { quote in
          QuoteDraftRow(quote: quote) { onRemove(quote.id) }
            .transition(.mist(blur: 4, scale: 0.96, y: 2))
        }
      }
      .padding(.horizontal, 10)
      .padding(.top, 8)
      .padding(.bottom, 2)
      .accessibilityIdentifier("composer.quoteBar")
    }
  }
}

private struct QuoteDraftRow: View {
  let quote: QuoteDraft
  let onRemove: () -> Void

  @State private var hoveringDismiss = false

  private var preview: String {
    quote.text
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: #"\s*\n+\s*"#, with: " ", options: .regularExpression)
  }

  var body: some View {
    HStack(alignment: .top, spacing: 8) {
      RoundedRectangle(cornerRadius: 1.5)
        .fill(Palette.petal)
        .frame(width: 2.5)
        .padding(.vertical, 2)

      VStack(alignment: .leading, spacing: 2) {
        if let label = quote.sourceLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
          Text(label)
            .font(Typeface.label(Metrics.meta))
            .foregroundStyle(Palette.wisteriaInk)
            .lineLimit(1)
        }
        Text(preview)
          .font(.system(size: Metrics.ui))
          .tracking(Metrics.bodyTracking)
          .foregroundStyle(Palette.ink2)
          .lineLimit(2)
          .truncationMode(.tail)
          .fixedSize(horizontal: false, vertical: true)
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      Button(action: onRemove) {
        Image(systemName: "xmark")
          .font(.system(size: 9.5, weight: .semibold))
          .foregroundStyle(hoveringDismiss ? Palette.ink : Palette.ink3)
          .frame(width: 18, height: 18)
          .background(
            RoundedRectangle(cornerRadius: 5)
              .fill(hoveringDismiss ? Palette.hover : .clear)
          )
      }
      .buttonStyle(.plain)
      .onHover { hoveringDismiss = $0 }
      .help("移除引用")
      .accessibilityLabel("移除引用")
      .accessibilityIdentifier("composer.quote.dismiss")
    }
    .padding(.horizontal, 9)
    .padding(.vertical, 6)
    .background {
      RoundedRectangle(cornerRadius: Metrics.smallRadius).fill(Palette.well)
      RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(Palette.lineSoft, lineWidth: 0.5)
    }
  }
}
