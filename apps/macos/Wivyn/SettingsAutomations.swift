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
  @State private var creatingAutomation = false
  @State private var editingOrder: StandingOrderDraft?

  private var automationNames: [AutomationId: String] {
    Dictionary(uniqueKeysWithValues: automations.map { ($0.id, $0.name) })
  }

  var body: some View {
    SettingsPage(
      title: "常驻托付",
      note: "把长期准则和定期巡检交给她在后台安静照看，按需采用零 Token 脚本、后台代理或 LayerFS 预演。"
    ) {
      HStack(spacing: 8) {
        Button { Task { await reloadAll() } } label: {
          if loading { Spinner(size: 10) } else { Text("刷新") }
        }
        .buttonStyle(QuietButton())
        .disabled(loading)

        Button("新建托付") { creatingAutomation = true }
          .buttonStyle(PrimaryButton())
          .accessibilityIdentifier("automations.create")
      }
    } content: {
      if let notice {
        Banner(symbol: "exclamationmark.triangle", text: notice, tone: Palette.rose).padding(.bottom, 18)
      }
      standingOrdersSection
      automationsSection
      recentRunsSection
    }
    .sheet(editingOrder != nil, close: { editingOrder = nil }) {
      if let draft = editingOrder {
        StandingOrderSheet(initial: draft, close: { editingOrder = nil }) { await upsertStandingOrder($0) }
      }
    }
    .sheet(creatingAutomation, close: { creatingAutomation = false }) {
      CreateAutomationSheet(defaultCwd: session.activeProjectCwd ?? "", close: { creatingAutomation = false }) {
        await createAutomation($0)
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
          if !order.scope.isEmpty { Tag(text: order.scope, tone: Palette.ink2) }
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
    SettingsGroup(title: "定时托付") {
      if !automations.isEmpty { Tag(text: "\(automations.count) 项", tone: Palette.ink2) }
    } content: {
      if automations.isEmpty, loaded {
        EmptyNote(
          title: "还没有定时托付",
          note: "可以安排零 Token 本地脚本检查、后台代理巡检，或在独立 LayerFS 沙盒中自动预演改动。"
        ) {
          Button("新建托付") { creatingAutomation = true }.buttonStyle(PrimaryButton())
        }
        .padding(14)
      } else if automations.isEmpty {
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

  private func automationRow(_ item: Automation) -> some View {
    let badge = modeBadge(item.mode)
    let isRunning = runningIds.contains(item.id)
    let detail = !item.description.isEmpty ? item.description : (item.mode == .scriptOnly ? (item.scriptPath ?? "") : (item.prompt ?? ""))

    return HStack(alignment: .top, spacing: 12) {
      VStack(alignment: .leading, spacing: 5) {
        HStack(spacing: 6) {
          Text(item.name).font(.system(size: Metrics.ui, weight: .medium))
            .foregroundStyle(item.enabled ? Palette.ink : Palette.ink3).lineLimit(1)
          Tag(text: badge.label, tone: badge.tone, ground: badge.ground)
          Tag(text: scheduleLabel(item), tone: Palette.ink2)
        }
        if !detail.isEmpty {
          Text(detail).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).lineLimit(1)
        }
        HStack(spacing: 5) {
          if item.respectQuietHours { Tag(text: "避开免打扰", tone: Palette.ink3) }
          if item.idleOnly { Tag(text: "仅空闲运行", tone: Palette.ink3) }
          if let next = item.nextRunAt, !next.isEmpty, item.enabled {
            Text("下次 \(formatShortTime(next))").font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(Palette.ink4)
          }
        }
      }
      Spacer(minLength: 8)
      HStack(spacing: 6) {
        Button { Task { await runNow(item.id) } } label: {
          if isRunning { Spinner(size: 10) } else { Text("立即运行") }
        }
        .buttonStyle(QuietButton())
        .disabled(isRunning)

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
    let detailText = run.error ?? run.summary ?? run.reason

    return VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 6) {
        Tag(text: pill.label, tone: pill.tone, ground: pill.ground)
        Text(name).font(.system(size: Metrics.ui, weight: .medium)).foregroundStyle(Palette.ink).lineLimit(1)
        if let branch = run.stagedBranch, !branch.isEmpty {
          HStack(spacing: 3) {
            Image(systemName: "arrow.triangle.branch").font(Typeface.ui(Metrics.meta))
            Text(branch).font(Typeface.mono(Metrics.meta)).lineLimit(1)
          }
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.horizontal, 6).frame(height: 17)
          .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 5))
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
    Button { Task { await action() } } label: { Image(systemName: "trash").font(Typeface.ui(Metrics.label)) }
      .buttonStyle(QuietButton()).help(help).accessibilityLabel(label)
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
      standingOrders = ordersOut.orders; automations = listOut.automations; runs = runsOut.runs; notice = nil
    } catch { if !Task.isCancelled { notice = "读取常驻托付失败：\(describeError(error))" } }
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
          scope: trimmedOrNil(draft.scope), instructions: draft.instructions.trimmingCharacters(in: .whitespacesAndNewlines),
          boundaries: trimmedOrNil(draft.boundaries), enabled: draft.enabled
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
        .init(id: order.id, title: order.title, scope: trimmedOrNil(order.scope), instructions: order.instructions, boundaries: trimmedOrNil(order.boundaries), enabled: enabled)
      )
      if let idx = standingOrders.firstIndex(where: { $0.id == updated.id }) { standingOrders[idx] = updated }
    } catch { notice = "切换准则状态失败：\(describeError(error))" }
  }

  private func deleteStandingOrder(_ id: AutomationId) async {
    guard let core = session.core else { return }
    do { _ = try await core.call(Modules.Automations.DeleteStandingOrder.self, .init(id: id)); standingOrders.removeAll { $0.id == id } }
    catch { notice = "删除准则失败：\(describeError(error))" }
  }

  private func createAutomation(_ input: Modules.Automations.Create.Input) async -> String? {
    guard let core = session.core else { return "核心尚未连接" }
    do { _ = try await core.call(Modules.Automations.Create.self, input); await reloadAll(); return nil }
    catch { return describeError(error) }
  }

  private func toggleAutomation(_ id: AutomationId, enabled: Bool) async {
    guard let core = session.core else { return }
    do {
      let updated = try await core.call(Modules.Automations.Update.self, .init(id: id, enabled: enabled))
      if let idx = automations.firstIndex(where: { $0.id == updated.id }) { automations[idx] = updated }
    } catch { notice = "更新托付状态失败：\(describeError(error))" }
  }

  private func runNow(_ id: AutomationId) async {
    guard let core = session.core else { return }
    runningIds.insert(id); defer { runningIds.remove(id) }
    do {
      let run = try await core.call(Modules.Automations.RunNow.self, .init(id: id))
      runs.removeAll { $0.id == run.id }; runs.insert(run, at: 0)
      if runs.count > 20 { runs = Array(runs.prefix(20)) }
      notice = nil
    } catch { notice = "手动运行失败：\(describeError(error))" }
  }

  private func deleteAutomation(_ id: AutomationId) async {
    guard let core = session.core else { return }
    do { _ = try await core.call(Modules.Automations.Delete.self, .init(id: id)); automations.removeAll { $0.id == id } }
    catch { notice = "删除托付失败：\(describeError(error))" }
  }

  // MARK: Formatting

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
    case .skipped: ("跳过", Palette.fog, Palette.well)
    case .running: ("运行中", Palette.wisteriaInk, Palette.wisteriaSoft)
    }
  }

  private func scheduleLabel(_ item: Automation) -> String {
    switch item.scheduleKind {
    case .cron: item.cronExpr ?? "Cron"
    case .interval: "每 \(item.intervalMinutes ?? 60) 分钟"
    case .once: item.runAt.map { "单次 · \(formatShortTime($0))" } ?? "单次"
    }
  }

  private func formatShortTime(_ iso: String) -> String {
    guard let date = MindWords.date(iso) else { return iso }
    return date.formatted(.dateTime.month(.twoDigits).day(.twoDigits).hour().minute())
  }

  private func formatDuration(startedAt: String, finishedAt: String?) -> String {
    guard let start = MindWords.date(startedAt) else { return "—" }
    guard let finishedAt, let end = MindWords.date(finishedAt) else { return "进行中" }
    let seconds = max(0, end.timeIntervalSince(start))
    if seconds < 1 { return "\(Int((seconds * 1000).rounded()))ms" }
    if seconds < 60 { return "\(seconds.formatted(.number.precision(.fractionLength(0...1))))s" }
    return "\(Int(seconds / 60))m\(Int(seconds.truncatingRemainder(dividingBy: 60)))s"
  }

  private func describeError(_ error: Error) -> String {
    (error as? CoreError)?.code ?? error.localizedDescription
  }
}

private func trimmedOrNil(_ text: String) -> String? {
  let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.isEmpty ? nil : trimmed
}

private func multilineEditor(_ text: Binding<String>, height: CGFloat) -> some View {
  TextEditor(text: text)
    .font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
    .scrollContentBackground(.hidden).padding(7).frame(height: height)
    .background(Palette.paper, in: .rect(cornerRadius: 7))
    .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.line2, lineWidth: 0.5))
}

// MARK: Standing Order Sheet

private struct StandingOrderDraft {
  var id: AutomationId?
  var title = "", scope = "", instructions = "", boundaries = ""
  var enabled = true

  init() {}
  init(order: StandingOrder) {
    id = order.id; title = order.title; scope = order.scope
    instructions = order.instructions; boundaries = order.boundaries; enabled = order.enabled
  }
}

private struct StandingOrderSheet: View {
  let close: () -> Void
  let save: (StandingOrderDraft) async -> String?
  @State private var draft: StandingOrderDraft
  @State private var saving = false
  @State private var errorText: String?

  init(initial: StandingOrderDraft, close: @escaping () -> Void, save: @escaping (StandingOrderDraft) async -> String?) {
    self.close = close; self.save = save; self._draft = State(initialValue: initial)
  }

  private var canSave: Bool { trimmedOrNil(draft.title) != nil && trimmedOrNil(draft.instructions) != nil }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(draft.id == nil ? "新增常驻准则" : "编辑常驻准则").font(Typeface.display(17)).foregroundStyle(Palette.ink)
      Labeled(label: "标题") { Field(prompt: "例如：夜间巡检只记录不自动推送", text: $draft.title) }
      Labeled(label: "适用范围", note: "可选，留空表示全局") { Field(prompt: "global 或项目名", text: $draft.scope) }
      Labeled(label: "准则内容") { multilineEditor($draft.instructions, height: 92) }
      Labeled(label: "边界限制", note: "可选") { Field(prompt: "例如：绝不自动执行 git push 或删除文件", text: $draft.boundaries) }
      HStack {
        Text("启用这条准则").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink2)
        Spacer()
        Switch(isOn: $draft.enabled)
      }
      HStack(spacing: 8) {
        if let errorText { Text(errorText).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk).lineLimit(1) }
        Spacer(minLength: 8)
        Button("取消", action: close).buttonStyle(QuietButton())
        Button(saving ? "保存中…" : "保存") {
          Task {
            saving = true
            let err = await save(draft)
            saving = false
            if let err { errorText = err } else { close() }
          }
        }
        .buttonStyle(PrimaryButton()).disabled(!canSave || saving)
      }
      .padding(.top, 4)
    }
    .padding(.horizontal, 22).padding(.vertical, 18).frame(width: 480)
  }
}

// MARK: Create Automation Sheet

private struct AutomationDraft {
  var name = "", descriptionText = "", scriptPath = "", prompt = ""
  var mode: AutomationMode = .agent
  var scheduleKind: AutomationScheduleKind = .interval
  var intervalMinutes = "60", cronExpr = "0 9 * * 1-5"
  var runAt = ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600))
  var cwd: String
  var respectQuietHours = true, idleOnly = false
}

private struct CreateAutomationSheet: View {
  let close: () -> Void
  let create: (Modules.Automations.Create.Input) async -> String?

  @State private var draft: AutomationDraft
  @State private var saving = false
  @State private var errorText: String?

  init(defaultCwd: String, close: @escaping () -> Void, create: @escaping (Modules.Automations.Create.Input) async -> String?) {
    self.close = close; self.create = create; self._draft = State(initialValue: AutomationDraft(cwd: defaultCwd))
  }

  private var canCreate: Bool {
    guard trimmedOrNil(draft.name) != nil else { return false }
    return draft.mode == .scriptOnly ? trimmedOrNil(draft.scriptPath) != nil : trimmedOrNil(draft.prompt) != nil
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("新建定时托付").font(Typeface.display(17)).foregroundStyle(Palette.ink)
      Labeled(label: "名称") { Field(prompt: "例如：每日构建与依赖体检", text: $draft.name) }
      Labeled(label: "说明", note: "可选") { Field(prompt: "一句话说明这项托付的目的", text: $draft.descriptionText) }
      Labeled(label: "执行模式") {
        Choice(options: AutomationMode.allCases, selection: $draft.mode) { item in
          Text(item == .scriptOnly ? "零Token脚本" : item == .agent ? "后台代理" : "LayerFS预演")
        }
      }
      HStack(alignment: .bottom, spacing: 10) {
        Labeled(label: "调度方式") {
          Choice(options: [AutomationScheduleKind.interval, .cron, .once], selection: $draft.scheduleKind) { kind in
            Text(kind == .interval ? "按间隔" : kind == .cron ? "Cron" : "单次")
          }
        }
        if draft.scheduleKind == .interval {
          Labeled(label: "间隔（分钟）") { Field(prompt: "60", text: $draft.intervalMinutes, mono: true).frame(width: 96) }
        } else if draft.scheduleKind == .cron {
          Labeled(label: "Cron 表达式") { Field(prompt: "0 9 * * *", text: $draft.cronExpr, mono: true) }
        } else {
          Labeled(label: "执行时间（ISO 8601）") { Field(prompt: "2026-11-25T09:00:00Z", text: $draft.runAt, mono: true) }
        }
      }
      if draft.mode == .scriptOnly {
        Labeled(label: "脚本路径") {
          HStack(spacing: 8) {
            Field(prompt: "/path/to/check.sh", text: $draft.scriptPath, mono: true)
            Button("选择…") { pickPath(directories: false) { draft.scriptPath = $0 } }.buttonStyle(QuietButton())
          }
        }
      } else {
        Labeled(label: "托付指令") { multilineEditor($draft.prompt, height: 82) }
      }
      Labeled(label: "工作目录", note: "可选") {
        HStack(spacing: 8) {
          Field(prompt: "留空则不绑定项目目录", text: $draft.cwd, mono: true)
          Button("选目录…") { pickPath(directories: true) { draft.cwd = $0 } }.buttonStyle(QuietButton())
        }
      }
      HStack(spacing: 20) {
        HStack(spacing: 8) { Switch(isOn: $draft.respectQuietHours); Text("避开免打扰时段").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2) }
        HStack(spacing: 8) { Switch(isOn: $draft.idleOnly); Text("仅空闲时运行").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2) }
        Spacer(minLength: 0)
      }
      HStack(spacing: 8) {
        if let errorText { Text(errorText).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk).lineLimit(1) }
        Spacer(minLength: 8)
        Button("取消", action: close).buttonStyle(QuietButton())
        Button(saving ? "创建中…" : "创建") { Task { await submit() } }
          .buttonStyle(PrimaryButton()).disabled(!canCreate || saving)
      }
      .padding(.top, 4)
    }
    .padding(.horizontal, 22).padding(.vertical, 18).frame(width: 520)
  }

  private func submit() async {
    saving = true; defer { saving = false }
    let input = Modules.Automations.Create.Input(
      name: draft.name.trimmingCharacters(in: .whitespacesAndNewlines),
      description: trimmedOrNil(draft.descriptionText), mode: draft.mode, scheduleKind: draft.scheduleKind,
      cronExpr: draft.scheduleKind == .cron ? trimmedOrNil(draft.cronExpr) : nil,
      intervalMinutes: draft.scheduleKind == .interval ? max(1, Int(draft.intervalMinutes) ?? 60) : nil,
      runAt: draft.scheduleKind == .once ? trimmedOrNil(draft.runAt) : nil,
      scriptPath: draft.mode == .scriptOnly ? trimmedOrNil(draft.scriptPath) : nil,
      prompt: draft.mode == .scriptOnly ? nil : trimmedOrNil(draft.prompt),
      cwd: trimmedOrNil(draft.cwd), enabled: true, respectQuietHours: draft.respectQuietHours, idleOnly: draft.idleOnly
    )
    if let err = await create(input) { errorText = err } else { close() }
  }

  private func pickPath(directories: Bool, apply: (String) -> Void) {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = directories; panel.canChooseFiles = !directories; panel.allowsMultipleSelection = false
    if panel.runModal() == .OK, let url = panel.url { apply(url.path) }
  }
}
