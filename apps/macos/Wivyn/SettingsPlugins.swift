import AppKit
import SwiftUI
import WivynKit

/// Plugins: Claude Code-compatible declarative bundles under `~/.wivyn/plugins/`.
struct PluginSettings: View {
  @Environment(Session.self) private var session
  @State private var installing = false
  private var store: SettingsStore { session.settings }

  var body: some View {
    Group {
      if let plugin = store.selectedPlugin {
        PluginDetailPage(plugin: plugin)
      } else {
        listPage
      }
    }
    .animation(Motion.leave, value: store.selectedPlugin?.id)
    .sheet(installing, close: { installing = false }) {
      InstallPluginSheet { installing = false }
    }
  }

  private var listPage: some View {
    SettingsPage(
      title: "Plugins",
      note: "兼容 Claude Code 规范的声明式插件包，把 Skills、MCP 和 LSP 封装成独立单元，随时一键启停或彻底移除。"
    ) {
      Button("安装插件") {
        store.loadClaudeCandidates()
        installing = true
      }
      .buttonStyle(PrimaryButton())
      .accessibilityIdentifier("plugins.install")
    } content: {
      if let notice = store.pluginNotice {
        Banner(symbol: "exclamationmark.triangle", text: notice, tone: Palette.rose).padding(.bottom, 18)
      }
      if store.plugins.isEmpty, store.loaded {
        EmptyNote(
          title: "还没有安装插件",
          note: "支持导入本地插件目录、Git 仓库，或从本机 Claude Code 已装插件中按需导入。\n插件目录与 Claude Code 相互独立，只保留你真正需要的。"
        ) {
          Button("安装插件") {
            store.loadClaudeCandidates()
            installing = true
          }
          .buttonStyle(PrimaryButton())
        }
      } else if !store.plugins.isEmpty {
        SettingsGroup(title: "已安装（\(store.plugins.count)）") {
          ForEach(store.plugins, id: \.id) { plugin in
            PluginRow(plugin: plugin) { store.openPlugin(plugin) }
          }
        }
      }
    }
  }
}

private struct PluginRow: View {
  let plugin: PluginInfo
  let open: () -> Void
  @Environment(Session.self) private var session
  @State private var hovered = false

  private var summary: String {
    var parts: [String] = []
    let skillCount = plugin.components.skills.count + plugin.components.commands.count
    if skillCount > 0 { parts.append("\(skillCount) Skills") }
    if !plugin.components.mcpServers.isEmpty { parts.append("\(plugin.components.mcpServers.count) MCP") }
    if !plugin.components.lspServers.isEmpty { parts.append("\(plugin.components.lspServers.count) LSP") }
    return parts.isEmpty ? "空插件" : parts.joined(separator: " · ")
  }

  private var enabledBinding: Binding<Bool> {
    Binding(
      get: { plugin.enabled },
      set: { session.settings.togglePlugin(plugin.id, enabled: $0) }
    )
  }

  var body: some View {
    HStack(spacing: 12) {
      Button(action: open) {
        HStack(spacing: 12) {
          BrandIconView(icon: plugin.icon, title: plugin.displayName, fallbackSymbol: "puzzlepiece.extension", size: 32)
            .opacity(plugin.enabled ? 1 : 0.48)

          VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 7) {
              Text(plugin.displayName)
                .font(.system(size: Metrics.ui, weight: .medium))
                .foregroundStyle(plugin.enabled ? Palette.ink : Palette.ink3)
              if let version = plugin.version, !version.isEmpty {
                Text("v\(version)")
                  .font(.system(size: Metrics.meta, design: .monospaced))
                  .foregroundStyle(Palette.ink4)
              }
              Tag(text: summary, tone: plugin.enabled ? Palette.ink2 : Palette.ink4)
            }
            Text(plugin.description.isEmpty ? plugin.path : plugin.description)
              .font(.system(size: Metrics.label))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
          }
          Spacer(minLength: 8)
        }
        .contentShape(.rect)
      }
      .buttonStyle(.plain)

      Switch(isOn: enabledBinding)
        .accessibilityIdentifier("plugins.toggle.\(plugin.id)")

      Button(action: open) {
        Image(systemName: "chevron.right")
          .font(.system(size: Metrics.sidebarChevron, weight: .semibold))
          .foregroundStyle(Palette.ink4)
          .opacity(hovered ? 1 : 0.45)
          .frame(width: 16, height: 24)
      }
      .buttonStyle(.plain)
    }
    .padding(.horizontal, 14).padding(.vertical, 10)
    .modifier(Haze(radius: 0, instant: true, onHoverChange: { hovered = $0 }))
  }
}

private struct PluginDetailPage: View {
  let plugin: PluginInfo
  @Environment(Session.self) private var session
  @State private var configDraft: [String: String] = [:]
  @State private var confirmRemove = false

  private var store: SettingsStore { session.settings }
  private var dirURL: URL { URL(filePath: (plugin.path as NSString).expandingTildeInPath) }

  private var enabledBinding: Binding<Bool> {
    Binding(
      get: { plugin.enabled },
      set: { store.togglePlugin(plugin.id, enabled: $0) }
    )
  }

  private var sourceLabel: String {
    switch plugin.source.kind {
    case .local: plugin.source.mode == .symlink ? "本地目录（软链接）" : "本地目录"
    case .git: "Git 仓库"
    case .claude: plugin.source.mode == .symlink ? "Claude Code 导入（软链接）" : "Claude Code 导入"
    }
  }

  var body: some View {
    NativeScrollView(showsIndicators: false, tag: "settings-plugin-detail") {
      VStack(alignment: .leading, spacing: 0) {
        Button { store.openPlugin(nil) } label: {
          HStack(spacing: 5) {
            Image(systemName: "chevron.left").font(Typeface.icon(9, weight: .semibold))
            Text("Plugins")
          }
        }
        .buttonStyle(QuietButton()).padding(.leading, -9).padding(.bottom, 14)
        .keyboardShortcut(.cancelAction)

        HStack(alignment: .center, spacing: 14) {
          BrandIconView(icon: plugin.icon, title: plugin.displayName, fallbackSymbol: "puzzlepiece.extension", size: 44)
          VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
              Text(plugin.displayName).font(Typeface.ui(19, weight: .semibold)).foregroundStyle(Palette.ink)
              if let version = plugin.version, !version.isEmpty {
                Tag(text: "v\(version)")
              }
              Tag(text: sourceLabel)
            }
            if !plugin.description.isEmpty {
              Text(plugin.description).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3).lineSpacing(3)
            }
          }
          Spacer(minLength: 8)
          Switch(isOn: enabledBinding)
        }
        .padding(.bottom, 18)

        HStack(spacing: 8) {
          Button("在访达中显示") { NSWorkspace.shared.open(dirURL) }.buttonStyle(QuietButton())
          if let homepage = plugin.homepage, let url = URL(string: homepage) {
            Button("主页") { NSWorkspace.shared.open(url) }.buttonStyle(QuietButton())
          }
          Spacer(minLength: 8)
          if confirmRemove {
            Text("确认彻底移除？").font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk)
            Button("取消") { confirmRemove = false }.buttonStyle(QuietButton())
            Button("确认移除") {
              store.removePlugin(plugin.id)
              confirmRemove = false
            }
            .buttonStyle(QuietButton())
            .foregroundStyle(Palette.roseInk)
          } else {
            Button("移除插件") { confirmRemove = true }.buttonStyle(QuietButton())
          }
        }
        .padding(.bottom, 22)

        if !plugin.warnings.isEmpty {
          Banner(symbol: "info.circle", text: plugin.warnings.joined(separator: "；"), tone: Palette.ink3)
            .padding(.bottom, 18)
        }

        SettingsGroup(title: "包含的组件") {
          componentRow(title: "Skills", items: plugin.components.skills, prefix: "/")
          componentRow(title: "Commands", items: plugin.components.commands, prefix: "/")
          componentRow(title: "MCP Servers", items: plugin.components.mcpServers, prefix: "")
          componentRow(title: "LSP Servers", items: plugin.components.lspServers, prefix: "")
        }

        if !plugin.userConfig.isEmpty {
          SettingsGroup(title: "插件配置（userConfig）") {
            VStack(alignment: .leading, spacing: 12) {
              ForEach(plugin.userConfig, id: \.key) { field in
                VStack(alignment: .leading, spacing: 4) {
                  HStack(spacing: 6) {
                    Text(field.title).font(.system(size: Metrics.ui, weight: .medium)).foregroundStyle(Palette.ink)
                    if field.required { Tag(text: "必填", tone: Palette.roseInk) }
                    if field.sensitive && field.isSet { Tag(text: "已设置", tone: Palette.moss) }
                  }
                  if let desc = field.description, !desc.isEmpty {
                    Text(desc).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
                  }
                  if field.sensitive {
                    SecureField(field.isSet ? "留空保持已保存的值" : (field.defaultValue ?? "输入密钥…"), text: binding(for: field.key))
                      .textFieldStyle(.plain)
                      .font(.system(size: Metrics.ui, design: .monospaced))
                      .padding(.horizontal, 10).padding(.vertical, 7)
                      .background(Palette.paper, in: .rect(cornerRadius: 7))
                      .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.line, lineWidth: 0.5))
                  } else {
                    TextField(field.defaultValue ?? "输入配置值…", text: binding(for: field.key))
                      .textFieldStyle(.plain)
                      .font(.system(size: Metrics.ui, design: .monospaced))
                      .padding(.horizontal, 10).padding(.vertical, 7)
                      .background(Palette.paper, in: .rect(cornerRadius: 7))
                      .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.line, lineWidth: 0.5))
                  }
                }
              }
              HStack {
                Spacer()
                Button("保存配置") {
                  store.savePluginConfig(plugin.id, values: configDraft)
                }
                .buttonStyle(PrimaryButton())
              }
              .padding(.top, 4)
            }
            .padding(14)
          }
        }
      }
      .frame(maxWidth: Metrics.column, alignment: .leading)
      .padding(.horizontal, 32).padding(.top, 40).padding(.bottom, 48)
      .frame(maxWidth: .infinity)
    }
    .onAppear {
      var initial: [String: String] = [:]
      for field in plugin.userConfig {
        if !field.sensitive, let val = field.value { initial[field.key] = val }
      }
      configDraft = initial
    }
  }

  private func binding(for key: String) -> Binding<String> {
    Binding(
      get: { configDraft[key] ?? "" },
      set: { configDraft[key] = $0 }
    )
  }

  @ViewBuilder
  private func componentRow(title: String, items: [String], prefix: String) -> some View {
    HStack(alignment: .top, spacing: 12) {
      Text(title).font(.system(size: Metrics.ui, weight: .medium)).foregroundStyle(Palette.ink2)
        .frame(width: 100, alignment: .leading)
      if items.isEmpty {
        Text("无").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink4)
      } else {
        Text(items.map { prefix + $0 }.joined(separator: "、"))
          .font(.system(size: Metrics.label, design: .monospaced))
          .foregroundStyle(Palette.ink)
          .textSelection(.enabled)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 14).padding(.vertical, 10)
  }
}

private struct InstallPluginSheet: View {
  let close: () -> Void
  @Environment(Session.self) private var session
  @State private var tab: InstallTab = .source
  @State private var sourceInput = ""
  @State private var linkMode: Modules.Plugins.Install.Input.Mode = .copy
  private var store: SettingsStore { session.settings }

  private enum InstallTab: String, CaseIterable {
    case source = "本地路径 / Git"
    case claude = "从 Claude Code 导入"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("安装插件").font(Typeface.display(17)).tracking(0.5).foregroundStyle(Palette.ink)
      Text("所有插件都独立存放在 ~/.wivyn/plugins/，不会修改 Claude Code 原环境。")
        .font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
        .padding(.top, 5).padding(.bottom, 14)

      Picker("", selection: $tab) {
        ForEach(InstallTab.allCases, id: \.self) { item in
          Text(item.rawValue).tag(item)
        }
      }
      .pickerStyle(.segmented)
      .labelsHidden()
      .padding(.bottom, 14)

      if tab == .source {
        sourceTab
      } else {
        claudeTab
      }

      HStack(spacing: 8) {
        if let notice = store.pluginNotice {
          Text(notice).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk).lineLimit(2)
        }
        Spacer(minLength: 8)
        Button("关闭", action: close).buttonStyle(QuietButton())
        if tab == .source {
          Button(store.pluginBusy ? "安装中…" : "安装") {
            let trimmed = sourceInput.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return }
            store.installPlugin(source: trimmed, kind: nil, mode: linkMode) { ok in
              if ok { close() }
            }
          }
          .buttonStyle(PrimaryButton())
          .disabled(sourceInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || store.pluginBusy)
        }
      }
      .padding(.top, 16)
    }
    .padding(.horizontal, 22).padding(.top, 20).padding(.bottom, 16)
    .frame(width: 540)
  }

  private var sourceTab: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 8) {
        TextField("本地目录路径，或 github:owner/repo、https://…git", text: $sourceInput)
          .textFieldStyle(.plain)
          .font(.system(size: Metrics.ui, design: .monospaced))
          .padding(.horizontal, 10).padding(.vertical, 8)
          .background(Palette.paper, in: .rect(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.line2, lineWidth: 0.5))
        Button("选文件夹…") {
          let panel = NSOpenPanel()
          panel.canChooseDirectories = true
          panel.canChooseFiles = false
          panel.allowsMultipleSelection = false
          if panel.runModal() == .OK, let url = panel.url {
            sourceInput = url.path
          }
        }
        .buttonStyle(QuietButton())
      }

      HStack(spacing: 12) {
        Text("本地目录导入方式").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
        Picker("", selection: $linkMode) {
          Text("复制（彻底隔离）").tag(Modules.Plugins.Install.Input.Mode.copy)
          Text("软链接（同步更新）").tag(Modules.Plugins.Install.Input.Mode.symlink)
        }
        .pickerStyle(.radioGroup)
        .horizontalRadioGroupLayout()
        .labelsHidden()
        Spacer()
      }
    }
    .padding(.vertical, 6)
  }

  private var claudeTab: some View {
    VStack(alignment: .leading, spacing: 8) {
      if store.claudeCandidates.isEmpty {
        Text("未在本机 ~/.claude/plugins/ 中发现可导入的插件。")
          .font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
          .frame(maxWidth: .infinity, alignment: .center)
          .padding(.vertical, 28)
      } else {
        NativeScrollView(shrinkToFit: true, tag: "settings-plugin-candidates") {
          VStack(spacing: 6) {
            ForEach(store.claudeCandidates, id: \.id) { item in
              HStack(spacing: 10) {
                BrandIconView(icon: item.icon, title: item.displayName, fallbackSymbol: "puzzlepiece.extension", size: 28)
                VStack(alignment: .leading, spacing: 2) {
                  HStack(spacing: 6) {
                    Text(item.displayName).font(.system(size: Metrics.ui, weight: .medium)).foregroundStyle(Palette.ink)
                    if let v = item.version, !v.isEmpty {
                      Text("v\(v)").font(.system(size: Metrics.meta, design: .monospaced)).foregroundStyle(Palette.ink4)
                    }
                  }
                  Text(item.description.isEmpty ? item.installPath : item.description)
                    .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3).lineLimit(1)
                }
                Spacer(minLength: 8)
                if item.alreadyImported {
                  Tag(text: "已导入", tone: Palette.moss)
                } else {
                  Button("导入") {
                    store.installPlugin(source: item.installPath, kind: .claude, mode: .copy) { ok in
                      if ok { store.loadClaudeCandidates() }
                    }
                  }
                  .buttonStyle(QuietButton())
                  .disabled(store.pluginBusy)
                }
              }
              .padding(.horizontal, 10).padding(.vertical, 8)
              .background(Palette.paper, in: .rect(cornerRadius: 8))
              .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.line, lineWidth: 0.5))
            }
          }
        }
        .frame(maxHeight: 220)
      }
    }
  }
}
