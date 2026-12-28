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
          BrandIconView(icon: icon, title: skill.name, fallbackSymbol: "wand.and.stars", size: 24)
        }
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 7) {
            Text("/" + skill.name).font(.system(size: Metrics.ui, weight: .medium, design: .monospaced)).foregroundStyle(Palette.ink)
            if let commands = skill.commands, !commands.isEmpty { Tag(text: "\(commands.count) 个子命令") }
          }
          Text(skill.description).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).lineLimit(1)
        }
        Spacer(minLength: 8)
        WivynIcon(.chevronRight, size: 11, color: Palette.ink4, background: Palette.surface, active: hovered).opacity(hovered ? 1 : 0.5)
      }
      .padding(.horizontal, 14).padding(.vertical, 10)
      .modifier(Haze(radius: 0, instant: true, onHoverChange: { hovered = $0 }))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }
}

/// One Skill, read as Wivyn reads it.
private struct SkillPage: View {
  let skill: FileSkill
  @Environment(Session.self) private var session

  private var file: URL { URL(filePath: (skill.path as NSString).expandingTildeInPath) }

  var body: some View {
    NativeScrollView(showsIndicators: true, tag: "settings-tools") {
      VStack(alignment: .leading, spacing: 0) {
        Button { session.settings.open(nil) } label: {
          HStack(spacing: 5) {
            WivynIcon(.chevronLeft, size: 12, background: Palette.paper)
            Text("Skills")
          }
        }
        .buttonStyle(QuietButton()).padding(.leading, -9).padding(.bottom, 14)
        .keyboardShortcut(!session.windowSheet.isPresented ? .cancelAction : nil)

        HStack(alignment: .lastTextBaseline) {
          Text("/" + skill.name).font(Typeface.mono(19, weight: .medium)).foregroundStyle(Palette.ink)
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
  }
}

// MARK: MCP

/// Core reconciles MCP servers on save and removal. Show the connection results here.
struct McpSettings: View {
  @Environment(Session.self) private var session
  @State private var pasting = false
  @State private var reconnectingAll = false
  private var store: SettingsStore { session.settings }
  private var hasDisconnected: Bool { store.servers.contains { $0.status != .connected } }

  var body: some View {
    SettingsPage(title: "MCP", note: "接到 Wivyn 身上的外部工具。保存或移除后立即生效。") {
      HStack(spacing: 8) {
        if !store.servers.isEmpty {
          Button {
            Task {
              reconnectingAll = true
              defer { reconnectingAll = false }
              if hasDisconnected {
                await store.reconnectMcpServer(nil)
              } else {
                store.refreshMcpServers()
              }
            }
          } label: {
            ZStack {
              Text(hasDisconnected ? "重连异常" : "刷新").opacity(reconnectingAll ? 0 : 1)
              if reconnectingAll { Spinner(size: 10) }
            }
          }
          .buttonStyle(QuietButton())
          .disabled(reconnectingAll)
          .accessibilityIdentifier("mcp.reconnectAll")
        }
        Button("粘贴配置") { pasting = true }.buttonStyle(PrimaryButton())
      }
    } content: {
      if let notice = store.mcpNotice {
        Banner(symbol: "exclamationmark.triangle", text: notice, tone: Palette.rose).padding(.bottom, 18)
      }
      if store.servers.isEmpty, store.loaded {
        EmptyNote(title: "还没有接 MCP", note: "MCP 的说明里通常有一段 JSON 配置，\n整段贴进来就行。") {
          Button("粘贴配置") { pasting = true }.buttonStyle(PrimaryButton())
        }
      } else if !store.servers.isEmpty {
        SettingsGroup {
          ForEach(store.servers, id: \.name) { server in ServerRow(server: server) }
        }
      }
    }
    .windowSheet(pasting, close: { pasting = false }) { PasteForm { pasting = false } }
    .onAppear { if session.design, UserDefaults.standard.string(forKey: "sheet") == "mcp" { pasting = true } }
  }
}

private struct ServerRow: View {
  let server: McpServer
  @Environment(Session.self) private var session
  @State private var reconnecting = false

  private var statusInfo: (label: String, dot: Color, ink: Color) {
    switch server.status {
    case .connected: ("已连接", Palette.moss, Palette.ink3)
    case .connecting: ("连接中", Palette.wisteria, Palette.wisteriaInk)
    case .needsAuth: ("需要认证", Palette.wisteria, Palette.wisteriaInk)
    case .degraded: ("已降级", Palette.rose, Palette.roseInk)
    case .disconnected: ("已断开", Palette.fog, Palette.ink3)
    case .error: ("连接出错", Palette.rose, Palette.roseInk)
    }
  }

  private var diagnosticText: String? {
    if let hint = server.authHint, !hint.isEmpty {
      if let err = server.lastError, !err.isEmpty, err != hint {
        return "\(hint)\n\(err)"
      }
      return hint
    }
    if let err = server.lastError, !err.isEmpty {
      return err
    }
    return nil
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 12) {
        ZStack(alignment: .bottomTrailing) {
          BrandIconView(icon: server.icon, title: server.name, fallbackSymbol: "point.3.connected.trianglepath.dotted", size: 28)
          Circle()
            .fill(statusInfo.dot)
            .frame(width: 8, height: 8)
            .overlay(Circle().strokeBorder(Palette.surface, lineWidth: 1.5))
            .offset(x: 2, y: 2)
            .accessibilityLabel(statusInfo.label)
        }
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 7) {
            Text(server.name).font(.system(size: Metrics.ui, weight: .medium)).foregroundStyle(Palette.ink)
          }
          if !server.description.isEmpty { Text(server.description).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).lineLimit(1) }
        }
        Spacer(minLength: 8)
        HStack(spacing: 6) {
          if server.status == .connected {
            Text("\(server.toolCount) 个工具").font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(Palette.ink3)
          } else {
            Text(statusInfo.label).font(.system(size: Metrics.meta, weight: .medium)).foregroundStyle(statusInfo.ink)
            if server.status != .connecting {
              Button {
                Task {
                  reconnecting = true
                  defer { reconnecting = false }
                  await session.settings.reconnectMcpServer(server.name)
                }
              } label: {
                ZStack {
                  Text("重连").opacity(reconnecting ? 0 : 1)
                  if reconnecting { Spinner(size: 10) }
                }
              }
              .buttonStyle(QuietButton())
              .disabled(reconnecting)
              .accessibilityIdentifier("mcp.reconnect.\(server.name)")
            }
          }
          ConfirmDestructiveButton(
            confirmTitle: "确认移除",
            helpText: "移除 \(server.name)",
            accessibilityLabelText: "移除 \(server.name)",
            accessibilityId: "mcp.remove.\(server.name)"
          ) {
            session.settings.removeServer(server.name)
          } label: {
            Text("移除")
          }
        }
      }
      // Why it failed or needs auth is the whole point of the row, so it is on the row and not behind a hover.
      // Indent 40pt = 28pt BrandIconView + 12pt HStack spacing, aligning flush with server name.
      if let diagnostic = diagnosticText {
        let isAuth = server.status == .needsAuth
        Text(diagnostic).font(.system(size: Metrics.meta, design: .monospaced))
          .foregroundStyle(isAuth ? Palette.wisteriaInk : Palette.roseInk).lineSpacing(2).textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 9).padding(.vertical, 7)
          .background(isAuth ? Palette.wisteriaSoft : Palette.roseSoft, in: .rect(cornerRadius: 7))
          .padding(.leading, 40)
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 11)
    .frame(minHeight: 44)
    .contentShape(.rect)
    .contextMenu {
      Button("重新连接") {
        Task {
          reconnecting = true
          defer { reconnecting = false }
          await session.settings.reconnectMcpServer(server.name)
        }
      }
      Button("移除", role: .destructive) { session.settings.removeServer(server.name) }
    }
  }
}

/// The configuration as every MCP's README prints it, pasted whole.
private struct PasteForm: View {
  let close: () -> Void
  @Environment(Session.self) private var session
  @State private var text = ""
  @FocusState private var focused: Bool

  private var parseResult: SettingsStore.McpParseResult { SettingsStore.parseMcpServers(in: text) }
  private var names: [String]? {
    if case .valid(let names) = parseResult { return names }
    return nil
  }
  private var existingNames: Set<String> { Set(session.settings.servers.map(\.name)) }
  private var overwrittenNames: [String] { (names ?? []).filter { existingNames.contains($0) } }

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
              .font(.system(size: Metrics.label, design: .monospaced)).foregroundStyle(Palette.ink4)
              .padding(.leading, focused ? 17 : 13).padding(.trailing, 13).padding(.vertical, 8)
              .allowsHitTesting(false)
              .animation(Motion.hoverOut, value: focused)
          }
        }
      HStack(spacing: 8) {
        switch parseResult {
        case .empty:
          EmptyView()
        case .valid(let parsedNames):
          if !overwrittenNames.isEmpty {
            WivynIconLabel(
              title: "将覆盖已有配置：" + overwrittenNames.joined(separator: "、"),
              icon: .triangleAlert,
              size: 12,
              color: Palette.roseInk
            )
            .font(.system(size: Metrics.meta)).lineLimit(1)
          } else {
            WivynIconLabel(title: "会加上 " + parsedNames.joined(separator: "、"), icon: .check, size: 12, color: Palette.moss)
              .font(.system(size: Metrics.meta)).lineLimit(1)
          }
        case .invalid(let reason):
          Text(reason).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk).lineLimit(2)
        }
        Spacer(minLength: 8)
        Button("取消", action: close).buttonStyle(QuietButton()).keyboardShortcut(.cancelAction)
        Button(overwrittenNames.isEmpty ? "加上" : "覆盖并保存") { session.settings.addServers(text); close() }
          .buttonStyle(PrimaryButton())
          .keyboardShortcut(.defaultAction)
          .disabled(names == nil)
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
          let trimmedBaseUrl = store.web.baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
          let urlInvalid = !trimmedBaseUrl.isEmpty && !store.isSearxngUrlValid
          SettingsRow(title: "实例地址", note: urlInvalid ? "请输入有效的 https:// 地址（本机支持 http://localhost）。" : "你自己的或信得过的 SearXNG。") {
            Field(
              prompt: "https://…",
              text: $store.web.baseUrl,
              mono: true,
              invalid: urlInvalid,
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
          WivynIconLabel(title: feedback, icon: .check, size: 12.5, color: Palette.moss)
            .font(.system(size: Metrics.meta))
            .transition(.mist(blur: 4, scale: 0.9))
        }
        Spacer()
        if store.canClearWeb {
          ConfirmDestructiveButton(
            confirmTitle: "确认清除",
            helpText: "清除已保存的联网搜索配置",
            accessibilityLabelText: "清除配置",
            accessibilityId: "web.clear"
          ) {
            store.clearWeb()
          } label: {
            Text("清除配置")
          }
        }
        Button("保存") { store.saveWeb() }
          .buttonStyle(PrimaryButton())
          .disabled(!store.canSaveWeb)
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
