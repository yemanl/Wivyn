import Foundation
import Observation
import WivynKit

/// The app's live connection to the core and what the window shows from it.
@MainActor @Observable
final class Session {
  enum Phase { case starting, running, failed(String) }

  private(set) var phase = Phase.starting
  private(set) var readiness: AgentReadiness?
  private(set) var conversations: [ConversationMetadata] = []
  private var core: Core?

  func start() async {
    guard core == nil else { return }
    do {
      let core = try Core(CoreCommand.development())
      self.core = core
      readiness = try await core.call(Modules.Models.Readiness.self)
      try await reload()
      phase = .running
      for await _ in core.events(Modules.Conversations.ChangedEvent.self) { try? await reload() }
      phase = .failed("核心已退出")
    } catch {
      phase = .failed(String(describing: error))
    }
  }

  private func reload() async throws {
    guard let core else { return }
    conversations = try await core.call(Modules.Conversations.List.self).conversations
  }
}
