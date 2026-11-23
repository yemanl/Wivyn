import Foundation
import WivynKit

extension SettingsStore {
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
