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
  @ObservationIgnored private unowned let session: Session
  init(session: Session) { self.session = session }

  private var core: Core? { session.core }
  private var design: Bool { session.design }

  // MARK: Models

  private(set) var models: ModelStatusValue?
  private(set) var source = ModelSettings.ModelSource.none
  private(set) var loaded = false
  private(set) var detected: GatewayDetect?
  /// A change the core refused, in its own words.
  var notice: String?
  var draft: GatewayDraft?
  private(set) var discovery = Probe.idle
  private(set) var trial = Probe.idle
  private(set) var syncing = false

  // MARK: Plugins, Skills, MCP, web

  private(set) var plugins: [PluginInfo] = []
  private(set) var selectedPlugin: PluginInfo?
  private(set) var claudeCandidates: [ClaudePluginCandidate] = []
  var pluginNotice: String?
  private(set) var pluginBusy = false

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
          name: input.gateway.name ?? "Magpie",
          api: input.gateway.api ?? .openaiCompletions,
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

  // MARK: Plugins

  func openPlugin(_ plugin: PluginInfo?) {
    selectedPlugin = plugin
    pluginNotice = nil
  }

  func refreshPluginsAndRelated() {
    guard let core else { return }
    let projectCwd = session.selected?.project?.cwd
    Task {
      let nextPlugins = (try? await core.call(Modules.Plugins.List.self)) ?? plugins
      plugins = nextPlugins
      if let current = selectedPlugin {
        selectedPlugin = nextPlugins.first(where: { $0.id == current.id })
      }
      skills = (try? await core.call(Modules.Skills.List.self, .init(cwd: projectCwd))) ?? skills
      servers = (try? await core.call(Modules.Mcp.List.self)) ?? servers
    }
  }

  func refreshMcpServers() {
    guard let core else { return }
    Task {
      if let list = try? await core.call(Modules.Mcp.List.self) {
        servers = list
      }
    }
  }

  func loadClaudeCandidates() {
    guard let core else { return }
    Task {
      claudeCandidates = (try? await core.call(Modules.Plugins.ClaudeCandidates.self)) ?? []
    }
  }

  func installPlugin(
    source: String,
    kind: PluginSourceKind?,
    mode: Modules.Plugins.Install.Input.Mode?,
    completion: @escaping (Bool) -> Void
  ) {
    pluginNotice = nil
    guard let core else { completion(false); return }
    pluginBusy = true
    Task {
      defer { pluginBusy = false }
      do {
        _ = try await core.call(Modules.Plugins.Install.self, .init(source: source, kind: kind, mode: mode))
        refreshPluginsAndRelated()
        completion(true)
      } catch {
        let code = (error as? CoreError)?.code ?? error.localizedDescription
        pluginNotice = switch code {
        case "plugin_already_exists": "同名插件已安装。"
        case "plugin_source_not_found": "找不到这个本地目录，请检查路径。"
        case "plugin_install_failed": "安装失败，请检查仓库地址或目录权限。"
        default: "安装失败：\(code)"
        }
        completion(false)
      }
    }
  }

  func togglePlugin(_ id: String, enabled: Bool) {
    pluginNotice = nil
    guard let core else { return }
    Task {
      do {
        let updated = try await core.call(Modules.Plugins.SetEnabled.self, .init(id: id, enabled: enabled))
        if let idx = plugins.firstIndex(where: { $0.id == updated.id }) { plugins[idx] = updated }
        if selectedPlugin?.id == updated.id { selectedPlugin = updated }
        refreshPluginsAndRelated()
      } catch {
        pluginNotice = "切换失败：\((error as? CoreError)?.code ?? error.localizedDescription)"
      }
    }
  }

  func savePluginConfig(_ id: String, values: [String: String]) {
    pluginNotice = nil
    guard let core else { return }
    Task {
      do {
        let updated = try await core.call(Modules.Plugins.UpdateConfig.self, .init(id: id, values: values))
        if let idx = plugins.firstIndex(where: { $0.id == updated.id }) { plugins[idx] = updated }
        if selectedPlugin?.id == updated.id { selectedPlugin = updated }
        refreshPluginsAndRelated()
      } catch {
        pluginNotice = "保存配置失败：\((error as? CoreError)?.code ?? error.localizedDescription)"
      }
    }
  }

  func removePlugin(_ id: String) {
    pluginNotice = nil
    guard let core else { return }
    Task {
      do {
        _ = try await core.call(Modules.Plugins.Remove.self, .init(id: id))
        plugins.removeAll { $0.id == id }
        if selectedPlugin?.id == id { selectedPlugin = nil }
        refreshPluginsAndRelated()
      } catch {
        pluginNotice = "移除失败：\((error as? CoreError)?.code ?? error.localizedDescription)"
      }
    }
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
