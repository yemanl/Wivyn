import AppKit
import Observation
import WivynKit

enum SettingsSection: String, CaseIterable, Identifiable {
  case general, appearance, models, skills, mcp, web
  /// The motion sample page; on sample data only.
  case motion
  var id: Self { self }

  var title: String {
    switch self {
    case .general: "通用"
    case .appearance: "外观"
    case .models: "模型"
    case .skills: "Skills"
    case .mcp: "MCP"
    case .web: "联网"
    case .motion: "动效样板"
    }
  }

  var symbol: String {
    switch self {
    case .general: "gearshape"
    case .appearance: "circle.lefthalf.filled"
    case .models: "sparkles"
    case .skills: "wand.and.stars"
    case .mcp: "point.3.connected.trianglepath.dotted"
    case .web: "globe"
    case .motion: "waveform.path"
    }
  }
}

/// A provider being added or changed. Nothing of it reaches the core until it is saved.
struct ProviderDraft: Equatable {
  var id: String
  var name = ""
  var api: ProviderApi = .openaiCompletions
  var baseUrl = ""
  /// Empty keeps the saved Key, which the core allows only while both the address and protocol stay the same.
  var apiKey = ""
  var models: [ConfiguredModel] = []
  /// The address and protocol the saved Key belongs to; nil for a provider that is new.
  var savedBaseUrl: String?
  var savedApi: ProviderApi?
  var hasKey = false

  var isNew: Bool { savedBaseUrl == nil }
  /// A changed address or protocol needs its own Key: the core will not send a saved Key elsewhere.
  var needsKey: Bool {
    apiKey.isEmpty && (!hasKey || savedBaseUrl != baseUrl.trimmingCharacters(in: .whitespaces) || savedApi != api)
  }
  var ready: Bool { !name.trimmingCharacters(in: .whitespaces).isEmpty && URL(string: baseUrl)?.host() != nil && !needsKey && !models.isEmpty }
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
  @ObservationIgnored private unowned let session: Session
  init(session: Session) { self.session = session }

  private var core: Core? { session.core }
  private var design: Bool { session.design }

  // MARK: Models

  private(set) var models: ModelStatusValue?
  private(set) var source = ModelSettings.ModelSource.none
  private(set) var loaded = false
  /// A change the core refused, in its own words.
  var notice: String?
  var draft: ProviderDraft?
  private(set) var found: [String]?
  private(set) var discovery = Probe.idle
  private(set) var trial = Probe.idle

  // MARK: Skills, MCP, web

  private(set) var skills: [FileSkill] = []
  /// The Skill being read, with its instructions once they arrive.
  private(set) var skill: FileSkill?
  private(set) var servers: [McpServer] = []
  /// `mcp.json` changed since the core read it.
  private(set) var mcpStale = false
  var mcpNotice: String?
  var web = WebSettings()
  private var savedWeb = WebSettings()
  private(set) var webSource = WebSettingsValue.Source.none
  var webNotice: String?
  private(set) var webFeedback: String?
  @ObservationIgnored private var webFeedbackTask: Task<Void, Never>?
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
      skills = (try? await core.call(Modules.Skills.List.self, .init(cwd: projectCwd))) ?? []
      servers = (try? await core.call(Modules.Mcp.List.self)) ?? []
      if let webStatus = try? await core.call(Modules.Web.Settings.self) {
        applyWeb(webStatus)
      }
      loaded = true
    }
  }

  // MARK: Changing models

  /// Every change is the whole configuration saved again; a provider's Key is left out, which keeps the saved one.
  private func save(_ change: (inout ModelInput) -> Void) async -> Bool {
    var input = ModelInput(
      providers: (models?.providers ?? []).map {
        ProviderInput(id: $0.id, name: $0.name, api: $0.api, baseUrl: $0.baseUrl, enabled: $0.enabled, models: $0.models)
      },
      defaultModel: models?.defaultModel ?? DefaultModelRef(provider: "", modelId: ""),
      compaction: models?.compaction ?? CompactionPreference(enabled: true, thresholdPercent: .v85),
      slots: models?.slots, embedding: models?.embedding
    )
    change(&input)
    // The default has to be a model that is still there and enabled.
    let usable = input.providers.filter(\.enabled)
    if !usable.contains(where: { $0.id == input.defaultModel.provider && $0.models.contains { $0.id == input.defaultModel.modelId } }),
      let first = usable.first(where: { !$0.models.isEmpty }) {
      input.defaultModel = DefaultModelRef(provider: first.id, modelId: first.models[0].id)
    }
    notice = nil
    if design {
      let known = Set((models?.providers ?? []).filter(\.configured).map(\.id))
      models = ModelStatusValue(
        providers: input.providers.map {
          ProviderStatus(
            id: $0.id,
            name: $0.name,
            api: $0.api ?? .openaiCompletions,
            baseUrl: $0.baseUrl,
            enabled: $0.enabled,
            models: $0.models,
            configured: $0.apiKey != nil || known.contains($0.id)
          )
        },
        defaultModel: input.defaultModel, compaction: input.compaction, slots: input.slots, embedding: input.embedding, configured: true)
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

  func setDefault(provider: String, model: String) {
    Task { _ = await save { $0.defaultModel = DefaultModelRef(provider: provider, modelId: model) } }
  }

  func setCompaction(_ compaction: CompactionPreference) {
    Task { _ = await save { $0.compaction = compaction } }
  }

  /// The model that names new conversations; nil follows the default model.
  func setTitleModel(_ model: DefaultModelRef?) {
    Task { _ = await save { input in
      var slots = input.slots ?? ModelSlots()
      slots.title = model
      input.slots = slots
    } }
  }

  func setMindModel(_ model: DefaultModelRef?) {
    Task { _ = await save { input in
      var slots = input.slots ?? ModelSlots()
      slots.mind = model
      input.slots = slots
    } }
  }

  func update(_ model: ConfiguredModel, in provider: String) {
    Task {
      _ = await save { input in
        guard let p = input.providers.firstIndex(where: { $0.id == provider }), let m = input.providers[p].models.firstIndex(where: { $0.id == model.id }) else { return }
        input.providers[p].models[m] = model
      }
    }
  }

  func remove(model: String, from provider: String) {
    Task {
      _ = await save { input in
        guard let p = input.providers.firstIndex(where: { $0.id == provider }) else { return }
        input.providers[p].models.removeAll { $0.id == model }
        // An enabled provider must keep a model; one left with none rests until it gets one again.
        if input.providers[p].models.isEmpty { input.providers[p].enabled = false }
      }
    }
  }

  func setEnabled(_ enabled: Bool, provider: String) {
    Task { _ = await save { input in if let p = input.providers.firstIndex(where: { $0.id == provider }) { input.providers[p].enabled = enabled } } }
  }

  func remove(provider: String) {
    Task { _ = await save { $0.providers.removeAll { $0.id == provider } } }
  }

  // MARK: A provider's draft

  func addProvider() {
    start(ProviderDraft(id: ""))
  }

  func edit(_ provider: ProviderStatus) {
    start(ProviderDraft(
      id: provider.id,
      name: provider.name,
      api: provider.api,
      baseUrl: provider.baseUrl,
      models: provider.models,
      savedBaseUrl: provider.baseUrl,
      savedApi: provider.api,
      hasKey: provider.configured
    ))
  }

  private func start(_ draft: ProviderDraft) {
    self.draft = draft
    found = nil
    discovery = .idle
    trial = .idle
  }

  /// A probe answers for the draft it was asked about; one that comes back after the draft moved on is dropped.
  private func probe(_ modelId: String) -> ModelProbeInput? {
    guard let draft else { return nil }
    return ModelProbeInput(
      provider: draft.name.isEmpty ? "provider" : draft.name,
      api: draft.api,
      baseUrl: draft.baseUrl.trimmingCharacters(in: .whitespaces),
      modelId: modelId,
      apiKey: draft.apiKey.isEmpty ? nil : draft.apiKey
    )
  }

  func discover() {
    guard let input = probe(""), let asked = draft else { return }
    discovery = .running
    Task {
      let result: Result<[String], Error>
      if design {
        try? await Task.sleep(for: .seconds(0.9))
        result = asked.baseUrl.contains("localhost") ? .failure(CoreError("network")) : .success(DesignFixtures.discovered(asked.baseUrl))
      } else if let core {
        do { result = .success(try await core.call(Modules.Models.Discover.self, input)) } catch { result = .failure(error) }
      } else { return }
      guard draft?.baseUrl == asked.baseUrl, draft?.api == asked.api, draft?.apiKey == asked.apiKey else { return }
      switch result {
      case .success(let ids):
        found = ids
        discovery = .passed
      case .failure(let error): discovery = .failed((error as? CoreError)?.code ?? error.localizedDescription)
      }
    }
  }

  func test() {
    guard let model = draft?.models.first, let input = probe(model.id), let asked = draft else { return }
    trial = .running
    Task {
      var failure: String?
      if design {
        try? await Task.sleep(for: .seconds(1.1))
      } else if let core {
        do { _ = try await core.call(Modules.Models.Test.self, input) } catch { failure = (error as? CoreError)?.code ?? error.localizedDescription }
      }
      guard draft?.baseUrl == asked.baseUrl, draft?.api == asked.api, draft?.apiKey == asked.apiKey else { return }
      trial = failure.map(Probe.failed) ?? .passed
    }
  }

  /// A change to where the draft points makes what was found there, and any test of it, stale.
  func draftMoved() {
    found = nil
    discovery = .idle
    trial = .idle
  }

  func toggle(found id: String) {
    guard draft != nil else { return }
    if let index = draft!.models.firstIndex(where: { $0.id == id }) { draft!.models.remove(at: index) }
    else if draft!.models.count < 64 { draft!.models.append(ModelDefaults.model(id)) }
    trial = .idle
  }

  func saveDraft() {
    guard var draft, draft.ready else { return }
    draft.name = draft.name.trimmingCharacters(in: .whitespaces)
    draft.baseUrl = draft.baseUrl.trimmingCharacters(in: .whitespaces)
    if draft.id.isEmpty {
      // The id only has to be stable and unique; it is made from the name once and never shown.
      let slug = draft.name.lowercased().unicodeScalars.map { CharacterSet.alphanumerics.contains($0) && $0.isASCII ? String($0) : "-" }.joined()
        .split(separator: "-").joined(separator: "-")
      let taken = Set((models?.providers ?? []).map(\.id))
      let base = slug.isEmpty ? "provider" : String(slug.prefix(80))
      draft.id = ([base] + (2...99).map { "\(base)-\($0)" }).first { !taken.contains($0) } ?? UUID().uuidString
    }
    let entry = ProviderInput(id: draft.id, name: draft.name, api: draft.api, baseUrl: draft.baseUrl, enabled: true, apiKey: draft.apiKey.isEmpty ? nil : draft.apiKey, models: draft.models)
    Task {
      let saved = await save { input in
        if let index = input.providers.firstIndex(where: { $0.id == entry.id }) { input.providers[index] = entry } else { input.providers.append(entry) }
      }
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

  // MARK: MCP and web

  /// The servers named in a pasted configuration: the `mcpServers` object every MCP README gives, or its inside.
  static func servers(in text: String) -> [String]? {
    guard let value = JSONValue(parsing: text), case .object(let object) = value["mcpServers"] ?? value, !object.isEmpty else { return nil }
    let valid = object.allSatisfy { name, server in
      guard !name.isEmpty, name.count <= 64,
        name.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) && $0.isASCII || $0 == "_" || $0 == "-" })
      else { return false }
      if let command = server["command"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !command.isEmpty { return true }
      if let rawUrl = server["url"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines),
        let url = URL(string: rawUrl), ["http", "https"].contains(url.scheme?.lowercased()), url.host() != nil { return true }
      return false
    }
    return valid ? object.keys.sorted() : nil
  }

  func addServers(_ text: String) {
    guard let names = Self.servers(in: text) else { return }
    mcpNotice = nil
    if design {
      for name in names where !servers.contains(where: { $0.name == name }) && !pending.contains(name) { pending.append(name) }
      mcpStale = true
      return
    }
    guard let core else { return }
    Task {
      do {
        let updated = try await core.call(Modules.Mcp.Save.self, .init(json: text))
        servers = updated.servers
        pending = updated.pending
        mcpStale = updated.stale
      } catch {
        mcpNotice = "没能写入 mcp.json：\((error as? CoreError)?.code ?? error.localizedDescription)"
      }
    }
  }

  /// Servers written to `mcp.json` that the running core has not connected yet.
  private(set) var pending: [String] = []

  func removeServer(_ name: String) {
    mcpNotice = nil
    if design {
      servers.removeAll { $0.name == name }
      pending.removeAll { $0 == name }
      mcpStale = true
      return
    }
    guard let core else { return }
    Task {
      do {
        let updated = try await core.call(Modules.Mcp.Remove.self, .init(name: name))
        servers = updated.servers
        pending = updated.pending
        mcpStale = updated.stale
      } catch {
        mcpNotice = "没能移除：\((error as? CoreError)?.code ?? error.localizedDescription)"
      }
    }
  }

  func restartCore() {
    mcpStale = false
    mcpNotice = nil
    if design {
      servers += pending.map { McpServer(name: $0, description: "", status: .connected, tools: 6) }
    }
    pending = []
    loaded = design
    session.restart()
  }

  private func applyWeb(_ status: WebSettingsValue) {
    webSource = status.source
    let provider = WebSettings.Provider(status.provider)
    let loadedWeb = WebSettings(
      provider: provider,
      apiKey: "",
      baseUrl: status.baseUrl ?? "",
      hasKey: provider != .searxng && status.configured
    )
    web = loadedWeb
    savedWeb = loadedWeb
  }

  func saveWeb() {
    guard canSaveWeb else { return }
    webNotice = nil
    if design {
      web.baseUrl = web.baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
      if web.provider == .searxng {
        web.hasKey = false
      } else if !web.apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        web.hasKey = true
      }
      web.apiKey = ""
      savedWeb = web
      webSource = .file
      flashWebFeedback("已保存")
      return
    }
    guard let core else { return }
    let trimmedKey = web.apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
    let trimmedUrl = web.baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    let input = WebInput(
      provider: web.provider.protocolProvider,
      apiKey: web.provider == .searxng || trimmedKey.isEmpty ? nil : trimmedKey,
      baseUrl: trimmedUrl.isEmpty ? nil : trimmedUrl
    )
    Task {
      do {
        let saved = try await core.call(Modules.Web.Save.self, input)
        applyWeb(saved)
        flashWebFeedback("已保存")
      } catch {
        webNotice = "没能保存：\((error as? CoreError)?.code ?? error.localizedDescription)"
      }
    }
  }

  func clearWeb() {
    guard canClearWeb else { return }
    webNotice = nil
    let selectedProvider = web.provider
    if design {
      web = WebSettings(provider: selectedProvider)
      savedWeb = web
      webSource = .none
      flashWebFeedback("已清除")
      return
    }
    guard let core else { return }
    Task {
      do {
        let cleared = try await core.call(Modules.Web.Clear.self)
        applyWeb(cleared)
        web.provider = selectedProvider
        flashWebFeedback("已清除")
      } catch {
        webNotice = "没能清除：\((error as? CoreError)?.code ?? error.localizedDescription)"
      }
    }
  }

  private func flashWebFeedback(_ text: String) {
    webFeedbackTask?.cancel()
    webFeedback = text
    webFeedbackTask = Task {
      try? await Task.sleep(for: .seconds(2.2))
      guard !Task.isCancelled else { return }
      webFeedback = nil
    }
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

/// What a model can take, guessed from its name when the provider only gives the name. The same guess the core makes
/// (`inferModelCapabilities` in packages/protocol/src/modules/models.ts); the owner can correct every number.
enum ModelDefaults {
  static func model(_ id: String) -> ConfiguredModel {
    let name = id.lowercased()
    let words = Set(name.split { !$0.isLetter && !$0.isNumber }.map(String.init))
    let has = { (keys: [String]) in keys.contains { name.contains($0) } }
    let reasoning = !words.isDisjoint(with: ["o1", "o3", "o4", "r1", "qwq", "reasoner", "thinking"]) || has(["deepseek-r1", "kimi-k2"])
    let images = !words.isDisjoint(with: ["vl", "vision", "4o", "claude", "gemini", "pixtral", "llava", "o3", "o4"]) || has(["gpt-5", "gpt-4.1", "grok-4", "glm-4v", "glm-4.5v"])
    let window = has(["1m", "gemini-2.5", "gemini-2.0", "gemini-1.5", "gpt-4.1"]) ? 1_000_000
      : has(["grok", "qwen3-coder"]) ? 256_000
      : has(["claude", "o1", "o3", "o4", "codex", "200k"]) ? 200_000
      : has(["64k", "deepseek"]) ? 64_000
      : has(["32k"]) ? 32_768 : 128_000
    let output = window <= 32_768 ? 4_096 : reasoning || window >= 200_000 ? 16_384 : 8_192
    return ConfiguredModel(id: id, contextWindow: window, maxTokens: output, reasoning: reasoning, thinking: reasoning ? .medium : nil, images: images)
  }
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

/// The services most people start from, so an address and protocol never have to be typed.
enum ProviderPreset: String, CaseIterable, Identifiable {
  case openai, anthropic, google, deepseek, openrouter, moonshot, dashscope, zhipu, ollama
  var id: Self { self }

  var name: String {
    switch self {
    case .openai: "OpenAI"
    case .anthropic: "Anthropic"
    case .google: "Google"
    case .deepseek: "DeepSeek"
    case .openrouter: "OpenRouter"
    case .moonshot: "Moonshot"
    case .dashscope: "阿里百炼"
    case .zhipu: "智谱"
    case .ollama: "Ollama"
    }
  }

  var api: ProviderApi {
    switch self {
    case .openai: .openaiResponses
    case .anthropic: .anthropicMessages
    case .google: .googleGenerativeAi
    case .deepseek, .openrouter, .moonshot, .dashscope, .zhipu, .ollama: .openaiCompletions
    }
  }

  /// Each service's native or compatible base endpoint.
  var baseUrl: String {
    switch self {
    case .openai: "https://api.openai.com/v1"
    case .anthropic: "https://api.anthropic.com"
    case .google: "https://generativelanguage.googleapis.com/v1beta"
    case .deepseek: "https://api.deepseek.com/v1"
    case .openrouter: "https://openrouter.ai/api/v1"
    case .moonshot: "https://api.moonshot.cn/v1"
    case .dashscope: "https://dashscope.aliyuncs.com/compatible-mode/v1"
    case .zhipu: "https://open.bigmodel.cn/api/paas/v4"
    case .ollama: "http://localhost:11434/v1"
    }
  }

  /// A stand-in the model marks know, so a preset shows its maker's mark.
  var mark: ComposerModel { ComposerModel(id: rawValue == "dashscope" ? "qwen" : rawValue == "google" ? "gemini" : rawValue == "anthropic" ? "claude" : rawValue, label: name, provider: rawValue, providerName: name) }
}
