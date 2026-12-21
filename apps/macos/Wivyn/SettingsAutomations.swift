import AppKit
import SwiftUI
import WivynKit

/// Standing orders, scheduled automations, and recent background run history.
struct AutomationsSettings: View {
  @Environment(Session.self) private var session

  @State private var standingOrders: [StandingOrder] = []
  @State private var automations: [Automation] = []
  @State private var runs: [AutomationRun] = []
  @State private var loaded = false
  @State private var loading = false
  @State private var runningIds: Set<AutomationId> = []
  @State private var notice: String?
  @State private var noticeIsError = false
  @State private var editingAutomation: AutomationDraft?
  @State private var editingOrder: StandingOrderDraft?

  private var automationNames: [AutomationId: String] {
    Dictionary(uniqueKeysWithValues: automations.map { ($0.id, $0.name) })
  }

  private var scriptsDirURL: URL {
    session.runtimePaths.homeURL.appending(path: "scripts", directoryHint: .isDirectory)
  }

  var body: some View {
    SettingsPage(
      title: "常驻托付",
      note: "把长期准则和定期巡检交给她在后台安静照看，按需采用零 Token 脚本、后台代理或 LayerFS 预演。"
    ) {
      HStack(spacing: 8) {
        Button { Task { await reloadAll() } } label: {
          ZStack {
            Text("刷新").opacity(loading ? 0 : 1)
            if loading { Spinner(size: 10) }
          }
        }
        .buttonStyle(QuietButton())
        .disabled(loading)

        Button("新建托付") {
          editingAutomation = AutomationDraft(cwd: session.activeProjectCwd ?? "")
        }
        .buttonStyle(PrimaryButton())
        .accessibilityIdentifier("automations.create")
      }
    } content: {
      if let notice {
        Banner(
          symbol: noticeIsError ? "exclamationmark.triangle" : "checkmark.circle",
          text: notice,
          tone: noticeIsError ? Palette.rose : Palette.wisteria
        ) {
          Button("关闭") { self.notice = nil }.buttonStyle(QuietButton())
        }
        .padding(.bottom, 18)
      }
      standingOrdersSection
      automationsSection
      if !automations.isEmpty || !runs.isEmpty {
        recentRunsSection
      }
    }
    .windowSheet(editingOrder != nil, close: { editingOrder = nil }) {
      if let draft = editingOrder {
        StandingOrderSheet(initial: draft, close: { editingOrder = nil }) { await upsertStandingOrder($0) }
      }
    }
    .windowSheet(editingAutomation != nil, close: { editingAutomation = nil }) {
      if let draft = editingAutomation {
        AutomationSheet(initial: draft, scriptsDir: scriptsDirURL, close: { editingAutomation = nil }) {
          await saveAutomation($0)
        }
      }
    }
    .task(id: session.core != nil) {
      await reloadAll()
      await listenEvents()
    }
  }

  // MARK: Standing Orders

  private var standingOrdersSection: some View {
    SettingsGroup(title: "常驻准则") {
      Button("新增准则") { editingOrder = StandingOrderDraft() }
        .buttonStyle(QuietButton())
        .accessibilityIdentifier("automations.standingOrder.add")
    } content: {
      if standingOrders.isEmpty {
        HStack(spacing: 10) {
          Text(loaded ? "还没有常驻准则。可以把偏好、汇报节奏或不可越过的边界记在这里。" : "正在读取常驻准则…")
            .font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
          Spacer(minLength: 8)
          if !loaded { Spinner(size: 10) }
        }
        .padding(.horizontal, 14).padding(.vertical, 14)
      } else {
        ForEach(standingOrders, id: \.id) { standingOrderRow($0) }
      }
    }
  }

  private func standingOrderRow(_ order: StandingOrder) -> some View {
    HStack(alignment: .top, spacing: 12) {
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Text(order.title).font(.system(size: Metrics.ui, weight: .medium))
            .foregroundStyle(order.enabled ? Palette.ink : Palette.ink3)
          if !order.scope.isEmpty {
            Text(order.scope).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
          }
        }
        Text(order.instructions).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
          .lineLimit(2).fixedSize(horizontal: false, vertical: true)
        if !order.boundaries.isEmpty {
          Text("边界：\(order.boundaries)").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).lineLimit(1)
        }
      }
      Spacer(minLength: 8)
      HStack(spacing: 6) {
        Button("编辑") { editingOrder = StandingOrderDraft(order: order) }.buttonStyle(QuietButton())
        Switch(isOn: Binding(get: { order.enabled }, set: { next in Task { await toggleStandingOrder(order, enabled: next) } }))
        trashButton("删除这条准则", label: "删除准则") { await deleteStandingOrder(order.id) }
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 11)
  }

  // MARK: Automations

  private var automationsSection: some View {
    Group {
      if automations.isEmpty, loaded {
        VStack(alignment: .leading, spacing: 8) {
          Text("定时托付")
            .font(.system(size: Metrics.label, weight: .medium))
            .foregroundStyle(Palette.ink3)
          EmptyNote(
            title: "还没有定时托付",
            note: "可以安排零 Token 本地脚本检查、后台代理巡检，或在独立 LayerFS 沙盒中自动预演改动。"
          ) {
            Button("新建托付") {
              editingAutomation = AutomationDraft(cwd: session.activeProjectCwd ?? "")
            }
            .buttonStyle(PrimaryButton())
          }
        }
        .padding(.bottom, 22)
      } else {
        SettingsGroup(title: "定时托付") {
          if !automations.isEmpty { Tag(text: "\(automations.count) 项", tone: Palette.ink2) }
        } content: {
          if automations.isEmpty {
            HStack(spacing: 8) {
              Spinner(size: 10)
              Text("正在读取定时托付…").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
            }
            .padding(.horizontal, 14).padding(.vertical, 14)
          } else {
            ForEach(automations, id: \.id) { automationRow($0) }
          }
        }
      }
    }
  }

  private func automationRow(_ item: Automation) -> some View {
    let badge = modeBadge(item.mode)
    let isRunning = runningIds.contains(item.id)
    let detail = !item.description.isEmpty ? item.description : (item.mode == .scriptOnly ? (item.scriptPath ?? "") : (item.prompt ?? ""))
    let metaParts: [String] = {
      var parts = [scheduleLabel(item)]
      if let next = item.nextRunAt, !next.isEmpty, item.enabled { parts.append("下次 \(formatShortTime(next))") }
      if item.respectQuietHours { parts.append("避开免打扰") }
      if item.idleOnly { parts.append("仅空闲") }
      return parts
    }()

    return HStack(alignment: .top, spacing: 12) {
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Text(item.name).font(.system(size: Metrics.ui, weight: .medium))
            .foregroundStyle(item.enabled ? Palette.ink : Palette.ink3).lineLimit(1)
          Tag(text: badge.label, tone: badge.tone, ground: badge.ground)
        }
        if !detail.isEmpty {
          Text(detail).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).lineLimit(1)
        }
        Text(metaParts.joined(separator: " · "))
          .font(.system(size: Metrics.meta).monospacedDigit())
          .foregroundStyle(Palette.ink4)
          .lineLimit(1)
      }
      Spacer(minLength: 8)
      HStack(spacing: 6) {
        Button { Task { await runNow(item.id) } } label: {
          ZStack {
            Text("立即运行").opacity(isRunning ? 0 : 1)
            if isRunning { Spinner(size: 10) }
          }
        }
        .buttonStyle(QuietButton())
        .disabled(isRunning)

        Button("编辑") { editingAutomation = AutomationDraft(item: item) }.buttonStyle(QuietButton())
        Switch(isOn: Binding(get: { item.enabled }, set: { next in Task { await toggleAutomation(item.id, enabled: next) } }))
        trashButton("删除这条托付", label: "删除托付") { await deleteAutomation(item.id) }
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 11)
  }

  // MARK: Recent Runs

  private var recentRunsSection: some View {
    SettingsGroup(title: "最近运行记录") {
      if !runs.isEmpty { Tag(text: "最近 \(runs.count) 次", tone: Palette.ink3) }
    } content: {
      if runs.isEmpty {
        Text(loaded ? "还没有运行记录。托付到点或点击「立即运行」后会记录在这里。" : "正在读取运行记录…")
          .font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
          .padding(.horizontal, 14).padding(.vertical, 14)
      } else {
        ForEach(runs, id: \.id) { runRow($0) }
      }
    }
  }

  private func runRow(_ run: AutomationRun) -> some View {
    let pill = runStatusBadge(run.status)
    let name = automationNames[run.automationId] ?? run.automationId
    let detailText = run.error ?? run.summary ?? localizedTriggerReason(run.reason)

    return VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 6) {
        Tag(text: pill.label, tone: pill.tone, ground: pill.ground)
        Text(name).font(.system(size: Metrics.ui, weight: .medium)).foregroundStyle(Palette.ink).lineLimit(1)
        if let branch = run.stagedBranch, !branch.isEmpty {
          Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(branch, forType: .string)
            noticeIsError = false
            notice = "已复制预演分支名：\(branch)"
          } label: {
            HStack(spacing: 3) {
              WivynIcon(.gitBranch, size: 12, color: Palette.wisteriaInk, background: Palette.wisteriaSoft)
              Text(branch).font(Typeface.mono(Metrics.meta)).lineLimit(1)
            }
            .foregroundStyle(Palette.wisteriaInk)
            .padding(.horizontal, 6).frame(height: 17)
            .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 5))
          }
          .buttonStyle(Squish(small: true))
          .help("点击复制分支名")

          Button("审阅") {
            session.draft = "请帮我审阅常驻托付预演分支 `\(branch)` 的改动，告诉我改了什么以及是否建议合并。"
            session.place = .conversation
            session.composerFocusNonce += 1
          }
          .buttonStyle(QuietButton())
        }
        Spacer(minLength: 6)
        Text("\(formatDuration(startedAt: run.startedAt, finishedAt: run.finishedAt)) · \(formatShortTime(run.startedAt))")
          .font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(Palette.ink4)
      }
      if let detailText, !detailText.isEmpty {
        Text(detailText).font(.system(size: Metrics.label))
          .foregroundStyle(run.error != nil ? Palette.roseInk : Palette.ink3)
          .lineLimit(2).fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 10)
  }

  private func trashButton(_ help: String, label: String, action: @escaping () async -> Void) -> some View {
    ConfirmDestructiveButton(
      confirmTitle: "确认删除",
      helpText: help,
      accessibilityLabelText: label
    ) {
      Task { await action() }
    } label: {
      WivynIcon(.trash, size: 13.5, background: Palette.surface)
    }
  }

  // MARK: Core Calls

  private func reloadAll() async {
    guard !session.design, let core = session.core else { loaded = true; return }
    loading = true; defer { loading = false; loaded = true }
    do {
      async let ordersCall = core.call(Modules.Automations.StandingOrders.self, .init(includeDisabled: true))
      async let listCall = core.call(Modules.Automations.List.self, .init(includeDisabled: true))
      async let runsCall = core.call(Modules.Automations.Runs.self, .init(automationId: nil, limit: 20))
      let (ordersOut, listOut, runsOut) = try await (ordersCall, listCall, runsCall)
      guard !Task.isCancelled else { return }
      standingOrders = ordersOut.orders; automations = listOut.automations; runs = runsOut.runs
      if noticeIsError { notice = nil }
    } catch {
      if !Task.isCancelled { noticeIsError = true; notice = "读取常驻托付失败：\(describeError(error))" }
    }
  }

  private func listenEvents() async {
    guard !session.design, let core = session.core else { return }
    for await event in core.events() where !Task.isCancelled {
      if event.module == "automations", event.event == "changed" || event.event == "runCompleted" { await reloadAll() }
    }
  }

  private func upsertStandingOrder(_ draft: StandingOrderDraft) async -> String? {
    guard let core = session.core else { return "核心尚未连接" }
    do {
      _ = try await core.call(
        Modules.Automations.UpsertStandingOrder.self,
        .init(
          id: draft.id, title: draft.title.trimmingCharacters(in: .whitespacesAndNewlines),
          scope: automationTrimmedOrNil(draft.scope), instructions: draft.instructions.trimmingCharacters(in: .whitespacesAndNewlines),
          boundaries: automationTrimmedOrNil(draft.boundaries), enabled: draft.enabled
        )
      )
      await reloadAll(); return nil
    } catch { return describeError(error) }
  }

  private func toggleStandingOrder(_ order: StandingOrder, enabled: Bool) async {
    guard let core = session.core else { return }
    do {
      let updated = try await core.call(
        Modules.Automations.UpsertStandingOrder.self,
        .init(id: order.id, title: order.title, scope: automationTrimmedOrNil(order.scope), instructions: order.instructions, boundaries: automationTrimmedOrNil(order.boundaries), enabled: enabled)
      )
      if let idx = standingOrders.firstIndex(where: { $0.id == updated.id }) { standingOrders[idx] = updated }
    } catch { noticeIsError = true; notice = "切换准则状态失败：\(describeError(error))" }
  }

  private func deleteStandingOrder(_ id: AutomationId) async {
    guard let core = session.core else { return }
    do { _ = try await core.call(Modules.Automations.DeleteStandingOrder.self, .init(id: id)); standingOrders.removeAll { $0.id == id } }
    catch { noticeIsError = true; notice = "删除准则失败：\(describeError(error))" }
  }

  private func saveAutomation(_ draft: AutomationDraft) async -> String? {
    guard let core = session.core else { return "核心尚未连接" }
    let isoRunAt = ScheduleDateCodec.formatISO(draft.runAtDate)
    do {
      if let id = draft.id {
        _ = try await core.call(
          Modules.Automations.Update.self,
          .init(
            id: id, name: draft.name.trimmingCharacters(in: .whitespacesAndNewlines),
            description: automationTrimmedOrNil(draft.descriptionText), mode: draft.mode, scheduleKind: draft.scheduleKind,
            cronExpr: draft.scheduleKind == .cron ? automationTrimmedOrNil(draft.cronExpr) : nil,
            intervalMinutes: draft.scheduleKind == .interval ? max(1, Int(draft.intervalMinutes) ?? 60) : nil,
            runAt: draft.scheduleKind == .once ? isoRunAt : nil,
            scriptPath: draft.mode == .scriptOnly ? automationTrimmedOrNil(draft.scriptPath) : nil,
            prompt: draft.mode == .scriptOnly ? nil : automationTrimmedOrNil(draft.prompt),
            cwd: automationTrimmedOrNil(draft.cwd), respectQuietHours: draft.respectQuietHours, idleOnly: draft.idleOnly
          )
        )
      } else {
        _ = try await core.call(
          Modules.Automations.Create.self,
          .init(
            name: draft.name.trimmingCharacters(in: .whitespacesAndNewlines),
            description: automationTrimmedOrNil(draft.descriptionText), mode: draft.mode, scheduleKind: draft.scheduleKind,
            cronExpr: draft.scheduleKind == .cron ? automationTrimmedOrNil(draft.cronExpr) : nil,
            intervalMinutes: draft.scheduleKind == .interval ? max(1, Int(draft.intervalMinutes) ?? 60) : nil,
            runAt: draft.scheduleKind == .once ? isoRunAt : nil,
            scriptPath: draft.mode == .scriptOnly ? automationTrimmedOrNil(draft.scriptPath) : nil,
            prompt: draft.mode == .scriptOnly ? nil : automationTrimmedOrNil(draft.prompt),
            cwd: automationTrimmedOrNil(draft.cwd), enabled: true, respectQuietHours: draft.respectQuietHours, idleOnly: draft.idleOnly
          )
        )
      }
      await reloadAll(); return nil
    } catch { return describeError(error) }
  }

  private func toggleAutomation(_ id: AutomationId, enabled: Bool) async {
    guard let core = session.core else { return }
    do {
      let updated = try await core.call(Modules.Automations.Update.self, .init(id: id, enabled: enabled))
      if let idx = automations.firstIndex(where: { $0.id == updated.id }) { automations[idx] = updated }
    } catch { noticeIsError = true; notice = "更新托付开关失败：\(describeError(error))" }
  }

  private func runNow(_ id: AutomationId) async {
    guard let core = session.core else { return }
    runningIds.insert(id); defer { runningIds.remove(id) }
    do {
      let run = try await core.call(Modules.Automations.RunNow.self, .init(id: id))
      runs.removeAll { $0.id == run.id }; runs.insert(run, at: 0)
      if runs.count > 20 { runs = Array(runs.prefix(20)) }
      await reloadAll()
    } catch { noticeIsError = true; notice = "触发运行失败：\(describeError(error))" }
  }

  private func deleteAutomation(_ id: AutomationId) async {
    guard let core = session.core else { return }
    do { _ = try await core.call(Modules.Automations.Delete.self, .init(id: id)); automations.removeAll { $0.id == id } }
    catch { noticeIsError = true; notice = "删除托付失败：\(describeError(error))" }
  }

  // MARK: Formatters

  private func modeBadge(_ mode: AutomationMode) -> (label: String, tone: Color, ground: Color) {
    switch mode {
    case .scriptOnly: ("零Token脚本", Palette.moss, Palette.well)
    case .agent: ("后台代理", Palette.wisteriaInk, Palette.wisteriaSoft)
    case .codeDryRun: ("LayerFS预演", Palette.fog, Palette.well)
    }
  }

  private func runStatusBadge(_ status: AutomationRunStatus) -> (label: String, tone: Color, ground: Color) {
    switch status {
    case .succeeded: ("成功", Palette.moss, Palette.well)
    case .silent: ("静默", Palette.ink3, Palette.well)
    case .failed: ("失败", Palette.roseInk, Palette.roseSoft)
    case .skipped: ("跳过", Palette.ink3, Palette.well)
    case .running: ("运行中", Palette.wisteriaInk, Palette.wisteriaSoft)
    }
  }

  private func scheduleLabel(_ item: Automation) -> String {
    switch item.scheduleKind {
    case .cron: item.cronExpr ?? "Cron"
    case .interval: "每 \(item.intervalMinutes ?? 0) 分钟"
    case .once: item.runAt.map { "单次 · \(formatShortTime($0))" } ?? "单次"
    }
  }

  private func formatShortTime(_ iso: String) -> String {
    guard let date = MindWords.date(iso) else { return iso }
    return date.formatted(.dateTime.month(.twoDigits).day(.twoDigits).hour().minute())
  }

  private func formatDuration(startedAt: String, finishedAt: String?) -> String {
    guard let start = MindWords.date(startedAt), let endIso = finishedAt, let end = MindWords.date(endIso) else { return "进行中" }
    let s = max(0, end.timeIntervalSince(start))
    if s < 1 { return "\(Int((s * 1000).rounded()))ms" }
    if s < 60 { return String(format: "%.1fs", s) }
    return "\(Int(s / 60))m\(Int(s.truncatingRemainder(dividingBy: 60)))s"
  }

  private func localizedTriggerReason(_ raw: String?) -> String? {
    guard let raw, !raw.isEmpty else { return nil }
    return switch raw.lowercased() {
    case "manual": "手动触发"
    case "scheduled", "schedule", "cron", "interval", "once": "定时触发"
    case "quiet_hours": "免打扰时段已跳过"
    case "not_idle", "busy": "等待设备空闲"
    case "disabled": "已停用"
    default: raw
    }
  }

  private func describeError(_ error: Error) -> String {
    error.localizedDescription
  }
}
