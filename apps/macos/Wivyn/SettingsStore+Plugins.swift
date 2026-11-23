import Foundation
import WivynKit

extension SettingsStore {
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
}
