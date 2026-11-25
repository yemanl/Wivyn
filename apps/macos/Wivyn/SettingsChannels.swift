import AppKit
import SwiftUI
import WivynKit

/// Telegram off-desk channel settings: Bot Token (stored core-side with 0o600, never echoed),
/// 6-digit pairing code, paired chat allowlist, proactive forwarding toggles, and quick test send.
struct ChannelsSettings: View {
  @Environment(Session.self) private var session

  @State private var status: TelegramStatus?
  @State private var loaded = false
  @State private var saving = false
  @State private var testing = false
  @State private var sendingTest = false
  @State private var pairing = false

  @State private var tokenInput = ""
  @State private var apiBaseUrlInput = ""
  @State private var notice: String?
  @State private var error: String?

  var body: some View {
    SettingsPage(
      title: "离桌通道",
      note: "离开电脑时通过 Telegram 继续和 Wivyn 对话、速记日程，并接收常驻托付和定时提醒推送。Token 仅存于本机核心，绝不回传界面。"
    ) {
      if let status, status.enabled {
        Button("断开连接") {
          Task { await disconnect(clearToken: false) }
        }
        .buttonStyle(QuietButton())
        .disabled(saving)
      }
    } content: {
      VStack(alignment: .leading, spacing: 20) {
        if let error {
          Banner(symbol: "exclamationmark.triangle", text: error, tone: Palette.rose) {
            Button("关闭") { self.error = nil }.buttonStyle(QuietButton())
          }
        }
        if let notice {
          Banner(symbol: "checkmark.circle", text: notice, tone: Palette.wisteria) {
            Button("好") { self.notice = nil }.buttonStyle(QuietButton())
          }
        }

        if session.core == nil {
          EmptyNote(title: "核心未连接", note: "等待本机核心启动后即可读取离桌通道配置。") { EmptyView() }
        } else if !loaded {
          HStack(spacing: 8) {
            Spinner(size: 12)
            Text("正在读取通道状态…").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3)
          }
        } else {
          connectionGroup
          pairingGroup
          forwardingGroup
          commandsNoteGroup
        }
      }
    }
    .accessibilityIdentifier("channels.settings")
    .task(id: session.core != nil) {
      await loadStatus()
      await listenEvents()
    }
  }

  private var connectionGroup: some View {
    SettingsGroup(title: "Telegram Bot") {
      if let bot = status?.botUsername, !bot.isEmpty {
        Tag(text: "@\(bot)")
      }
    } content: {
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 10) {
          Circle()
            .fill(statusDotColor)
            .frame(width: 7, height: 7)
          VStack(alignment: .leading, spacing: 2) {
            Text(connectionTitle)
              .font(.system(size: Metrics.ui, weight: .medium))
              .foregroundStyle(Palette.ink)
            Text(connectionSubtitle)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
          }
          Spacer(minLength: 12)
          Switch(
            isOn: Binding(
              get: { status?.enabled ?? false },
              set: { next in Task { await setEnabled(next) } }
            )
          )
          .disabled(saving || (status?.tokenConfigured != true && tokenInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
          .accessibilityIdentifier("channels.telegram.enable")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)

        Hairline()

        VStack(alignment: .leading, spacing: 10) {
          HStack(alignment: .firstTextBaseline) {
            Text("Bot Token")
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink)
            Spacer()
            if status?.tokenConfigured == true {
              Tag(text: "已安全保存")
            }
          }

          HStack(spacing: 8) {
            SecureField(
              status?.tokenConfigured == true ? "留空保持已保存的 Token，或输入新 Token 替换" : "粘贴 @BotFather 颁发的 Bot Token",
              text: $tokenInput
            )
            .textFieldStyle(.plain)
            .font(.system(size: Metrics.ui).monospaced())
            .foregroundStyle(Palette.ink)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .modifier(FieldRing(lit: false))
            .accessibilityIdentifier("channels.telegram.token")

            Button(saving ? "保存中…" : "保存") {
              Task { await saveTokenAndUrl() }
            }
            .buttonStyle(PrimaryButton())
            .disabled(saving || (tokenInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && apiBaseUrlInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
          }

          HStack(spacing: 8) {
            TextField("可选：自定义 Bot API 地址（默认 https://api.telegram.org）", text: $apiBaseUrlInput)
              .textFieldStyle(.plain)
              .font(.system(size: Metrics.meta).monospaced())
              .foregroundStyle(Palette.ink2)
              .padding(.horizontal, 10)
              .padding(.vertical, 6)
              .modifier(FieldRing(lit: false))

            Button(testing ? "测试中…" : "测试连接") {
              Task { await testConnection() }
            }
            .buttonStyle(QuietButton())
            .disabled(testing || (status?.tokenConfigured != true && tokenInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
            .accessibilityIdentifier("channels.telegram.test")

            if status?.tokenConfigured == true {
              Button("清除 Token") {
                Task { await disconnect(clearToken: true) }
              }
              .buttonStyle(QuietButton())
              .disabled(saving)
            }
          }
        }
        .padding(14)
      }
    }
  }

  private var pairingGroup: some View {
    SettingsGroup(title: "主人身份配对") {
      let count = status?.allowedChatIds.count ?? 0
      if count > 0 { Tag(text: "\(count) 个已配对") }
    } content: {
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .center, spacing: 12) {
          VStack(alignment: .leading, spacing: 3) {
            Text("一次性配对码")
              .font(.system(size: Metrics.ui, weight: .medium))
              .foregroundStyle(Palette.ink)
            Text("仅已配对的 Telegram 会话可以与 Wivyn 对话，陌生消息会被安全拒收。")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
          }
          Spacer(minLength: 8)
          Button(pairing ? "生成中…" : "生成配对码") {
            Task { await generatePairingCode() }
          }
          .buttonStyle(QuietButton())
          .disabled(pairing || status?.tokenConfigured != true)
          .accessibilityIdentifier("channels.telegram.pair")
        }
        .padding(14)

        if let code = status?.pendingPairingCode, !code.isEmpty {
          Hairline()
          HStack(spacing: 12) {
            Text("/pair \(code)")
              .font(Typeface.ui(15, weight: .semibold).monospaced())
              .foregroundStyle(Palette.wisteria)
              .textSelection(.enabled)
            Text("请在 10 分钟内发给你的 Bot")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
            Spacer()
            Button("复制命令") {
              NSPasteboard.general.clearContents()
              NSPasteboard.general.setString("/pair \(code)", forType: .string)
              notice = "已复制配对命令 /pair \(code)"
            }
            .buttonStyle(QuietButton())
          }
          .padding(.horizontal, 14)
          .padding(.vertical, 10)
          .background(Palette.wisteriaSoft.opacity(0.45))
        }

        Hairline()

        let chats = status?.allowedChatIds ?? []
        if chats.isEmpty {
          HStack {
            Text("尚未配对任何会话。配置并开启 Bot 后点击「生成配对码」，在 Telegram 发送即可绑定。")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
            Spacer()
          }
          .padding(14)
        } else {
          VStack(spacing: 0) {
            ForEach(Array(chats.enumerated()), id: \.element) { idx, chatId in
              if idx > 0 { Hairline() }
              HStack(spacing: 10) {
                Image(systemName: "checkmark.seal.fill")
                  .font(Typeface.ui(12))
                  .foregroundStyle(Palette.wisteria)
                Text("Chat ID \(chatId)")
                  .font(.system(size: Metrics.ui).monospacedDigit())
                  .foregroundStyle(Palette.ink)
                Spacer()
                Button(sendingTest ? "发送中…" : "发测试消息") {
                  Task { await sendTestMessage(to: chatId) }
                }
                .buttonStyle(QuietButton())
                .disabled(sendingTest || status?.tokenConfigured != true)

                Button("移除") {
                  Task { await removeChat(chatId) }
                }
                .buttonStyle(QuietButton())
                .disabled(saving)
              }
              .padding(.horizontal, 14)
              .padding(.vertical, 10)
            }
          }
        }
      }
    }
  }

  private var forwardingGroup: some View {
    SettingsGroup(title: "离桌主动推送") {
      VStack(spacing: 0) {
        HStack {
          VStack(alignment: .leading, spacing: 2) {
            Text("转发常驻托付告警")
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink)
            Text("当定时巡检或后台托付产出结果或报错时，推送摘要到已配对的 Telegram。")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
          }
          Spacer(minLength: 12)
          Switch(
            isOn: Binding(
              get: { status?.forwardAutomations ?? true },
              set: { next in Task { await updateForwarding(automations: next, reminders: nil) } }
            )
          )
          .disabled(saving)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)

        Hairline()

        HStack {
          VStack(alignment: .leading, spacing: 2) {
            Text("转发定时提醒")
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink)
            Text("离开电脑期间，把到点提醒同步推送到手机端。")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
          }
          Spacer(minLength: 12)
          Switch(
            isOn: Binding(
              get: { status?.forwardReminders ?? true },
              set: { next in Task { await updateForwarding(automations: nil, reminders: next) } }
            )
          )
          .disabled(saving)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
      }
    }
  }

  private var commandsNoteGroup: some View {
    SettingsGroup(title: "快捷指令") {
      VStack(alignment: .leading, spacing: 6) {
        commandRow("/today", desc: "立即查看今日日程时间轴与临近截止事项")
        commandRow("/capture <内容>", desc: "直接把想法或通知速记为待办，无需打开电脑")
        commandRow("/status", desc: "查看 Wivyn 运行状态、托付数量与连接健康度")
        commandRow("直接发消息", desc: "延续同一个长期会话，与桌面的 Wivyn 共享连续记忆")
      }
      .padding(14)
    }
  }

  private func commandRow(_ cmd: String, desc: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      Text(cmd)
        .font(.system(size: Metrics.meta, weight: .medium).monospaced())
        .foregroundStyle(Palette.wisteria)
        .frame(width: 118, alignment: .leading)
      Text(desc)
        .font(.system(size: Metrics.meta))
        .foregroundStyle(Palette.ink3)
    }
  }

  private var statusDotColor: Color {
    guard let status else { return Palette.ink4 }
    if status.connected { return Palette.wisteria }
    if status.lastError != nil { return Palette.rose }
    return Palette.ink4
  }

  private var connectionTitle: String {
    guard let status else { return "未初始化" }
    if status.connected {
      if let bot = status.botUsername { return "已连接 @\(bot)" }
      return "长轮询运行中"
    }
    if status.enabled { return "正在连接…" }
    return status.tokenConfigured ? "已暂停" : "尚未配置"
  }

  private var connectionSubtitle: String {
    guard let status else { return "等待核心连接" }
    if let err = status.lastError, !err.isEmpty { return "最近错误：\(err)" }
    if let polled = status.lastPollAt { return "最近心跳：\(polled)" }
    return status.tokenConfigured ? "打开右侧开关即可启动离桌收发" : "先在 @BotFather 创建 Bot 并粘贴 Token"
  }

  // MARK: Core Calls

  private func loadStatus() async {
    guard let core = session.core else { return }
    do {
      status = try await core.call(Modules.Channels.Status.self)
      loaded = true
    } catch {
      self.error = "读取通道状态失败：\(error.localizedDescription)"
      loaded = true
    }
  }

  private func listenEvents() async {
    guard let core = session.core else { return }
    for await event in core.events() {
      if event.module == "channels", event.event == "changed" {
        await loadStatus()
      }
    }
  }

  private func saveTokenAndUrl() async {
    guard let core = session.core else { return }
    saving = true
    defer { saving = false }
    error = nil
    let token = tokenInput.trimmingCharacters(in: .whitespacesAndNewlines)
    let url = apiBaseUrlInput.trimmingCharacters(in: .whitespacesAndNewlines)
    do {
      status = try await core.call(
        Modules.Channels.Configure.self,
        .init(
          botToken: token.isEmpty ? nil : token,
          apiBaseUrl: url.isEmpty ? nil : url
        )
      )
      tokenInput = ""
      notice = "配置已保存。"
    } catch {
      self.error = "保存失败：\(error.localizedDescription)"
    }
  }

  private func setEnabled(_ enabled: Bool) async {
    guard let core = session.core else { return }
    saving = true
    defer { saving = false }
    error = nil
    let token = tokenInput.trimmingCharacters(in: .whitespacesAndNewlines)
    do {
      status = try await core.call(
        Modules.Channels.Configure.self,
        .init(enabled: enabled, botToken: token.isEmpty ? nil : token)
      )
      if !token.isEmpty { tokenInput = "" }
    } catch {
      self.error = "切换状态失败：\(error.localizedDescription)"
    }
  }

  private func testConnection() async {
    guard let core = session.core else { return }
    testing = true
    defer { testing = false }
    error = nil
    let token = tokenInput.trimmingCharacters(in: .whitespacesAndNewlines)
    let url = apiBaseUrlInput.trimmingCharacters(in: .whitespacesAndNewlines)
    do {
      let res = try await core.call(
        Modules.Channels.TestConnection.self,
        .init(botToken: token.isEmpty ? nil : token, apiBaseUrl: url.isEmpty ? nil : url)
      )
      if res.ok {
        notice = res.botUsername.map { "连接成功：@\($0)" } ?? "连接成功。"
      } else {
        self.error = res.error ?? "连接失败，请检查 Token 或网络代理。"
      }
    } catch {
      self.error = "测试失败：\(error.localizedDescription)"
    }
  }

  private func generatePairingCode() async {
    guard let core = session.core else { return }
    pairing = true
    defer { pairing = false }
    error = nil
    do {
      let sessionRes = try await core.call(Modules.Channels.StartPairing.self)
      await loadStatus()
      notice = "配对码已生成：/pair \(sessionRes.code)"
    } catch {
      self.error = "生成配对码失败：\(error.localizedDescription)"
    }
  }

  private func removeChat(_ chatId: String) async {
    guard let core = session.core, let current = status else { return }
    saving = true
    defer { saving = false }
    let next = current.allowedChatIds.filter { $0 != chatId }
    do {
      status = try await core.call(Modules.Channels.Configure.self, .init(allowedChatIds: next))
      notice = "已移除会话 \(chatId)"
    } catch {
      self.error = "移除失败：\(error.localizedDescription)"
    }
  }

  private func sendTestMessage(to chatId: String) async {
    guard let core = session.core else { return }
    sendingTest = true
    defer { sendingTest = false }
    error = nil
    do {
      let res = try await core.call(
        Modules.Channels.SendMessage.self,
        .init(text: "你好，我是 Wivyn，这条测试消息来自你的 Mac 桌面端。", chatId: chatId)
      )
      notice = res.ok ? "已向会话 \(chatId) 发送测试消息。" : "发送未成功，请检查 Bot 状态。"
    } catch {
      self.error = "发送失败：\(error.localizedDescription)"
    }
  }

  private func updateForwarding(automations: Bool?, reminders: Bool?) async {
    guard let core = session.core else { return }
    saving = true
    defer { saving = false }
    do {
      status = try await core.call(
        Modules.Channels.Configure.self,
        .init(forwardReminders: reminders, forwardAutomations: automations)
      )
    } catch {
      self.error = "保存推送偏好失败：\(error.localizedDescription)"
    }
  }

  private func disconnect(clearToken: Bool) async {
    guard let core = session.core else { return }
    saving = true
    defer { saving = false }
    do {
      status = try await core.call(Modules.Channels.Disconnect.self, .init(clearToken: clearToken))
      notice = clearToken ? "已断开并清除本机 Token。" : "已断开 Telegram 长轮询。"
    } catch {
      self.error = "断开失败：\(error.localizedDescription)"
    }
  }
}
