import AppKit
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
  static let wivynSelectionChanged = Notification.Name("wivyn.selectionChanged")
}

struct SelectionPopoverPayload: Equatable {
  let text: String
  let screenRect: CGRect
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
  @Environment(\.flightCoordinator) private var flightCoordinator

  var body: some View {
    if !quotes.isEmpty {
      let hidingLastForFlight = flightCoordinator?.activeQuoteId != nil
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(quotes.enumerated()), id: \.element.id) { idx, quote in
          let isIncomingFlightRow = hidingLastForFlight && idx == quotes.count - 1
          QuoteDraftRow(quote: quote) { onRemove(quote.id) }
            .opacity(isIncomingFlightRow ? 0 : 1)
            .transition(.asymmetric(
              insertion: .opacity,
              removal: .opacity.combined(with: .scale(scale: 0.94, anchor: .center))
            ))
        }
      }
      .padding(.horizontal, 10)
      .padding(.top, 8)
      .padding(.bottom, 2)
      .clipped()
      .accessibilityIdentifier("composer.quoteBar")
    }
  }
}

private struct QuoteDraftRow: View {
  let quote: QuoteDraft
  let onRemove: () -> Void

  @State private var hoveringDismiss = false
  @State private var dismissing = false
  @State private var dismissTask: Task<Void, Never>?

  private var preview: String {
    quote.text
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: #"\s*\n+\s*"#, with: " ", options: .regularExpression)
  }

  private func triggerDismiss() {
    guard !dismissing else { return }
    if Motion.reduce {
      onRemove()
      return
    }
    withAnimation(Motion.easeIn(0.13)) {
      dismissing = true
    }
    dismissTask?.cancel()
    dismissTask = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(120))
      guard !Task.isCancelled else { return }
      onRemove()
    }
  }

  var body: some View {
    HStack(alignment: .top, spacing: 8) {
      RoundedRectangle(cornerRadius: 0.75)
        .fill(Palette.petal)
        .frame(width: 1.5)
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

      Button(action: triggerDismiss) {
        WivynIcon(
          .x,
          size: 11.5,
          color: hoveringDismiss ? Palette.ink : Palette.ink3,
          background: hoveringDismiss ? Palette.hover : Palette.well,
          active: hoveringDismiss
        )
        .rotationEffect(.degrees(hoveringDismiss ? 90 : 0))
        .frame(width: 18, height: 18)
          .background(
            RoundedRectangle(cornerRadius: 5, style: .continuous)
              .fill(hoveringDismiss ? Palette.hover : .clear)
          )
      }
      .buttonStyle(Squish(small: true))
      .onHover { hoveringDismiss = $0 }
      .animation(Motion.responseSpring(response: 0.24, dampingFraction: 0.78), value: hoveringDismiss)
      .help("移除引用")
      .accessibilityLabel("移除引用")
      .accessibilityIdentifier("composer.quote.dismiss")
    }
    .padding(.horizontal, 9)
    .padding(.vertical, 6)
    .fixedSize(horizontal: false, vertical: true)
    .background(Palette.well.opacity(0.72), in: .rect(cornerRadius: Metrics.smallRadius))
    .scaleEffect(x: dismissing ? 0.94 : 1.0, y: dismissing ? 0.84 : 1.0, anchor: .center)
    .offset(y: dismissing ? -3 : 0)
    .opacity(dismissing ? 0 : 1)
    .onDisappear {
      dismissTask?.cancel()
      dismissTask = nil
    }
  }
}

/// Floating selection pill that appears directly above highlighted text in a reply,
/// offering instant one-click Quote (with exact-origin flight) and Copy (with symbolEffect checkmark).
struct SelectionActionPill: View {
  let text: String
  let anchorRect: CGRect
  let containerSize: CGSize
  let onQuote: (CGPoint) -> Void
  let onDismiss: () -> Void

  @State private var appeared = false
  @State private var copied = false
  @State private var hoveringQuote = false
  @State private var hoveringCopy = false
  @State private var autoDismissTask: Task<Void, Never>?

  private let estimatedWidth: CGFloat = 148
  private let pillHeight: CGFloat = 32

  private var centerPoint: CGPoint {
    let halfW = estimatedWidth / 2
    let minX = min(halfW + 12, max(12, containerSize.width / 2))
    let maxX = max(minX, containerSize.width - halfW - 12)
    let x = min(max(anchorRect.midX, minX), maxX)
    let aboveY = anchorRect.minY - pillHeight / 2 - 8
    let y = aboveY >= 36 ? aboveY : min(containerSize.height - 80, anchorRect.maxY + pillHeight / 2 + 8)
    return CGPoint(x: x, y: y)
  }

  var body: some View {
    HStack(spacing: 2) {
      Button {
        let origin = CGPoint(x: anchorRect.midX, y: anchorRect.midY)
        onQuote(origin)
      } label: {
        HStack(spacing: 5) {
          WivynIcon(.textQuote, size: 12.5, color: Palette.wisteriaInk, background: Palette.surface, active: hoveringQuote)
          Text("引用")
            .font(Typeface.ui(12, weight: .medium))
            .foregroundStyle(Palette.ink)
        }
        .padding(.horizontal, 10)
        .frame(height: pillHeight - 6)
        .background(
          RoundedRectangle(cornerRadius: 7, style: .continuous)
            .fill(hoveringQuote ? Palette.wisteriaSoft : Color.clear)
        )
        .contentShape(.rect)
      }
      .buttonStyle(Squish(small: true))
      .onHover { hoveringQuote = $0 }
      .accessibilityIdentifier("selectionPill.quote")

      Rectangle()
        .fill(Palette.line2)
        .frame(width: 0.5, height: 14)

      Button {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        copied = true
        autoDismissTask?.cancel()
        autoDismissTask = Task { @MainActor in
          try? await Task.sleep(for: .milliseconds(850))
          guard !Task.isCancelled else { return }
          onDismiss()
        }
      } label: {
        HStack(spacing: 5) {
          WivynIcon(
            copied ? .check : .copy,
            size: 12.5,
            color: copied ? Palette.moss : Palette.ink3,
            background: Palette.surface,
            active: hoveringCopy,
            trigger: copied
          )
          Text(copied ? "已复制" : "复制")
            .font(Typeface.ui(12, weight: .medium))
            .foregroundStyle(copied ? Palette.moss : Palette.ink)
        }
        .padding(.horizontal, 10)
        .frame(height: pillHeight - 6)
        .background(
          RoundedRectangle(cornerRadius: 7, style: .continuous)
            .fill(hoveringCopy ? Palette.well : Color.clear)
        )
        .contentShape(.rect)
      }
      .buttonStyle(Squish(small: true))
      .onHover { hoveringCopy = $0 }
      .animation(Motion.hoverOut, value: copied)
      .accessibilityIdentifier("selectionPill.copy")
    }
    .padding(.horizontal, 3)
    .frame(height: pillHeight)
    .background(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .fill(Palette.surface)
    )
    .overlay(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .strokeBorder(Palette.line2, lineWidth: 0.5)
    )
    .compositingGroup()
    .shadow(color: Palette.scrim.opacity(0.06), radius: 3, y: 1)
    .shadow(color: Palette.scrim.opacity(0.12), radius: 12, y: 5)
    .scaleEffect(appeared ? 1.0 : 0.92, anchor: .bottom)
    .offset(y: appeared ? 0 : 4)
    .opacity(appeared ? 1 : 0)
    .position(centerPoint)
    .onAppear {
      withAnimation(Motion.responseSpring(response: 0.22, dampingFraction: 0.82)) {
        appeared = true
      }
    }
    .onDisappear {
      autoDismissTask?.cancel()
      autoDismissTask = nil
    }
  }
}
