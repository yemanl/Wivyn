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
  private(set) var transcript: [TranscriptItem] = []
  var selection: ConversationId? { didSet { if selection != oldValue { Task { await loadTranscript() } } } }
  private var core: Core?
  private let design = UserDefaults.standard.bool(forKey: "design")

  var selected: ConversationMetadata? { conversations.first { $0.conversationId == selection } }

  func start() async {
    if design {
      conversations = DesignFixtures.conversations
      selection = conversations.first?.conversationId
      phase = .running
      return
    }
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

  private func loadTranscript() async {
    guard let selection else { transcript = []; return }
    if design { transcript = selection == conversations.first?.conversationId ? DesignFixtures.transcript : []; return }
    transcript = (try? await core?.call(Modules.Conversations.Snapshot.self, .init(conversationId: selection)).items) ?? []
  }
}
