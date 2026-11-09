import Foundation
import Observation
import WivynKit

/// What one conversation shows: its items, how each turn stands, Wivyn's task list and whether it plans first.
struct Conversation {
  var items: [TranscriptItem] = []
  var turns: [Turn] = []
  var todos: [Todo] = []
  var plan: PlanState?
}

/// The app's live connection to the core and what the window shows from it.
@MainActor @Observable
final class Session {
  enum Phase { case starting, running, failed(String) }

  private(set) var phase = Phase.starting
  private(set) var readiness: AgentReadiness?
  private(set) var conversations: [ConversationMetadata] = []
  private(set) var conversation = Conversation()
  var selection: ConversationId? { didSet { if selection != oldValue { Task { await loadTranscript() } } } }
  private var core: Core?
  private let design = UserDefaults.standard.bool(forKey: "design")
  private var arriving: Task<Void, Never>?

  var selected: ConversationMetadata? { conversations.first { $0.conversationId == selection } }

  func start() async {
    if design {
      conversations = DesignFixtures.conversations
      // `-conversation 3` opens on another sample, for looking at one screen directly.
      selection = conversations[min(UserDefaults.standard.integer(forKey: "conversation"), conversations.count - 1)].conversationId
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
    guard let selection else { conversation = Conversation(); return }
    if design {
      arriving?.cancel()
      let sample = DesignFixtures.sample(conversations.firstIndex { $0.conversationId == selection } ?? 0)
      conversation = sample.first
      if let script = sample.script {
        arriving = Task {
          for await frame in script where !Task.isCancelled { conversation = frame }
        }
      }
      return
    }
    guard let core else { return }
    let snapshot = try? await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: selection))
    let todos = try? await core.call(Modules.Todo.Read.self, .init(conversationId: selection))
    let plan = try? await core.call(Modules.Plan.Read.self, .init(conversationId: selection))
    conversation = Conversation(items: snapshot?.items ?? [], turns: snapshot?.turns ?? [], todos: todos?.todos ?? [], plan: plan)
  }
}
