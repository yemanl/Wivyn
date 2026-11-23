import AppKit
import SwiftUI
import WivynKit

// MARK: Skills

/// Skills are files Wivyn reads when a task calls for one. The page lists them and opens one to read; writing one is
/// asked of Wivyn in a conversation, since a Skill is made with the same tools as any other file.
struct SkillSettings: View {
  @Environment(Session.self) private var session
  private var store: SettingsStore { session.settings }

  var body: some View {
    Group {
      if let skill = store.skill { SkillPage(skill: skill) } else { list }
    }
    .animation(Motion.leave, value: store.skill?.name)
    .onAppear {
      // `-skill <name>` opens the sample on one Skill.
      if session.design, let name = UserDefaults.standard.string(forKey: "skill"), let skill = store.skills.first(where: { $0.name == name }) { store.open(skill) }
    }
  }

  private var list: some View {
    SettingsPage(title: "Skills", note: "Wivyn 学会的做法。每个 Skill 是一份说明，用得上的时候它自己会去读，你也可以用 /名字 点名。") {
      Button("让 Wivyn 写一个") { store.askForSkill() }.buttonStyle(PrimaryButton()).accessibilityIdentifier("skills.askForSkill")
    } content: {
      let groups: [(String, [FileSkill])] = [("这个项目的", store.skills.filter { $0.scope == .project }), ("哪儿都能用", store.skills.filter { $0.scope != .project })]
      if store.skills.isEmpty, store.loaded {
        EmptyNote(title: "还没有 Skill", note: "把一件你反复交代的事说给 Wivyn，让它写成 Skill，\n下次它就照着做，不用你再说一遍。") {
          Button("让 Wivyn 写一个") { store.askForSkill() }.buttonStyle(PrimaryButton())
        }
      }
      ForEach(groups.filter { !$0.1.isEmpty }, id: \.0) { title, skills in
        SettingsGroup(title: title) {
          ForEach(skills, id: \.path) { skill in SkillRow(skill: skill) { store.open(skill) } }
        }
      }
    }
  }
}

private struct SkillRow: View {
  let skill: FileSkill
  let open: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: open) {
      HStack(spacing: 12) {
        if let icon = skill.icon, !icon.isEmpty {
          BrandIconView(icon: icon, title: skill.plugin ?? skill.name, fallbackSymbol: "wand.and.stars", size: 24)
        }
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 7) {
            Text("/" + skill.name).font(.system(size: Metrics.ui, weight: .medium, design: .monospaced)).foregroundStyle(Palette.ink)
            if let plugin = skill.plugin, !plugin.isEmpty { Tag(text: plugin, tone: Palette.wisteriaInk) }
            if let commands = skill.commands, !commands.isEmpty { Tag(text: "\(commands.count) 个子命令") }
          }
          Text(skill.description).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).lineLimit(1)
        }
        Spacer(minLength: 8)
        Image(systemName: "chevron.right").font(.system(size: Metrics.sidebarChevron, weight: .semibold)).foregroundStyle(Palette.ink4).opacity(hovered ? 1 : 0.5)
      }
      .padding(.horizontal, 14).padding(.vertical, 10)
      .modifier(Haze(radius: 0, instant: true))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
  }
}

/// One Skill, read as Wivyn reads it.
private struct SkillPage: View {
  let skill: FileSkill
  @Environment(Session.self) private var session

  private var file: URL { URL(filePath: (skill.path as NSString).expandingTildeInPath) }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        Button { session.settings.open(nil) } label: {
          HStack(spacing: 5) {
            Image(systemName: "chevron.left").font(.system(size: 9, weight: .semibold))
            Text("Skills")
          }
        }
        .buttonStyle(QuietButton()).padding(.leading, -9).padding(.bottom, 14)
        .keyboardShortcut(.cancelAction)

        HStack(alignment: .lastTextBaseline) {
          Text("/" + skill.name).font(.system(size: 19, weight: .medium, design: .monospaced)).foregroundStyle(Palette.ink)
          if let plugin = skill.plugin, !plugin.isEmpty { Tag(text: "来自 \(plugin)", tone: Palette.wisteriaInk) }
          Tag(text: skill.scope == .project ? "这个项目的" : "哪儿都能用")
          Spacer(minLength: 8)
          Button("在访达中显示") { NSWorkspace.shared.activateFileViewerSelecting([file]) }.buttonStyle(QuietButton())
          Button("用编辑器打开") { NSWorkspace.shared.open(file) }.buttonStyle(QuietButton())
        }
        Text(skill.description).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3).lineSpacing(3).padding(.top, 7)
        if let commands = skill.commands, !commands.isEmpty {
          HStack(spacing: 6) {
            ForEach(commands, id: \.self) { Tag(text: "/\(skill.name) \($0)") }
          }
          .padding(.top, 10)
        }
        Text(skill.path).font(.system(size: Metrics.meta, design: .monospaced)).foregroundStyle(Palette.ink4).textSelection(.enabled).padding(.top, 10)
        Hairline().padding(.vertical, 20)
        if let instructions = skill.instructions {
          Prose(text: instructions, live: false).padding(.horizontal, -Prose.bleed)
        } else {
          HStack(spacing: 6) { Spinner(size: 10); Text("正在读").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3) }
        }
      }
      .frame(maxWidth: Metrics.column, alignment: .leading)
      .padding(.horizontal, 32).padding(.top, 28).padding(.bottom, 48)
      .frame(maxWidth: .infinity)
    }
    .scrollIndicators(.never)
  }
}

// MARK: MCP

/// MCP servers from `mcp.json`: who connected, who did not and why. The core reads the file once as it starts, so a
/// change waits for a restart, and the page says so.
struct McpSettings: View {
  @Environment(Session.self) private var session
  @State private var pasting = false
  private var store: SettingsStore { session.settings }

  var body: some View {
    SettingsPage(title: "MCP", note: "接到 Wivyn 身上的外部工具。保存、移除或启停插件后会自动热生效，不需要重启核心。") {
      Button("粘贴配置") { pasting = true }.buttonStyle(PrimaryButton())
    } content: {
      if let notice = store.mcpNotice {
        Banner(symbol: "exclamationmark.triangle", text: notice, tone: Palette.rose).padding(.bottom, 18)
      }
      if store.mcpStale {
        Banner(symbol: "arrow.clockwise", text: "配置改了。核心启动时才读它，重启一下才生效，对话都还在。") {
          Button("重启核心") { store.restartCore() }.buttonStyle(QuietButton())
        }
        .padding(.bottom, 18)
      }
      if store.servers.isEmpty, store.pending.isEmpty, store.loaded {
        EmptyNote(title: "还没有接 MCP", note: "MCP 的说明里通常有一段 JSON 配置，\n整段贴进来就行。") {
          Button("粘贴配置") { pasting = true }.buttonStyle(PrimaryButton())
        }
      } else if !store.servers.isEmpty || !store.pending.isEmpty {
        SettingsGroup {
          ForEach(store.servers, id: \.name) { server in ServerRow(server: server, tools: server.tools) }
          ForEach(store.pending, id: \.self) { name in PendingServerRow(name: name) }
        }
      }
    }
    .sheet(pasting, close: { pasting = false }) { PasteForm { pasting = false } }
    .onAppear { if session.design, UserDefaults.standard.string(forKey: "sheet") == "mcp" { pasting = true } }
  }
}

private struct PendingServerRow: View {
  let name: String
  @Environment(Session.self) private var session
  @State private var hovered = false

  var body: some View {
    HStack(spacing: 10) {
      Circle().strokeBorder(Palette.fog, lineWidth: 1.2).frame(width: 7, height: 7)
      Text(name).font(.system(size: Metrics.ui, weight: .medium)).foregroundStyle(Palette.ink2)
      Spacer()
      if hovered {
        Button("移除") { session.settings.removeServer(name) }.buttonStyle(QuietButton())
      } else {
        Text("重启后连接").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
      }
    }
    .padding(.horizontal, 14).frame(height: 44)
    .contentShape(.rect)
    .onHover { hovered = $0 }
  }
}

private struct ServerRow: View {
  let server: McpServer
  let tools: Int?
  @Environment(Session.self) private var session
  @State private var hovered = false

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 12) {
        ZStack(alignment: .bottomTrailing) {
          BrandIconView(icon: server.icon, title: server.name, fallbackSymbol: "point.3.connected.trianglepath.dotted", size: 28)
          Circle()
            .fill(server.status == .connected ? Palette.moss : Palette.rose)
            .frame(width: 8, height: 8)
            .overlay(Circle().strokeBorder(Palette.surface, lineWidth: 1.5))
            .offset(x: 2, y: 2)
            .accessibilityLabel(server.status == .connected ? "已连接" : "没连上")
        }
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 7) {
            Text(server.name).font(.system(size: Metrics.ui, weight: .medium)).foregroundStyle(Palette.ink)
            if let plugin = server.plugin, !plugin.isEmpty {
              Tag(text: plugin, tone: Palette.wisteriaInk)
            }
          }
          if !server.description.isEmpty { Text(server.description).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).lineLimit(1) }
        }
        Spacer(minLength: 8)
        if hovered, server.plugin == nil {
          Button("移除") { session.settings.removeServer(server.name) }.buttonStyle(QuietButton())
        } else if server.status == .connected {
          if let tools { Text("\(tools) 个工具").font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(Palette.ink3) }
        } else {
          Text("没连上").font(.system(size: Metrics.meta, weight: .medium)).foregroundStyle(Palette.roseInk)
        }
      }
      // Why it failed is the whole point of the row, so it is on the row and not behind a hover.
      if let error = server.error {
        Text(error).font(.system(size: Metrics.meta, design: .monospaced)).foregroundStyle(Palette.roseInk).lineSpacing(2).textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 9).padding(.vertical, 7)
          .background(Palette.roseSoft, in: .rect(cornerRadius: 7))
          .padding(.leading, 17)
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 11)
    .frame(minHeight: 44)
    .contentShape(.rect)
    .onHover { hovered = $0 }
  }
}

/// The configuration as every MCP's README prints it, pasted whole.
private struct PasteForm: View {
  let close: () -> Void
  @Environment(Session.self) private var session
  @State private var text = ""
  @FocusState private var focused: Bool

  private var names: [String]? { SettingsStore.servers(in: text) }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("粘贴 MCP 配置").font(Typeface.display(17)).tracking(0.5).foregroundStyle(Palette.ink)
      Text("带不带外层的 mcpServers 都行。同名的会被新的替换。").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).padding(.top, 6).padding(.bottom, 14)
      TextEditor(text: $text)
        .font(.system(size: Metrics.label, design: .monospaced)).foregroundStyle(Palette.ink)
        .scrollContentBackground(.hidden)
        .focused($focused)
        .padding(8)
        .frame(height: 190)
        .background(Palette.paper, in: .rect(cornerRadius: 9))
        .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(focused ? Palette.wisteria : Palette.line2, lineWidth: focused ? 1 : 0.5))
        .overlay(alignment: .topLeading) {
          if text.isEmpty {
            Text("{\n  \"mcpServers\": {\n    \"github\": { \"command\": \"npx\", \"args\": [\"-y\", \"@modelcontextprotocol/server-github\"] }\n  }\n}")
              .font(.system(size: Metrics.label, design: .monospaced)).foregroundStyle(Palette.ink4).padding(.horizontal, 13).padding(.vertical, 8).allowsHitTesting(false)
          }
        }
      HStack(spacing: 8) {
        if let names {
          Label("会加上 " + names.joined(separator: "、"), systemImage: "checkmark").font(.system(size: Metrics.meta)).foregroundStyle(Palette.moss).lineLimit(1)
        } else if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          Text("读不出来。得是 JSON，每个 server 要有 command 或 url。").font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk)
        }
        Spacer(minLength: 8)
        Button("取消", action: close).buttonStyle(QuietButton())
        Button("加上") { session.settings.addServers(text); close() }.buttonStyle(PrimaryButton()).keyboardShortcut(.defaultAction)
          .disabled(names == nil).opacity(names == nil ? 0.45 : 1)
      }
      .padding(.top, 14)
    }
    .padding(.horizontal, 22).padding(.top, 20).padding(.bottom, 14)
    .frame(width: 540)
    .onAppear {
      focused = true
      if session.design, UserDefaults.standard.string(forKey: "sheet") == "mcp" {
        text = "{\n  \"mcpServers\": {\n    \"figma\": { \"url\": \"https://mcp.figma.com/mcp\" },\n    \"sqlite\": { \"command\": \"uvx\", \"args\": [\"mcp-server-sqlite\", \"--db-path\", \"~/notes.db\"] }\n  }\n}"
      }
    }
  }
}

// MARK: 联网

/// Where `web_search` looks things up (`<home>/web.json`).
struct WebSettingsPage: View {
  @Environment(Session.self) private var session

  var body: some View {
    @Bindable var store = session.settings
    SettingsPage(title: "联网", note: "Wivyn 查资料用的搜索服务。读网页不用配，开箱就能用。") {
      if store.webSource == .environment {
        Banner(symbol: "terminal", text: "现在的搜索 Key 来自环境变量。在这里保存一次，就会写进 web.json，以后以文件为准。").padding(.bottom, 18)
      }
      if let notice = store.webNotice {
        Banner(symbol: "exclamationmark.triangle", text: notice, tone: Palette.rose).padding(.bottom, 18)
      }
      SettingsGroup(title: "搜索") {
        if store.isCurrentWebConfigured {
          Tag(text: "已配置", tone: Palette.moss)
        }
      } content: {
        SettingsRow(title: "用哪家搜") {
          Choice(options: WebSettings.Provider.allCases, selection: $store.web.provider) { Text($0.title) }
        }
        if store.web.provider == .searxng {
          SettingsRow(title: "实例地址", note: "你自己的或信得过的 SearXNG。") {
            Field(
              prompt: "https://…",
              text: $store.web.baseUrl,
              mono: true,
              valid: store.isCurrentWebConfigured,
              accessibilityId: "web.baseUrl"
            )
            .frame(width: 280)
          }
        } else {
          SettingsRow(title: "Key", note: store.hasSavedWebKey ? "已保存，不会回显。" : "去 \(store.web.provider.title) 的控制台要一个。") {
            Field(
              prompt: store.hasSavedWebKey ? "已保存，留空就沿用" : "贴在这里",
              text: $store.web.apiKey,
              secret: true,
              mono: true,
              valid: store.hasSavedWebKey && store.web.apiKey.isEmpty,
              accessibilityId: "web.apiKey"
            )
            .frame(width: 280)
          }
        }
      }
      HStack(spacing: 10) {
        if let feedback = store.webFeedback {
          Label(feedback, systemImage: "checkmark")
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.moss)
            .transition(.mist(blur: 4, scale: 0.9))
        }
        Spacer()
        if store.canClearWeb {
          Button("清除配置") { store.clearWeb() }
            .buttonStyle(QuietButton())
            .accessibilityIdentifier("web.clear")
        }
        Button("保存") { store.saveWeb() }
          .buttonStyle(PrimaryButton())
          .disabled(!store.canSaveWeb)
          .opacity(!store.canSaveWeb ? 0.45 : 1)
          .accessibilityIdentifier("web.save")
      }
      .animation(Motion.hoverOut, value: store.webFeedback)
      .padding(.top, -10).padding(.bottom, 24)

      SettingsGroup(title: "读网页") {
        SettingsRow(title: "web_fetch", note: "公网优先用已配的 Exa / Tavily 提取正文，其余自动回退本地抓取。") { Tag(text: "一直可用", tone: Palette.moss) }
      }
    }
  }
}

// MARK: LSP

/// Language Server Protocol management: shows which servers are active, ready, missing, or disabled,
/// lets the owner toggle or stop them live, and opens `~/.wivyn/lsp.json` for custom languages.
struct LspSettings: View {
  @Environment(Session.self) private var session

  private var overview: LspOverview? { session.lsp }
  private var servers: [LspServerStatus] { overview?.servers ?? [] }
  private var activeCount: Int { servers.filter { $0.status == .active }.count }

  var body: some View {
    SettingsPage(title: "LSP", note: "代码语义跳转与改后实时报错。按文件后缀自动懒启动，不会多占对话 token，闲置 5 分钟自动回收。") {
      Button("刷新状态") { session.refreshLsp() }.buttonStyle(QuietButton())
    } content: {
      if servers.isEmpty {
        HStack(spacing: 6) {
          Spinner(size: 10)
          Text("正在检查本机语言服务").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
        }
        .padding(.vertical, 12)
      } else {
        SettingsGroup(title: "语言服务") {
          if activeCount > 0 {
            Tag(text: "\(activeCount) 个已激活", tone: Palette.moss)
          }
        } content: {
          ForEach(servers, id: \.id) { server in
            LspServerRow(server: server)
          }
        }
      }

      if let configPath = overview?.configPath {
        SettingsGroup(title: "自定义配置") {
          SettingsRow(title: "lsp.json", note: "可在配置文件里新增其他语言服务，或覆盖命令与参数，保存后自动生效。") {
            HStack(spacing: 8) {
              Button("在访达中显示") { revealConfig(configPath) }.buttonStyle(QuietButton())
              Button("打开配置") { openConfig(configPath) }.buttonStyle(QuietButton())
            }
          }
        }
      }
    }
    .onAppear { session.refreshLsp() }
  }

  private func ensureConfigExists(_ path: String) -> URL {
    let url = URL(filePath: (path as NSString).expandingTildeInPath)
    if !FileManager.default.fileExists(atPath: url.path) {
      let starter = "{\n  \"servers\": {}\n}\n"
      try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try? starter.write(to: url, atomically: true, encoding: .utf8)
    }
    return url
  }

  private func revealConfig(_ path: String) {
    let url = ensureConfigExists(path)
    NSWorkspace.shared.activateFileViewerSelecting([url])
  }

  private func openConfig(_ path: String) {
    let url = ensureConfigExists(path)
    NSWorkspace.shared.open(url)
  }
}

private struct LspServerRow: View {
  let server: LspServerStatus
  @Environment(Session.self) private var session
  @State private var copied = false

  private var enabledBinding: Binding<Bool> {
    Binding(
      get: { server.status != .disabled },
      set: { session.toggleLsp(server.id, enabled: $0) }
    )
  }

  private var extPreview: String {
    let shown = server.extensions.prefix(4).joined(separator: " ")
    return server.extensions.count > 4 ? "\(shown) …" : shown
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 10) {
        statusDot
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 7) {
            Text(server.displayName)
              .font(.system(size: Metrics.ui, weight: .medium))
              .foregroundStyle(server.status == .disabled ? Palette.ink3 : Palette.ink)
            Text(extPreview)
              .font(.system(size: Metrics.meta, design: .monospaced))
              .foregroundStyle(Palette.ink4)
              .lineLimit(1)
            if let plugin = server.plugin, !plugin.isEmpty {
              Tag(text: plugin, tone: Palette.wisteriaInk)
            } else if server.custom {
              Tag(text: "自定义")
            }
          }
          subtitleView
        }
        Spacer(minLength: 8)
        statusBadge
        Switch(isOn: enabledBinding)
          .accessibilityIdentifier("lsp.toggle.\(server.id)")
      }

      if server.status == .active, !server.instances.isEmpty {
        VStack(alignment: .leading, spacing: 5) {
          ForEach(server.instances, id: \.root) { inst in
            HStack(spacing: 8) {
              Image(systemName: "folder").font(.system(size: 10)).foregroundStyle(Palette.ink4)
              Text(URL(filePath: inst.root).lastPathComponent)
                .font(.system(size: Metrics.meta, weight: .medium))
                .foregroundStyle(Palette.ink2)
                .lineLimit(1)
              Text(inst.root)
                .font(.system(size: Metrics.meta, design: .monospaced))
                .foregroundStyle(Palette.ink4)
                .lineLimit(1)
                .truncationMode(.middle)
              Text("· \(inst.openedDocs) 个文件")
                .font(.system(size: Metrics.meta).monospacedDigit())
                .foregroundStyle(Palette.ink3)
              Spacer(minLength: 6)
              Button("停止") { session.stopLsp(server.id, root: inst.root) }
                .buttonStyle(QuietButton())
            }
            .padding(.horizontal, 9).padding(.vertical, 6)
            .background(Palette.well, in: .rect(cornerRadius: 7))
          }
        }
        .padding(.leading, 17)
      }

      if server.status == .missing, let hint = server.installHint {
        HStack(spacing: 8) {
          Text(hint)
            .font(.system(size: Metrics.meta, design: .monospaced))
            .foregroundStyle(Palette.ink3)
            .lineLimit(2)
            .textSelection(.enabled)
          Spacer(minLength: 6)
          Button(copied ? "已复制" : "复制命令") {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(hint, forType: .string)
            copied = true
            Task {
              try? await Task.sleep(for: .seconds(1.8))
              copied = false
            }
          }
          .buttonStyle(QuietButton())
        }
        .padding(.horizontal, 9).padding(.vertical, 6)
        .background(Palette.well, in: .rect(cornerRadius: 7))
        .padding(.leading, 17)
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 11)
    .frame(minHeight: 44)
  }

  @ViewBuilder
  private var statusDot: some View {
    switch server.status {
    case .active:
      Circle().fill(Palette.moss).frame(width: 7, height: 7).accessibilityLabel("已激活")
    case .ready:
      Circle().fill(Palette.wisteria).frame(width: 7, height: 7).accessibilityLabel("已就绪")
    case .missing:
      Circle().strokeBorder(Palette.fog, lineWidth: 1.2).frame(width: 7, height: 7).accessibilityLabel("未安装")
    case .disabled:
      Circle().strokeBorder(Palette.line, lineWidth: 1.2).frame(width: 7, height: 7).accessibilityLabel("已禁用")
    }
  }

  @ViewBuilder
  private var subtitleView: some View {
    switch server.status {
    case .active:
      Text("正在为 \(server.instances.count) 个工作区提供语义跳转与实时诊断")
        .font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
    case .ready:
      if let binary = server.binary {
        Text(binary)
          .font(.system(size: Metrics.meta, design: .monospaced))
          .foregroundStyle(Palette.ink4)
          .lineLimit(1).truncationMode(.middle)
      }
    case .missing:
      Text("本机尚未安装，遇到对应项目时我也会主动询问你是否安装")
        .font(.system(size: Metrics.label)).foregroundStyle(Palette.ink4)
    case .disabled:
      Text("已停用，不会自动拉起该语言服务")
        .font(.system(size: Metrics.label)).foregroundStyle(Palette.ink4)
    }
  }

  @ViewBuilder
  private var statusBadge: some View {
    switch server.status {
    case .active:
      Tag(text: "已激活", tone: Palette.moss)
    case .ready:
      Tag(text: "已就绪", tone: Palette.wisteriaInk)
    case .missing:
      Text("未安装").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
    case .disabled:
      Text("已禁用").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
    }
  }
}
