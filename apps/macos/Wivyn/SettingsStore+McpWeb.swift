import Foundation
import WivynKit

extension SettingsStore {
  // MARK: MCP and web

  enum McpParseResult: Equatable {
    case empty
    case valid([String])
    case invalid(String)
  }

  /// Parses pasted MCP configuration (`mcpServers` wrapper or raw server map) with clear diagnostics,
  /// supporting Unicode/Chinese server names up to 64 characters.
  static func parseMcpServers(in text: String) -> McpParseResult {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return .empty }
    guard let value = JSONValue(parsing: trimmed) else {
      return .invalid("JSON 语法有误，请检查括号、引号或多余逗号。")
    }
    guard case .object(let object) = value["mcpServers"] ?? value, !object.isEmpty else {
      return .invalid("至少需要包含一个 MCP 服务配置对象。")
    }
    for (name, server) in object {
      let cleanName = name.trimmingCharacters(in: .whitespacesAndNewlines)
      if cleanName.isEmpty || cleanName.count > 64 || !cleanName.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) || $0 == "_" || $0 == "-" }) {
        return .invalid("服务名「\(name)」仅支持中英文、数字、下划线或短横线（1–64 字符）。")
      }
      let hasCommand = server["command"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
      let hasUrl: Bool = {
        guard let rawUrl = server["url"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines),
              let url = URL(string: rawUrl),
              let scheme = url.scheme?.lowercased(),
              ["http", "https"].contains(scheme),
              let host = url.host(), !host.isEmpty else { return false }
        return true
      }()
      if !hasCommand && !hasUrl {
        return .invalid("服务「\(name)」缺少有效的 command 或 http(s) url。")
      }
    }
    return .valid(object.keys.sorted())
  }

  /// The servers named in a pasted configuration: the `mcpServers` object every MCP README gives, or its inside.
  static func servers(in text: String) -> [String]? {
    if case .valid(let names) = parseMcpServers(in: text) { return names }
    return nil
  }

  func addServers(_ text: String) {
    guard let names = Self.servers(in: text) else { return }
    mcpNotice = nil
    if design {
      servers.removeAll { names.contains($0.name) }
      servers += names.map { McpServer(name: $0, description: "", status: .connected, toolCount: 6) }
      return
    }
    guard let core else { return }
    Task {
      do {
        let updated = try await core.call(Modules.Mcp.Save.self, .init(json: text))
        servers = updated.servers
      } catch {
        mcpNotice = "没能写入 mcp.json：\((error as? CoreError)?.code ?? error.localizedDescription)"
      }
    }
  }

  func removeServer(_ name: String) {
    mcpNotice = nil
    if design {
      servers.removeAll { $0.name == name }
      return
    }
    guard let core else { return }
    Task {
      do {
        let updated = try await core.call(Modules.Mcp.Remove.self, .init(name: name))
        servers = updated.servers
      } catch {
        mcpNotice = "没能移除：\((error as? CoreError)?.code ?? error.localizedDescription)"
      }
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

  func reconnectMcpServer(_ name: String? = nil) async {
    mcpNotice = nil
    if design {
      if let name, let idx = servers.firstIndex(where: { $0.name == name }) {
        servers[idx].status = .connected
        servers[idx].lastError = nil
        servers[idx].authHint = nil
      } else if name == nil {
        for idx in servers.indices where servers[idx].status != .connected {
          servers[idx].status = .connected
          servers[idx].lastError = nil
          servers[idx].authHint = nil
        }
      }
      return
    }
    guard let core else { return }
    do {
      let updated = try await core.call(Modules.Mcp.Reconnect.self, .init(name: name))
      servers = updated.servers
    } catch {
      mcpNotice = "重连失败：\(error.localizedDescription)"
    }
  }

  func applyWeb(_ status: WebSettingsValue) {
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

  func flashWebFeedback(_ text: String) {
    webFeedbackTask?.cancel()
    webFeedback = text
    webFeedbackTask = Task {
      try? await Task.sleep(for: .seconds(2.2))
      guard !Task.isCancelled else { return }
      webFeedback = nil
    }
  }
}
