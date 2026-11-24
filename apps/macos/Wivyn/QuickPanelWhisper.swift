import SwiftUI
import WivynKit

/// Ambient pulse whisper peeking unobtrusively above QuickPanel's header when a fired reminder,
/// unseen waking line, or open concern awaits the owner.
struct QuickPanelWhisper: Equatable {
  let key: String
  let text: String
  let reminderId: MindId?
  let replyPrompt: String

  @MainActor static func resolve(session: Session, model: QuickPanelModel) -> QuickPanelWhisper? {
    guard model.replyConversationId == nil else { return nil }
    let candidate: QuickPanelWhisper?
    if let reminder = session.reminders.first(where: { $0.status == .fired }) {
      let body = reminder.body.isEmpty ? reminder.title : "\(reminder.title) — \(reminder.body)"
      candidate = QuickPanelWhisper(
        key: "reminder:\(reminder.id)",
        text: body,
        reminderId: reminder.id,
        replyPrompt: "关于「\(reminder.title)」："
      )
    } else if let line = session.presence, session.presenceComposedAt != nil {
      candidate = QuickPanelWhisper(
        key: "presence:\(session.presenceComposedAt ?? line)",
        text: line,
        reminderId: nil,
        replyPrompt: ""
      )
    } else if let concern = session.ambientConcernSummary ?? session.mind.openConcerns.first?.summary, !concern.isEmpty {
      candidate = QuickPanelWhisper(
        key: "concern:\(concern)",
        text: "还惦记着：\(concern)",
        reminderId: nil,
        replyPrompt: "说起「\(concern)」："
      )
    } else {
      candidate = nil
    }
    guard let candidate, model.dismissedWhisperKey != candidate.key else { return nil }
    return candidate
  }
}

struct QuickPanelWhisperStrip: View {
  let whisper: QuickPanelWhisper
  let onReply: () -> Void
  let onDismiss: () -> Void

  var body: some View {
    HStack(alignment: .center, spacing: 9) {
      ZStack {
        Circle()
          .fill(CircadianOptics.pearlBeacon.opacity(0.28))
          .frame(width: 11, height: 11)
          .blur(radius: 2)
        Circle()
          .fill(CircadianOptics.pearlBeacon)
          .frame(width: 5, height: 5)
      }
      .frame(width: 11, height: 11)
      .modifier(Breathing())

      Text(Typeface.voice(whisper.text, size: 12.5))
        .foregroundStyle(Palette.ink2)
        .lineLimit(2)
        .fixedSize(horizontal: false, vertical: true)

      Spacer(minLength: 8)

      HStack(spacing: 6) {
        Button("回一句", action: onReply)
          .buttonStyle(.plain)
          .font(Typeface.ui(10.5, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.horizontal, 7)
          .frame(height: 20)
          .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 5))

        Button("记下了", action: onDismiss)
          .buttonStyle(.plain)
          .font(Typeface.ui(10.5))
          .foregroundStyle(Palette.ink4)
      }
    }
    .padding(.horizontal, 11)
    .padding(.vertical, 8)
    .background(Palette.paper.opacity(0.92), in: .rect(cornerRadius: 10))
    .overlay(
      RoundedRectangle(cornerRadius: 10)
        .strokeBorder(
          LinearGradient(
            colors: [Palette.wisteria.opacity(0.30), Palette.line],
            startPoint: .leading,
            endPoint: .trailing
          ),
          lineWidth: 0.65
        )
    )
  }
}
