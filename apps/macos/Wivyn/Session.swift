import Foundation
import Observation
import WivynKit

/// What one conversation shows: its items, how each turn stands, Wivyn's task list and whether it plans first.
struct Conversation {
  var items: [TranscriptItem] = []
  var turns: [Turn] = []
  var todos: [Todo] = []
  var plan: PlanState?
  /// What the composer offers: the models, the one this conversation uses and how full its context is.
  var composer: ComposerValue?
  /// The Skills a message can ask for with `/name`.
  var skills: [FileSkill] = []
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
  /// Sample data instead of a core: `-design YES`.
  let design = UserDefaults.standard.bool(forKey: "design")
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
      let index = conversations.firstIndex { $0.conversationId == selection } ?? 0
      let dress = { (frame: Conversation) in
        var frame = frame
        frame.composer = DesignFixtures.composer(index)
        frame.skills = DesignFixtures.skills
        return frame
      }
      conversation = dress(sample.first)
      if let script = sample.script {
        arriving = Task {
          for await frame in script where !Task.isCancelled { conversation = dress(frame) }
        }
      }
      return
    }
    guard let core else { return }
    let snapshot = try? await core.call(Modules.Conversations.Snapshot.self, .init(conversationId: selection))
    let todos = try? await core.call(Modules.Todo.Read.self, .init(conversationId: selection))
    let plan = try? await core.call(Modules.Plan.Read.self, .init(conversationId: selection))
    let composer = try? await core.call(Modules.Models.Composer.self, .init(conversationId: selection))
    let skills = try? await core.call(Modules.Skills.List.self, .init(conversationId: selection))
    conversation = Conversation(items: snapshot?.items ?? [], turns: snapshot?.turns ?? [], todos: todos?.todos ?? [], plan: plan, composer: composer, skills: skills ?? [])
  }

  // MARK: The composer

  /// Files of the conversation's project for an `@` mention, best match first.
  func files(_ query: String) async -> [String] {
    guard let selection, selected?.project != nil else { return [] }
    if design { return DesignFixtures.files.filter { query.isEmpty || $0.localizedCaseInsensitiveContains(query) } }
    return (try? await core?.call(Modules.Tools.Files.self, .init(conversationId: selection, query: query)))?.files ?? []
  }

  func choose(_ model: ComposerModel) {
    if design {
      conversation.composer?.current = model.id
      conversation.composer?.currentProvider = model.provider
      return
    }
    guard let core, let selection else { return }
    Task {
      if let composer = try? await core.call(Modules.Models.Choose.self, .init(conversationId: selection, modelId: model.id, provider: model.provider)) {
        conversation.composer = composer
      }
    }
  }

  /// Sending, stopping and changing the project are not wired to the core yet: on sample data they play out a turn, so
  /// the composer can be felt; live, they do nothing and the draft stays.
  @discardableResult func send(_ text: String) -> Bool {
    guard design else { return false }
    arriving?.cancel()
    let request = UUID().uuidString
    let seq = (conversation.items.last?.seq ?? 0) + 1
    conversation.items.append(.message(.init(seq: seq, requestId: request, live: false, role: .owner, text: text)))
    conversation.turns.append(Turn(requestId: request, message: text, status: .pending))
    arriving = Task {
      try? await Task.sleep(for: .seconds(4))
      guard !Task.isCancelled, let turn = conversation.turns.lastIndex(where: { $0.requestId == request }) else { return }
      conversation.items.append(.message(.init(seq: seq + 1, requestId: request, live: false, role: .wivyn, text: "样张里没有模型，这句只是让这一轮有个收尾。")))
      conversation.turns[turn].status = .answered
    }
    return true
  }

  func stop() {
    guard design, let turn = conversation.turns.lastIndex(where: { $0.status == .pending }) else { return }
    arriving?.cancel()
    conversation.turns[turn].status = .cancelled
  }

  func setProject(_ cwd: String?) {
    guard design, let index = conversations.firstIndex(where: { $0.conversationId == selection }) else { return }
    conversations[index].project = cwd.map { ConversationProject(cwd: $0, branch: nil) }
  }
}
