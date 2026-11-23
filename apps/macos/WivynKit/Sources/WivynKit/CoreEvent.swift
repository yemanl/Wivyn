import Foundation

/// Strongly-typed Core event decoded from the raw stdio JSON-line wire envelope.
public enum CoreEvent: Sendable {
  case notificationPosted(Notice)
  case presenceUpdated(text: String?, composedAt: String?)
  case reminderFired(Reminder)
  case pluginsChanged
  case mcpChanged
  case mindChanged(module: MindArea)
  case conversationChanged(ConversationId)
  case projectsChanged
  case todoChanged(ConversationId)
  case processesChanged(ConversationId)
  case processOutput(conversationId: ConversationId, processId: String)
  case lspChanged(LspOverview)
  case changesChanged(ConversationId)
  case planChanged(ConversationId)

  public enum MindArea: String, Sendable {
    case memory
    case pulse
    case emotion
    case `self`
  }

  public static func decode(from raw: Core.RawEvent) -> CoreEvent? {
    if let notice = raw.decode(Modules.Notifications.PostedEvent.self) {
      return .notificationPosted(notice)
    }
    if let line = raw.decode(Modules.Pulse.PresenceEvent.self) {
      return .presenceUpdated(text: line.text, composedAt: line.composedAt)
    }
    if let reminder = raw.decode(Modules.Pulse.ReminderEvent.self) {
      return .reminderFired(reminder)
    }
    if raw.module == "plugins", raw.event == "changed" {
      return .pluginsChanged
    }
    if raw.module == "mcp", raw.event == "changed" {
      return .mcpChanged
    }
    if raw.event == "changed", let area = MindArea(rawValue: raw.module) {
      return .mindChanged(module: area)
    }
    if raw.module == "conversations" {
      if let payload = raw.decode(Modules.Conversations.ChangedEvent.self) {
        return .conversationChanged(payload.conversationId)
      }
      if raw.event == "projectsChanged" {
        return .projectsChanged
      }
    }
    if let payload = raw.decode(Modules.Todo.ChangedEvent.self) {
      return .todoChanged(payload.conversationId)
    }
    if let payload = raw.decode(Modules.Processes.ChangedEvent.self) {
      return .processesChanged(payload.conversationId)
    }
    if let payload = raw.decode(Modules.Processes.OutputEvent.self) {
      return .processOutput(conversationId: payload.conversationId, processId: payload.id)
    }
    if let overview = raw.decode(Modules.Tools.LspChangedEvent.self) {
      return .lspChanged(overview)
    }
    if let payload = raw.decode(Modules.Changes.ChangedEvent.self) {
      return .changesChanged(payload.conversationId)
    }
    if let payload = raw.decode(Modules.Plan.ChangedEvent.self) {
      return .planChanged(payload.conversationId)
    }
    return nil
  }
}
