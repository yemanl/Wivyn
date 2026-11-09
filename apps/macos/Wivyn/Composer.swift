import SwiftUI
import WivynKit

/// Where the owner writes. A white sheet with a hairline, the send control inside it.
struct Composer: View {
  /// Wivyn's task list rides on the sheet's top edge, so the two read as one object.
  var todos: [Todo] = []
  var placeholder = "和 Wivyn 说点什么…"
  @State private var text = ""
  @FocusState private var focused: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !todos.isEmpty {
        TodoStrip(todos: todos)
        Rectangle().fill(Palette.lineSoft).frame(height: 0.5)
      }
      sheet.padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 10)
    }
    .background(Palette.surface, in: .rect(cornerRadius: 14))
    .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(focused ? Palette.petal : Palette.line2, lineWidth: focused ? 1 : 0.5))
    .shadow(color: Palette.shadow.opacity(0.05), radius: 12, y: 4)
    .animation(.easeOut(duration: 0.15), value: focused)
  }

  private var sheet: some View {
    VStack(alignment: .leading, spacing: 10) {
      TextField(placeholder, text: $text, axis: .vertical)
        .textFieldStyle(.plain)
        .font(.system(size: Metrics.body))
        .lineSpacing(Metrics.bodyLeading)
        .tracking(Metrics.bodyTracking)
        .foregroundStyle(Palette.ink)
        .lineLimit(1...10)
        .focused($focused)

      HStack(spacing: 4) {
        ComposerChip(symbol: "paperclip", title: nil)
        ComposerChip(symbol: "folder", title: "Wivyn")
        Spacer()
        ComposerChip(symbol: nil, title: "Opus 5.5")
        Button {} label: {
          Image(systemName: "arrow.up")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(text.isEmpty ? Palette.ink4 : .white)
            .frame(width: 24, height: 24)
            .background(text.isEmpty ? Palette.line : Palette.wisteria, in: .circle)
        }
        .buttonStyle(.plain)
        .disabled(text.isEmpty)
      }
    }
  }
}

private struct ComposerChip: View {
  let symbol: String?
  let title: String?
  @State private var hovered = false

  var body: some View {
    HStack(spacing: 5) {
      if let symbol { Image(systemName: symbol).font(.system(size: Metrics.label)) }
      if let title { Text(title).font(.system(size: Metrics.label)) }
    }
    .foregroundStyle(Palette.ink3)
    .padding(.horizontal, 7)
    .frame(height: 24)
    .background(hovered ? Palette.hover : .clear, in: .rect(cornerRadius: 6))
    .onHover { hovered = $0 }
  }
}
