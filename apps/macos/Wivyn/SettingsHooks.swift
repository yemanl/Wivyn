import AppKit
import SwiftUI
import WivynKit

/// Declarative lifecycle hooks (`PreToolUse`, `PostToolUse`, `TurnEnd`, `PreCompact`) and recent run log.
struct HooksSettings: View {
  @Environment(Session.self) private var session

  @State private var rules: [HookRule] = []
  @State private var recentRuns: [HookRunRecord] = []
  @State private var loaded = false
  @State private var reloading = false
  @State private var testingIds: Set<String> = []
  @State private var testOutcomes: [String: HookRunRecord] = [:]
  @State private var notice: String?

  private var cwd: String? { session.activeProjectCwd }

  private var groupedRules: [(event: HookEvent, rules: [HookRule])] {
    HookEvent.allCases.compactMap { event in
      let matched = rules.filter { $0.event == event }
      return matched.isEmpty ? nil : (event, matched)
    }
  }

  var body: some View {
    SettingsPage(
      title: "生命周期钩子",
      note: "在工具调用前后、回合结束或压缩上下文前触发本地命令或 HTTP 回调，用于校验、审计或联动外部工作流。"
    ) {
      HStack(spacing: 8) {
        Button("打开全局 hooks.json") { openGlobalHooksConfig() }
          .buttonStyle(QuietButton())
          .accessibilityIdentifier("hooks.openGlobalConfig")
        Button {
          Task { await reloadHooks() }
        } label: {
          ZStack {
            Text("重新加载").opacity(reloading ? 0 : 1)
            if reloading { Spinner(size: 10) }
          }
        }
        .buttonStyle(QuietButton())
        .disabled(reloading)
        .accessibilityIdentifier("hooks.reload")
      }
    } content: {
      if let notice {
        Banner(symbol: "exclamationmark.triangle", text: notice, tone: Palette.rose)
          .padding(.bottom, 18)
      }

      if rules.isEmpty, loaded {
        emptyHooksView
          .padding(.bottom, 24)
      } else if rules.isEmpty {
        HStack(spacing: 8) {
          Spinner(size: 10)
          Text("正在加载生命周期钩子…")
            .font(.system(size: Metrics.label))
            .foregroundStyle(Palette.ink3)
        }
        .padding(.vertical, 12)
      } else {
        ForEach(groupedRules, id: \.event) { group in
          SettingsGroup(title: eventTitle(group.event)) {
            Tag(text: "\(group.rules.count) 条", tone: Palette.ink2)
          } content: {
            ForEach(group.rules, id: \.id) { rule in
              hookRuleRow(rule)
            }
          }
        }
      }

      if !rules.isEmpty || !recentRuns.isEmpty {
        recentRunsSection
      }
    }
    .task(id: "\(session.core != nil)::\(cwd ?? "")") {
      await loadAll()
      await listenEvents()
    }
  }

  // MARK: Empty State

  private var emptyHooksView: some View {
    EmptyNote(
      title: "还没有配置生命周期钩子",
      note: "Wivyn 会自动合并以下两处声明式配置，编辑后点击右上角「重新加载」即可生效：\n• 全局配置：当前渠道的 hooks.json\n• 项目配置：<project>/.wivyn/hooks.json"
    ) {
      HStack(spacing: 8) {
        Button("打开全局 hooks.json") { openGlobalHooksConfig() }
          .buttonStyle(QuietButton())
        Button("重新加载") { Task { await reloadHooks() } }
          .buttonStyle(PrimaryButton())
      }
    }
  }

  // MARK: Rule Rows

  private func hookRuleRow(_ rule: HookRule) -> some View {
    let source = sourceLabelText(rule)
    let target = rule.type == .http ? (rule.url ?? "") : (rule.command ?? "")
    let isTesting = testingIds.contains(rule.id)
    let outcome = testOutcomes[rule.id]

    return VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .top, spacing: 12) {
        VStack(alignment: .leading, spacing: 5) {
          HStack(spacing: 6) {
            Text(rule.matcher?.isEmpty == false ? (rule.matcher ?? "*") : "*")
              .font(Typeface.mono(Metrics.meta, weight: .medium))
              .foregroundStyle(Palette.codeInk)
              .padding(.horizontal, 6)
              .frame(height: 17)
              .background(Palette.codeFill, in: .rect(cornerRadius: 5))
              .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Palette.codeBorder, lineWidth: 0.5))
            if rule.type == .http {
              Tag(text: "HTTP", tone: Palette.wisteriaInk, ground: Palette.wisteriaSoft)
            }
            Text(source)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink4)
              .lineLimit(1)
          }

          if !target.isEmpty {
            Text(target)
              .font(Typeface.mono(Metrics.label))
              .foregroundStyle(rule.enabled ? Palette.ink2 : Palette.ink4)
              .lineLimit(2)
              .textSelection(.enabled)
          }
        }

        Spacer(minLength: 8)

        HStack(spacing: 8) {
          Button {
            Task { await testHook(rule) }
          } label: {
            ZStack {
              Text("试跑").opacity(isTesting ? 0 : 1)
              if isTesting { Spinner(size: 10) }
            }
          }
          .buttonStyle(QuietButton())
          .disabled(isTesting)
          .accessibilityIdentifier("hooks.test.\(rule.id)")

          Switch(
            isOn: Binding(
              get: { rule.enabled },
              set: { next in Task { await setEnabled(rule, enabled: next) } }
            )
          )
          .accessibilityIdentifier("hooks.toggle.\(rule.id)")
        }
      }

      if let outcome {
        inlineOutcomeView(outcome, dismiss: { testOutcomes.removeValue(forKey: rule.id) })
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 11)
  }

  private func inlineOutcomeView(_ record: HookRunRecord, dismiss: @escaping () -> Void) -> some View {
    let badge = statusBadge(record.status)
    let preview = cleanPreview(record.output)

    return VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 6) {
        Text("试跑结果")
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.ink3)
        Tag(text: badge.label, tone: badge.tone, ground: badge.ground)
        Text("\(record.durationMs)ms")
          .font(.system(size: Metrics.meta).monospacedDigit())
          .foregroundStyle(Palette.ink4)
        if let exitCode = record.exitCode {
          Text("exit \(exitCode)")
            .font(Typeface.mono(Metrics.meta))
            .foregroundStyle(Palette.ink4)
        }
        Spacer(minLength: 6)
        Button("收起", action: dismiss)
          .buttonStyle(QuietButton())
      }

      if !preview.isEmpty {
        Text(preview)
          .font(Typeface.mono(Metrics.meta))
          .foregroundStyle(record.status == .ok ? Palette.ink2 : Palette.roseInk)
          .lineLimit(3)
          .fixedSize(horizontal: false, vertical: true)
          .textSelection(.enabled)
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .background(Palette.well, in: .rect(cornerRadius: 8))
    .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.line, lineWidth: 0.5))
  }

  // MARK: Recent Runs

  private var recentRunsSection: some View {
    SettingsGroup(title: "最近触发记录") {
      if !recentRuns.isEmpty {
        Tag(text: "最近 \(recentRuns.count) 条", tone: Palette.ink3)
      }
    } content: {
      if recentRuns.isEmpty {
        Text(loaded ? "还没有触发记录。工具执行、回合结束或点击「试跑」后会显示在这里。" : "正在读取触发记录…")
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.ink3)
          .padding(.horizontal, 14)
          .padding(.vertical, 14)
      } else {
        ForEach(recentRuns.prefix(20), id: \.id) { record in
          recentRunRow(record)
        }
      }
    }
  }

  private func recentRunRow(_ record: HookRunRecord) -> some View {
    let badge = statusBadge(record.status)
    let preview = cleanPreview(record.output)

    return VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 6) {
        Tag(text: badge.label, tone: badge.tone, ground: badge.ground)
        Tag(text: record.event.rawValue, tone: Palette.ink2)
        if let toolName = record.toolName, !toolName.isEmpty {
          Text(toolName)
            .font(Typeface.mono(Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.codeInk)
            .lineLimit(1)
        }
        Spacer(minLength: 6)
        Text("\(record.durationMs)ms · \(formatShortTime(record.at))")
          .font(.system(size: Metrics.meta).monospacedDigit())
          .foregroundStyle(Palette.ink4)
      }
      if !preview.isEmpty {
        Text(preview)
          .font(Typeface.mono(Metrics.meta))
          .foregroundStyle(record.status == .ok ? Palette.ink3 : Palette.roseInk)
          .lineLimit(2)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 10)
  }

  // MARK: Core Calls

  private func loadAll() async {
    guard !session.design, let core = session.core else {
      loaded = true
      return
    }
    defer { loaded = true }
    do {
      async let listCall = core.call(Modules.Hooks.List.self, .init(cwd: cwd))
      async let runsCall = core.call(Modules.Hooks.RecentRuns.self, .init(limit: 20))
      let (loadedRules, loadedRuns) = try await (listCall, runsCall)
      guard !Task.isCancelled else { return }
      rules = loadedRules
      recentRuns = Array(loadedRuns.prefix(20))
      notice = nil
    } catch {
      guard !Task.isCancelled else { return }
      if (error as? CoreError)?.code == "invalid_hooks_json" {
        rules = []
      }
      notice = "读取钩子失败：\(describeError(error))"
    }
  }

  private func reloadHooks() async {
    guard !session.design, let core = session.core else { return }
    reloading = true
    defer { reloading = false }
    do {
      let updated = try await core.call(Modules.Hooks.Reload.self, .init(cwd: cwd))
      let runs = try await core.call(Modules.Hooks.RecentRuns.self, .init(limit: 20))
      guard !Task.isCancelled else { return }
      rules = updated
      recentRuns = Array(runs.prefix(20))
      notice = nil
    } catch {
      guard !Task.isCancelled else { return }
      if (error as? CoreError)?.code == "invalid_hooks_json" {
        rules = []
      }
      notice = "重新加载失败：\(describeError(error))"
    }
  }

  private func setEnabled(_ rule: HookRule, enabled: Bool) async {
    guard let core = session.core else { return }
    do {
      let updated = try await core.call(
        Modules.Hooks.SetEnabled.self,
        .init(id: rule.id, enabled: enabled, cwd: cwd)
      )
      if let idx = rules.firstIndex(where: { $0.id == updated.id }) {
        rules[idx] = updated
      }
      notice = nil
    } catch {
      notice = "更新钩子开关失败：\(describeError(error))"
    }
  }

  private func testHook(_ rule: HookRule) async {
    guard let core = session.core else { return }
    testingIds.insert(rule.id)
    defer { testingIds.remove(rule.id) }
    do {
      let outcome = try await core.call(
        Modules.Hooks.Test.self,
        .init(id: rule.id, cwd: cwd, toolName: nil)
      )
      testOutcomes[rule.id] = outcome
      recentRuns.removeAll { $0.id == outcome.id }
      recentRuns.insert(outcome, at: 0)
      if recentRuns.count > 20 { recentRuns = Array(recentRuns.prefix(20)) }
      notice = nil
    } catch {
      notice = "试跑钩子失败：\(describeError(error))"
    }
  }

  private func listenEvents() async {
    guard !session.design, let core = session.core else { return }
    for await event in core.events() {
      guard !Task.isCancelled else { break }
      if event.module == "hooks" {
        if event.event == "changed" {
          await loadAll()
        } else if event.event == "ran", let record = event.decode(Modules.Hooks.RanEvent.self) {
          recentRuns.removeAll { $0.id == record.id }
          recentRuns.insert(record, at: 0)
          if recentRuns.count > 20 { recentRuns = Array(recentRuns.prefix(20)) }
        }
      }
    }
  }

  // MARK: Helpers

  private func openGlobalHooksConfig() {
    let url = session.runtimePaths.homeURL.appending(path: "hooks.json")
    if !FileManager.default.fileExists(atPath: url.path) {
      let starter = "{\n  \"hooks\": {}\n}\n"
      try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try? starter.write(to: url, atomically: true, encoding: .utf8)
    }
    NSWorkspace.shared.open(url)
  }

  private func eventTitle(_ event: HookEvent) -> String {
    switch event {
    case .preToolUse: "PreToolUse · 工具调用前"
    case .postToolUse: "PostToolUse · 工具调用后"
    case .turnEnd: "TurnEnd · 回合结束"
    case .preCompact: "PreCompact · 压缩上下文前"
    }
  }

  private func sourceLabelText(_ rule: HookRule) -> String {
    let prefix = switch rule.source {
    case .global: "全局"
    case .project: "项目"
    }
    let clean = rule.source == .global ? session.runtimePaths.homeURL.appending(path: "hooks.json").path : rule.sourceLabel
    if clean.isEmpty || clean == "global" || clean == "project" { return prefix }
    return "\(prefix) · \(clean)"
  }

  private func statusBadge(_ status: HookRunStatus) -> (label: String, tone: Color, ground: Color) {
    switch status {
    case .ok: ("通过", Palette.moss, Palette.well)
    case .blocked: ("已拦截", Palette.roseInk, Palette.roseSoft)
    case .error: ("出错", Palette.roseInk, Palette.roseSoft)
    case .timeout: ("超时", Palette.fog, Palette.well)
    }
  }

  private func cleanPreview(_ raw: String) -> String {
    raw.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private func formatShortTime(_ iso: String) -> String {
    guard let date = MindWords.date(iso) else { return iso }
    return date.formatted(.dateTime.month(.twoDigits).day(.twoDigits).hour().minute().second())
  }

  private func describeError(_ error: Error) -> String {
    error.localizedDescription
  }
}
