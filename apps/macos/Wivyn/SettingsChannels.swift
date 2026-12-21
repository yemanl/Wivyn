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
  @State private var showAdvancedUrl = false

  @State private var tokenInput = ""
  @State private var apiBaseUrlInput = ""
  @State private var notice: String?
  @State private var error: String?

  @FocusState private var tokenFocused: Bool
  @FocusState private var urlFocused: Bool

  private var trimmedToken: String { tokenInput.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var trimmedUrl: String { apiBaseUrlInput.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var savedApiBaseUrl: String { status?.apiBaseUrl ?? "" }
  private var urlChanged: Bool { trimmedUrl != savedApiBaseUrl }
  private var canSaveCredentials: Bool { !saving && (!trimmedToken.isEmpty || urlChanged) }
  private var canEnable: Bool { !saving && (status?.tokenConfigured == true || !trimmedToken.isEmpty) }

  var body: some View {
    SettingsPage(
      title: "离桌通道",
      note: "离开电脑时通过 Telegram 继续和 Wivyn 对话、速记日程，并接收常驻托付和定时提醒推送。Token 仅存于本机核心，绝不回传界面。"
    ) {
      if let status, status.enabled {
        Button("断开连接") { Task { await disconnect(clearToken: false) } }
          .buttonStyle(QuietButton())
          .disabled(saving)
      }
    } content: {
      if let error {
        Banner(symbol: "exclamationmark.triangle", text: error, tone: Palette.rose) {
          Button("关闭") { self.error = nil }.buttonStyle(QuietButton())
        }
        .padding(.bottom, 16)
      }
      if let notice {
        Banner(symbol: "checkmark.circle", text: notice, tone: Palette.wisteria) {
          Button("好") { self.notice = nil }.buttonStyle(QuietButton())
        }
        .padding(.bottom, 16)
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
        commandsReference
      }
    }
    .accessibilityIdentifier("channels.settings")
    .task(id: session.core != nil) {
      await loadStatus()
      await listenEvents()
    }
  }

  // MARK: Connection

  private var connectionGroup: some View {
    SettingsGroup(title: "Telegram Bot") {
      if let bot = status?.botUsername, !bot.isEmpty {
        Tag(text: "@\(bot)", tone: Palette.wisteriaInk, ground: Palette.wisteriaSoft)
      }
    } content: {
      HStack(spacing: 12) {
        Circle()
          .fill(statusDotColor)
          .frame(width: 7, height: 7)
        VStack(alignment: .leading, spacing: 2) {
          Text(connectionTitle)
            .font(.system(size: Metrics.ui, weight: .medium))
            .foregroundStyle(Palette.ink)
          Text(connectionSubtitle)
            .font(.system(size: Metrics.meta))
            .foregroundStyle(status?.lastError != nil ? Palette.roseInk : Palette.ink3)
            .lineLimit(1)
            .truncationMode(.tail)
        }
        Spacer(minLength: 12)
        Switch(
          isOn: Binding(
            get: { status?.enabled ?? false },
            set: { next in Task { await setEnabled(next) } }
          )
        )
        .disabled(!canEnable)
        .accessibilityIdentifier("channels.telegram.enable")
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 12)

      VStack(alignment: .leading, spacing: 10) {
        HStack(alignment: .firstTextBaseline) {
          Text("Bot Token")
            .font(.system(size: Metrics.label, weight: .medium))
            .foregroundStyle(Palette.ink2)
          Spacer()
          if status?.tokenConfigured == true {
            Tag(text: "已安全保存", tone: Palette.moss, ground: Palette.well)
          }
        }

        HStack(spacing: 8) {
          SecureField(
            status?.tokenConfigured == true ? "留空保持已保存的 Token，或粘贴新 Token 替换" : "粘贴 @BotFather 颁发的 Bot Token",
            text: $tokenInput
          )
          .textFieldStyle(.plain)
          .font(Typeface.mono(Metrics.ui))
          .foregroundStyle(Palette.ink)
          .focused($tokenFocused)
          .onSubmit { if !trimmedToken.isEmpty { Task { await saveTokenAndUrl() } } }
          .modifier(FieldRing(lit: tokenFocused, height: 32))
          .accessibilityIdentifier("channels.telegram.token")

          Button(saving ? "保存中…" : "保存") { Task { await saveTokenAndUrl() } }
            .buttonStyle(PrimaryButton())
            .disabled(!canSaveCredentials)
        }

        HStack(spacing: 8) {
          Button {
            withAnimation(Motion.leave) { showAdvancedUrl.toggle() }
          } label: {
            HStack(spacing: 4) {
              WivynIcon(showAdvancedUrl ? .chevronDown : .chevronRight, size: 12, color: Palette.ink3, background: Palette.surface, trigger: showAdvancedUrl)
              Text("自定义 Bot API 地址")
                .font(.system(size: Metrics.meta))
            }
            .foregroundStyle(Palette.ink3)
          }
          .buttonStyle(.plain)

          Spacer(minLength: 8)

          Button(testing ? "测试中…" : "测试连接") { Task { await testConnection() } }
            .buttonStyle(QuietButton())
            .disabled(testing || (status?.tokenConfigured != true && trimmedToken.isEmpty))
            .accessibilityIdentifier("channels.telegram.test")

          if status?.tokenConfigured == true {
            Button("清除 Token") { Task { await disconnect(clearToken: true) } }
              .buttonStyle(QuietButton())
              .disabled(saving)
          }
        }

        if showAdvancedUrl {
          HStack(spacing: 8) {
            TextField(
              "",
              text: $apiBaseUrlInput,
              prompt: Text(verbatim: "默认 https://api.telegram.org（支持自建反代）").foregroundStyle(Palette.ink4)
            )
            .textFieldStyle(.plain)
            .font(Typeface.mono(Metrics.meta))
            .foregroundStyle(Palette.ink2)
            .focused($urlFocused)
            .onSubmit { if canSaveCredentials { Task { await saveTokenAndUrl() } } }
            .modifier(FieldRing(lit: urlFocused, height: 30))
            .accessibilityIdentifier("channels.telegram.apiBaseUrl")

            if !savedApiBaseUrl.isEmpty || !trimmedUrl.isEmpty {
              Button("恢复默认") {
                apiBaseUrlInput = ""
                if !savedApiBaseUrl.isEmpty {
                  Task { await clearApiBaseUrl() }
                }
              }
              .buttonStyle(QuietButton())
              .disabled(saving)
            }
          }
        }
      }
      .padding(14)
    }
  }

  // MARK: Pairing

  private var pairingGroup: some View {
    let chats = status?.allowedChatIds ?? []
    return SettingsGroup(title: "主人身份配对") {
      if !chats.isEmpty { Tag(text: "\(chats.count) 个已配对", tone: Palette.ink2) }
    } content: {
      SettingsRow(
        title: "一次性配对码",
        note: "仅已配对的 Telegram 会话可以与 Wivyn 对话，陌生消息会被安全拒收。"
      ) {
        Button(pairing ? "生成中…" : "生成配对码") { Task { await generatePairingCode() } }
          .buttonStyle(QuietButton())
          .disabled(pairing || status?.tokenConfigured != true)
          .accessibilityIdentifier("channels.telegram.pair")
      }

      if let code = status?.pendingPairingCode, !code.isEmpty {
        HStack(spacing: 12) {
          VStack(alignment: .leading, spacing: 2) {
            Text("/pair \(code)")
              .font(Typeface.mono(15, weight: .semibold))
              .foregroundStyle(Palette.wisteriaInk)
              .textSelection(.enabled)
            Text(pairingExpiryHint)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
          }
          Spacer(minLength: 8)
          Button("复制命令") {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString("/pair \(code)", forType: .string)
            notice = "已复制配对命令 /pair \(code)"
          }
          .buttonStyle(QuietButton())
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .background(Palette.wisteriaSoft.opacity(0.45))
      }

      if chats.isEmpty {
        Text("尚未配对任何会话。开启 Bot 后点击「生成配对码」，在 Telegram 发给你的 Bot 即可绑定。")
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.ink3)
          .padding(14)
      } else {
        ForEach(chats, id: \.self) { chatId in
          HStack(spacing: 10) {
            WivynIcon(.shieldCheck, size: 14, color: Palette.wisteria, emphasized: true, background: Palette.surface)
            Text("Chat \(chatId)")
              .font(Typeface.mono(Metrics.ui))
              .foregroundStyle(Palette.ink)
            Spacer(minLength: 8)
            Button(sendingTest ? "发送中…" : "发测试消息") { Task { await sendTestMessage(to: chatId) } }
              .buttonStyle(QuietButton())
              .disabled(sendingTest || status?.tokenConfigured != true)
            Button("移除") { Task { await removeChat(chatId) } }
              .buttonStyle(QuietButton())
              .disabled(saving)
          }
          .padding(.horizontal, 14)
          .padding(.vertical, 10)
        }
      }
    }
  }

  // MARK: Forwarding & Commands

  private var forwardingGroup: some View {
    SettingsGroup(title: "离桌主动推送") {
      SettingsRow(
        title: "转发常驻托付告警",
        note: "当定时巡检或后台托付产出结果或报错时，推送摘要到已配对的 Telegram。"
      ) {
        Switch(
          isOn: Binding(
            get: { status?.forwardAutomations ?? true },
            set: { next in Task { await updateForwarding(automations: next, reminders: nil) } }
          )
        )
        .disabled(saving)
      }

      SettingsRow(
        title: "转发定时提醒",
        note: "离开电脑期间，把到点提醒同步推送到手机端。"
      ) {
        Switch(
          isOn: Binding(
            get: { status?.forwardReminders ?? true },
            set: { next in Task { await updateForwarding(automations: nil, reminders: next) } }
          )
        )
        .disabled(saving)
      }
    }
  }

  private var commandsReference: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text("手机端可用指令")
        .font(Typeface.label(Metrics.label)).tracking(1)
        .foregroundStyle(Palette.ink4)
      VStack(alignment: .leading, spacing: 4) {
        commandLine("/today", "查看今日时间轴与临近截止事项")
        commandLine("/capture <内容>", "把通知或念头直接记为待办，无需回电脑")
        commandLine("/status", "检查 Wivyn 运行状态与托付概览")
        commandLine("直接发消息", "延续桌面同一会话，与她共享连续记忆")
      }
    }
    .padding(.horizontal, 4)
  }

  private func commandLine(_ cmd: String, _ desc: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      Text(cmd)
        .font(Typeface.mono(Metrics.meta, weight: .medium))
        .foregroundStyle(Palette.wisteriaInk)
        .frame(width: 112, alignment: .leading)
      Text(desc)
        .font(.system(size: Metrics.meta))
        .foregroundStyle(Palette.ink3)
    }
  }

  // MARK: Status Helpers

  private var statusDotColor: Color {
    guard let status else { return Palette.ink4 }
    if status.connected { return Palette.moss }
    if status.lastError != nil { return Palette.rose }
    if status.enabled { return Palette.wisteria }
    return Palette.ink4
  }

  private var connectionTitle: String {
    guard let status else { return "未初始化" }
    if status.connected {
      return status.botUsername.map { "已连接 @\($0)" } ?? "长轮询运行中"
    }
    if status.enabled { return "正在连接…" }
    return status.tokenConfigured ? "已暂停" : "尚未配置"
  }

  private var connectionSubtitle: String {
    guard let status else { return "等待核心连接" }
    if let err = status.lastError, !err.isEmpty { return "最近错误：\(err)" }
    if status.connected, let polled = status.lastPollAt { return "最近心跳：\(formatRelativeTime(polled))" }
    if status.connected { return "已连接，等待消息与心跳" }
    if status.enabled { return "正在校验 Bot 连通性…" }
    return status.tokenConfigured ? "打开右侧开关即可启动离桌收发" : "先在 @BotFather 创建 Bot 并粘贴 Token"
  }

  private var pairingExpiryHint: String {
    guard let expires = status?.pairingExpiresAt, let date = MindWords.date(expires) else {
      return "请在 10 分钟内发给你的 Bot"
    }
    let mins = max(1, Int(ceil(date.timeIntervalSinceNow / 60)))
    return "请在约 \(mins) 分钟内发给你的 Bot 完成绑定"
  }

  private func formatRelativeTime(_ iso: String) -> String {
    guard let date = MindWords.date(iso) else { return iso }
    let elapsed = max(0, Date().timeIntervalSince(date))
    if elapsed < 60 { return "刚刚" }
    if elapsed < 3_600 { return "\(Int(elapsed / 60)) 分钟前" }
    return date.formatted(.dateTime.hour().minute())
  }

  // MARK: Core Calls

  private func applyLoadedStatus(_ next: TelegramStatus) {
    let firstLoad = !loaded
    status = next
    if !urlFocused {
      apiBaseUrlInput = next.apiBaseUrl ?? ""
    }
    if firstLoad, let base = next.apiBaseUrl, !base.isEmpty {
      showAdvancedUrl = true
    }
  }

  private func loadStatus() async {
    guard let core = session.core else { return }
    do {
      let next = try await core.call(Modules.Channels.Status.self)
      applyLoadedStatus(next)
      loaded = true
    } catch {
      self.error = "读取通道状态失败：\(error.localizedDescription)"
      loaded = true
    }
  }

  private func listenEvents() async {
    guard let core = session.core else { return }
    for await event in core.events() where !Task.isCancelled {
      if event.module == "channels", event.event == "changed" {
        await loadStatus()
      }
    }
  }

  private func saveTokenAndUrl() async {
    guard let core = session.core else { return }
    saving = true; defer { saving = false }
    error = nil
    let shouldSendUrl = urlChanged
    do {
      let next = try await core.call(
        Modules.Channels.Configure.self,
        .init(
          botToken: trimmedToken.isEmpty ? nil : trimmedToken,
          apiBaseUrl: shouldSendUrl ? trimmedUrl : nil
        )
      )
      applyLoadedStatus(next)
      tokenInput = ""
      notice = shouldSendUrl && trimmedUrl.isEmpty ? "已恢复默认 Bot API 地址。" : "配置已保存。"
    } catch {
      self.error = "保存失败：\(error.localizedDescription)"
    }
  }

  private func clearApiBaseUrl() async {
    guard let core = session.core else { return }
    saving = true; defer { saving = false }
    error = nil
    do {
      let next = try await core.call(Modules.Channels.Configure.self, .init(apiBaseUrl: ""))
      applyLoadedStatus(next)
      notice = "已恢复默认 Bot API 地址。"
    } catch {
      self.error = "清除自定义地址失败：\(error.localizedDescription)"
    }
  }

  private func setEnabled(_ enabled: Bool) async {
    guard let core = session.core else { return }
    saving = true; defer { saving = false }
    error = nil
    do {
      status = try await core.call(
        Modules.Channels.Configure.self,
        .init(enabled: enabled, botToken: trimmedToken.isEmpty ? nil : trimmedToken)
      )
      if !trimmedToken.isEmpty { tokenInput = "" }
    } catch {
      self.error = "切换状态失败：\(error.localizedDescription)"
    }
  }

  private func testConnection() async {
    guard let core = session.core else { return }
    testing = true; defer { testing = false }
    error = nil
    do {
      let res = try await core.call(
        Modules.Channels.TestConnection.self,
        .init(
          botToken: trimmedToken.isEmpty ? nil : trimmedToken,
          apiBaseUrl: urlChanged ? trimmedUrl : nil
        )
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
    pairing = true; defer { pairing = false }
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
    saving = true; defer { saving = false }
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
    sendingTest = true; defer { sendingTest = false }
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
    saving = true; defer { saving = false }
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
    saving = true; defer { saving = false }
    do {
      status = try await core.call(Modules.Channels.Disconnect.self, .init(clearToken: clearToken))
      notice = clearToken ? "已断开并清除本机 Token。" : "已断开 Telegram 长轮询。"
    } catch {
      self.error = "断开失败：\(error.localizedDescription)"
    }
  }
}
