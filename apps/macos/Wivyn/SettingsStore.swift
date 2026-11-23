import AppKit
import Observation
import WivynKit

enum SettingsSection: String, CaseIterable, Identifiable {
  case general, appearance, models, plugins, skills, mcp, lsp, web
  /// The motion sample page; on sample data only.
  case motion
  var id: Self { self }

  var title: String {
    switch self {
    case .general: "通用"
    case .appearance: "外观"
    case .models: "模型"
    case .plugins: "Plugins"
    case .skills: "Skills"
    case .mcp: "MCP"
    case .lsp: "LSP"
    case .web: "联网"
    case .motion: "动效样板"
    }
  }

  var symbol: String {
    switch self {
    case .general: "gearshape"
    case .appearance: "circle.lefthalf.filled"
    case .models: "sparkles"
    case .plugins: "puzzlepiece.extension"
    case .skills: "wand.and.stars"
    case .mcp: "point.3.connected.trianglepath.dotted"
    case .lsp: "curlybraces"
    case .web: "globe"
    case .motion: "waveform.path"
    }
  }
}

/// The gateway being connected or updated. Nothing reaches the core until it is saved.
struct GatewayDraft: Equatable {
  var name = "Magpie"
  var api: ProviderApi = .openaiCompletions
  var baseUrl = "http://127.0.0.1:3425/v1"
  /// Empty keeps the saved Key (when address & protocol match) or uses key-less local loopback.
  var apiKey = ""
  var models: [GatewayModel] = []
  var excludedModels: Set<String> = []
  var savedBaseUrl: String?
  var savedApi: ProviderApi?
  var hasKey = false

  var selectedModels: [GatewayModel] {
    models.filter { !excludedModels.contains($0.id) }
  }
  var isNew: Bool { savedBaseUrl == nil }
  var isLoopback: Bool {
    guard let url = URL(string: baseUrl.trimmingCharacters(in: .whitespaces)),
          url.scheme?.lowercased() == "http",
          let host = url.host()?.lowercased() else { return false }
    return ["127.0.0.1", "localhost", "::1"].contains(host)
  }
  /// A remote HTTPS gateway needs a Key unless one is already saved for this exact endpoint & protocol.
  var needsKey: Bool {
    !isLoopback && apiKey.isEmpty && (!hasKey || savedBaseUrl != baseUrl.trimmingCharacters(in: .whitespaces) || savedApi != api)
  }
  var ready: Bool {
    !name.trimmingCharacters(in: .whitespaces).isEmpty && URL(string: baseUrl.trimmingCharacters(in: .whitespaces))?.host() != nil && !needsKey && !selectedModels.isEmpty
  }
}

/// How a probe of a provider stands: fetching its models, or trying one of them.
enum Probe: Equatable {
  case idle, running, passed
  /// One of the core's probe codes (`ModelProbeCode`), or whatever else went wrong.
  case failed(String)

  /// The codes in words: what happened and what to do about it.
  var words: String? {
    guard case .failed(let code) = self else { return nil }
    return switch code {
    case "auth": "Key 不对，或者没有这个模型的权限。"
    case "model": "这家没有这个模型，检查一下模型 ID。"
    case "url": "地址不对。要 https，本机服务可以用 http://localhost。"
    case "network": "连不上这个地址，看看网络或代理。"
    case "timeout": "等了 10 秒没有回音。"
    case "unsupported": "这家不支持列出模型，手动填模型 ID 就行。"
    case "invalid_response": "对方回的不是预期的格式，地址可能少了 /v1。"
    case "key_required": "需要 Key。本机服务没有 Key 的话随便填一个。"
    case "runtime_unavailable": "核心还没准备好，稍后再试。"
    default: "没成功：\(code)"
    }
  }
}

/// What the settings pages show and change. On sample data it changes itself; live, every change goes through the core.
@MainActor @Observable
final class SettingsStore {
  @ObservationIgnored unowned let session: Session
  init(session: Session) { self.session = session }

  var core: Core? { session.core }
  var design: Bool { session.design }

  // MARK: Models

  private(set) var models: ModelStatusValue?
  private(set) var source = ModelSettings.ModelSource.none
  var loaded = false
  private(set) var detected: GatewayDetect?
  /// A change the core refused, in its own words.
  var notice: String?
  var draft: GatewayDraft?
  private(set) var discovery = Probe.idle
  private(set) var trial = Probe.idle
  private(set) var syncing = false

  // MARK: Plugins, Skills, MCP, web

  var plugins: [PluginInfo] = []
  var selectedPlugin: PluginInfo?
  var claudeCandidates: [ClaudePluginCandidate] = []
  var pluginNotice: String?
  var pluginBusy = false

  var skills: [FileSkill] = []
  /// The Skill being read, with its instructions once they arrive.
  private(set) var skill: FileSkill?
  var servers: [McpServer] = []
  /// Servers written to `mcp.json` that the running core has not connected yet.
  var pending: [String] = []
  /// `mcp.json` changed since the core read it.
  var mcpStale = false
  var mcpNotice: String?
  var web = WebSettings()
  var savedWeb = WebSettings()
  var webSource = WebSettingsValue.Source.none
  var webNotice: String?
  var webFeedback: String?
  @ObservationIgnored var webFeedbackTask: Task<Void, Never>?
  var webSaved: Bool { web == savedWeb }
  /// Whether the currently selected provider can reuse the already-saved API key on disk.
  var hasSavedWebKey: Bool {
    web.provider != .searxng && savedWeb.hasKey && savedWeb.provider == web.provider
      && savedWeb.baseUrl.trimmingCharacters(in: .whitespacesAndNewlines) == web.baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
  }
  /// Whether the currently selected provider already has a saved, active configuration.
  var isCurrentWebConfigured: Bool {
    if web.provider == .searxng {
      return savedWeb.provider == .searxng && !savedWeb.baseUrl.isEmpty
        && savedWeb.baseUrl == web.baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    return hasSavedWebKey
  }
  /// Whether a saved `web.json` exists on disk and can be cleared.
  var canClearWeb: Bool { webSource == .file }
  var canSaveWeb: Bool {
    guard !webSaved else { return false }
    if web.provider == .searxng {
      let trimmed = web.baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
      guard let url = URL(string: trimmed), let scheme = url.scheme?.lowercased(), let host = url.host()?.lowercased() else { return false }
      return scheme == "https" || (scheme == "http" && ["localhost", "127.0.0.1", "::1"].contains(host))
    }
    return !web.apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || hasSavedWebKey
  }

  func load() {
    if design {
      guard !loaded else { return }
      models = DesignFixtures.models
      source = .file
      skills = DesignFixtures.skillFiles
      servers = DesignFixtures.servers
      web = WebSettings(provider: .brave, apiKey: "", hasKey: true)
      savedWeb = web
      webSource = .file
      loaded = true
      return
    }
    guard let core else { return }
    let projectCwd = session.selected?.project?.cwd
    Task {
      if let settings = try? await core.call(Modules.Models.Settings.self) {
        models = settings.model
        source = settings.modelSource
      }
      detected = (try? await core.call(Modules.Models.Detect.self)) ?? nil
      plugins = (try? await core.call(Modules.Plugins.List.self)) ?? []
      skills = (try? await core.call(Modules.Skills.List.self, .init(cwd: projectCwd))) ?? []
      servers = (try? await core.call(Modules.Mcp.List.self)) ?? []
      if let webStatus = try? await core.call(Modules.Web.Settings.self) {
        applyWeb(webStatus)
      }
      loaded = true
    }
  }

  // MARK: Changing models

  /// Every change is the whole configuration saved again; an omitted Key keeps the saved one.
  private func save(_ change: (inout ModelInput) -> Void) async -> Bool {
    guard let currentGateway = models?.gateway else { return false }
    var input = ModelInput(
      gateway: GatewayInput(
        name: currentGateway.name,
        api: currentGateway.api,
        baseUrl: currentGateway.baseUrl,
        models: currentGateway.models,
        excludedModels: currentGateway.excludedModels
      ),
      defaultModel: models?.defaultModel ?? currentGateway.models.first?.id ?? "",
      compaction: models?.compaction ?? CompactionPreference(enabled: true, thresholdPercent: .v85),
      slots: models?.slots,
      embedding: models?.embedding
    )
    change(&input)
    let availableIds = Set(input.gateway.models.map(\.id))
    if !availableIds.contains(input.defaultModel), let first = input.gateway.models.first {
      input.defaultModel = first.id
    }
    if var slots = input.slots {
      if let title = slots.title, !availableIds.contains(title) { slots.title = nil }
      if let mind = slots.mind, !availableIds.contains(mind) { slots.mind = nil }
      input.slots = slots
    }
    return await persist(input)
  }

  private func persist(_ input: ModelInput) async -> Bool {
    notice = nil
    if design {
      models = ModelStatusValue(
        gateway: GatewayStatus(
          name: input.gateway.name,
          api: input.gateway.api,
          baseUrl: input.gateway.baseUrl,
          models: input.gateway.models,
          excludedModels: input.gateway.excludedModels,
          configured: true,
          hasKey: input.gateway.apiKey != nil || (models?.gateway.hasKey ?? false)
        ),
        defaultModel: input.defaultModel,
        compaction: input.compaction,
        slots: input.slots,
        embedding: input.embedding,
        configured: true
      )
      return true
    }
    guard let core else { return false }
    do {
      let settings = try await core.call(Modules.Models.Save.self, input)
      models = settings.model
      source = settings.modelSource
      await session.refreshModels()
      return true
    } catch {
      notice = "没能保存：\((error as? CoreError)?.code ?? error.localizedDescription)"
      return false
    }
  }

  func setDefault(model: String) {
    Task { _ = await save { $0.defaultModel = model } }
  }

  func setCompaction(_ compaction: CompactionPreference) {
    Task { _ = await save { $0.compaction = compaction } }
  }

  /// The model that names new conversations; nil follows the default model.
  func setTitleModel(_ modelId: String?) {
    Task { _ = await save { input in
      var slots = input.slots ?? ModelSlots()
      slots.title = modelId
      input.slots = slots
    } }
  }

  func setMindModel(_ modelId: String?) {
    Task { _ = await save { input in
      var slots = input.slots ?? ModelSlots()
      slots.mind = modelId
      input.slots = slots
    } }
  }

  func setThinking(_ thinking: ThinkingLevel?, for modelId: String) {
    Task {
      _ = await save { input in
        guard let idx = input.gateway.models.firstIndex(where: { $0.id == modelId }) else { return }
        input.gateway.models[idx].thinking = thinking
      }
    }
  }

  /// Removes a model from Wivyn and remembers it in `excludedModels` so background sync won't re-add it.
  func removeModel(_ modelId: String) {
    guard (models?.gateway.models.count ?? 0) > 1 else { return }
    Task {
      _ = await save { input in
        input.gateway.models.removeAll { $0.id == modelId }
        var excluded = input.gateway.excludedModels ?? []
        if !excluded.contains(modelId) { excluded.append(modelId) }
        input.gateway.excludedModels = excluded
      }
    }
  }

  /// Restores a previously removed model and re-syncs from the gateway.
  func restoreModel(_ modelId: String) {
    Task {
      let ok = await save { input in
        var excluded = input.gateway.excludedModels ?? []
        excluded.removeAll { $0 == modelId }
        input.gateway.excludedModels = excluded.isEmpty ? nil : excluded
      }
      if ok { syncGateway() }
    }
  }

  /// Restores all previously removed models and re-syncs from the gateway.
  func restoreAllModels() {
    Task {
      let ok = await save { input in
        input.gateway.excludedModels = nil
      }
      if ok { syncGateway() }
    }
  }

  /// Syncs models from the currently configured gateway and saves the updated metadata.
  func syncGateway() {
    guard let current = models, !syncing else { return }
    syncing = true
    notice = nil
    Task {
      defer { syncing = false }
      let synced: [GatewayModel]
      if design {
        try? await Task.sleep(for: .seconds(0.6))
        synced = DesignFixtures.discovered(current.gateway.baseUrl)
      } else if let core {
        do {
          synced = try await core.call(
            Modules.Models.Sync.self,
            ModelProbeInput(api: current.gateway.api, baseUrl: current.gateway.baseUrl, modelId: "")
          )
        } catch {
          notice = Probe.failed((error as? CoreError)?.code ?? error.localizedDescription).words ?? "同步失败"
          return
        }
      } else { return }
      guard !synced.isEmpty else {
        notice = "网关没有返回可用模型。"
        return
      }
      let excluded = Set(current.gateway.excludedModels ?? [])
      let filtered = synced.filter { !excluded.contains($0.id) }
      guard !filtered.isEmpty else {
        notice = "网关返回的模型都已被移除，请恢复至少一个模型。"
        return
      }
      _ = await save { input in
        input.gateway.models = filtered
      }
    }
  }

  /// One-click connect to local Magpie from the empty state.
  func connectLocalMagpie() {
    guard !syncing else { return }
    syncing = true
    notice = nil
    Task {
      defer { syncing = false }
      let baseUrl = detected?.baseUrl ?? "http://127.0.0.1:3425/v1"
      let synced: [GatewayModel]
      if design {
        try? await Task.sleep(for: .seconds(0.6))
        synced = DesignFixtures.discovered(baseUrl)
      } else if let core {
        do {
          let freshDetect = (try? await core.call(Modules.Models.Detect.self)) ?? nil
          detected = freshDetect
          let targetUrl = freshDetect?.baseUrl ?? baseUrl
          synced = try await core.call(Modules.Models.Sync.self, ModelProbeInput(api: .openaiCompletions, baseUrl: targetUrl, modelId: ""))
        } catch {
          notice = Probe.failed((error as? CoreError)?.code ?? error.localizedDescription).words ?? "连接本机 Magpie 失败"
          return
        }
      } else { return }
      guard let first = synced.first else {
        notice = "Magpie 还没有可用模型，请先在 Magpie 中登录或启用模型。"
        return
      }
      let targetUrl = detected?.baseUrl ?? baseUrl
      let input = ModelInput(
        gateway: GatewayInput(name: "Magpie", api: .openaiCompletions, baseUrl: targetUrl, models: synced),
        defaultModel: first.id,
        compaction: CompactionPreference(enabled: true, thresholdPercent: .v85)
      )
      _ = await persist(input)
    }
  }

  // MARK: Gateway draft

  func configureGateway() {
    if let gw = models?.gateway {
      start(GatewayDraft(
        name: gw.name,
        api: gw.api,
        baseUrl: gw.baseUrl,
        models: gw.models,
        excludedModels: Set(gw.excludedModels ?? []),
        savedBaseUrl: gw.baseUrl,
        savedApi: gw.api,
        hasKey: gw.hasKey
      ))
    } else {
      start(GatewayDraft(baseUrl: detected?.baseUrl ?? "http://127.0.0.1:3425/v1"))
    }
  }

  private func start(_ draft: GatewayDraft) {
    self.draft = draft
    discovery = .idle
    trial = .idle
  }

  private func probe(_ modelId: String) -> ModelProbeInput? {
    guard let draft else { return nil }
    return ModelProbeInput(
      api: draft.api,
      baseUrl: draft.baseUrl.trimmingCharacters(in: .whitespaces),
      modelId: modelId,
      apiKey: draft.apiKey.isEmpty ? nil : draft.apiKey
    )
  }

  func syncDraft() {
    guard let input = probe(""), let asked = draft else { return }
    discovery = .running
    Task {
      let result: Result<[GatewayModel], Error>
      if design {
        try? await Task.sleep(for: .seconds(0.6))
        result = .success(DesignFixtures.discovered(asked.baseUrl))
      } else if let core {
        do { result = .success(try await core.call(Modules.Models.Sync.self, input)) } catch { result = .failure(error) }
      } else { return }
      guard draft?.baseUrl == asked.baseUrl, draft?.api == asked.api, draft?.apiKey == asked.apiKey else { return }
      switch result {
      case .success(let synced):
        draft?.models = synced
        discovery = synced.isEmpty ? .failed("invalid_response") : .passed
      case .failure(let error):
        discovery = .failed((error as? CoreError)?.code ?? error.localizedDescription)
      }
    }
  }

  func test() {
    guard let model = draft?.selectedModels.first, let input = probe(model.id), let asked = draft else { return }
    trial = .running
    Task {
      var failure: String?
      if design {
        try? await Task.sleep(for: .seconds(0.8))
      } else if let core {
        do { _ = try await core.call(Modules.Models.Test.self, input) } catch { failure = (error as? CoreError)?.code ?? error.localizedDescription }
      }
      guard draft?.baseUrl == asked.baseUrl, draft?.api == asked.api, draft?.apiKey == asked.apiKey else { return }
      trial = failure.map(Probe.failed) ?? .passed
    }
  }

  func draftMoved() {
    discovery = .idle
    trial = .idle
  }

  func saveDraft() {
    guard var draft, draft.ready else { return }
    let chosen = draft.selectedModels
    guard !chosen.isEmpty else { return }
    draft.name = draft.name.trimmingCharacters(in: .whitespaces)
    draft.baseUrl = draft.baseUrl.trimmingCharacters(in: .whitespaces)
    let chosenIds = Set(chosen.map(\.id))
    let defaultId = (models?.defaultModel).flatMap { chosenIds.contains($0) ? $0 : nil } ?? chosen[0].id
    var slots = models?.slots
    if let title = slots?.title, !chosenIds.contains(title) { slots?.title = nil }
    if let mind = slots?.mind, !chosenIds.contains(mind) { slots?.mind = nil }
    let excluded = Array(draft.excludedModels).sorted()
    let input = ModelInput(
      gateway: GatewayInput(
        name: draft.name,
        api: draft.api,
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey.isEmpty ? nil : draft.apiKey,
        models: chosen,
        excludedModels: excluded.isEmpty ? nil : excluded
      ),
      defaultModel: defaultId,
      compaction: models?.compaction ?? CompactionPreference(enabled: true, thresholdPercent: .v85),
      slots: slots,
      embedding: models?.embedding
    )
    Task {
      let saved = await persist(input)
      if saved { self.draft = nil }
    }
  }

  // MARK: Skills

  func open(_ skill: FileSkill?) {
    self.skill = skill
    guard let skill, skill.instructions == nil else { return }
    if design {
      self.skill?.instructions = DesignFixtures.skillInstructions(skill.name)
      return
    }
    guard let core else { return }
    let projectCwd = session.selected?.project?.cwd
    Task {
      if let read = try? await core.call(Modules.Skills.Read.self, .init(name: skill.name, cwd: projectCwd)), self.skill?.name == skill.name { self.skill = read }
    }
  }

  /// A Skill is a file Wivyn writes with its ordinary tools, so asking for one is a conversation.
  func askForSkill() {
    session.draft = AppChannel.skillCreationDraft(skillsDisplayPath: session.runtimePaths.skillsDisplayPath)
    session.newConversation()
  }
}

/// Where `web_search` looks things up (`<home>/web.json`).
struct WebSettings: Equatable {
  enum Provider: String, CaseIterable, Identifiable {
    case brave, tavily, exa, searxng
    var id: Self { self }
    init(_ protocolProvider: WebProvider) {
      self = Provider(rawValue: protocolProvider.rawValue) ?? .brave
    }
    var protocolProvider: WebProvider {
      WebProvider(rawValue: rawValue) ?? .brave
    }
    var title: String {
      switch self {
      case .brave: "Brave"
      case .tavily: "Tavily"
      case .exa: "Exa"
      case .searxng: "SearXNG"
      }
    }
  }

  var provider = Provider.brave
  var apiKey = ""
  var baseUrl = ""
  var hasKey = false
}

extension ProviderApi: @retroactive Identifiable {
  public var id: Self { self }

  var title: String {
    switch self {
    case .openaiCompletions: "OpenAI 兼容"
    case .openaiResponses: "OpenAI Responses"
    case .anthropicMessages: "Anthropic"
    case .googleGenerativeAi: "Google Gemini"
    }
  }

  var urlPrompt: String {
    switch self {
    case .openaiCompletions: "https://…/v1"
    case .openaiResponses: "https://api.openai.com/v1"
    case .anthropicMessages: "https://api.anthropic.com"
    case .googleGenerativeAi: "https://generativelanguage.googleapis.com/v1beta"
    }
  }

  var urlNote: String {
    switch self {
    case .openaiCompletions: "Chat Completions 接口"
    case .openaiResponses: "Responses 原生接口"
    case .anthropicMessages: "Messages 原生接口"
    case .googleGenerativeAi: "Gemini v1beta 接口"
    }
  }
}
