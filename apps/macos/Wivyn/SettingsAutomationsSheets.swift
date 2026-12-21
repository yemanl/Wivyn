import AppKit
import SwiftUI
import WivynKit

func automationTrimmedOrNil(_ text: String) -> String? {
  let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.isEmpty ? nil : trimmed
}

private func automationMultilineEditor(_ text: Binding<String>, height: CGFloat) -> some View {
  TextEditor(text: text)
    .font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
    .scrollContentBackground(.hidden).padding(7).frame(height: height)
    .background(Palette.paper, in: .rect(cornerRadius: 7))
    .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.line2, lineWidth: 0.5))
}

// MARK: Standing Order Sheet

struct StandingOrderDraft {
  var id: AutomationId?
  var title = "", scope = "", instructions = "", boundaries = ""
  var enabled = true
  init() {}
  init(order: StandingOrder) {
    id = order.id; title = order.title; scope = order.scope
    instructions = order.instructions; boundaries = order.boundaries; enabled = order.enabled
  }
}

struct StandingOrderSheet: View {
  let close: () -> Void
  let save: (StandingOrderDraft) async -> String?
  @State private var draft: StandingOrderDraft
  @State private var saving = false
  @State private var errorText: String?

  init(initial: StandingOrderDraft, close: @escaping () -> Void, save: @escaping (StandingOrderDraft) async -> String?) {
    self.close = close; self.save = save; self._draft = State(initialValue: initial)
  }

  private var canSave: Bool { automationTrimmedOrNil(draft.title) != nil && automationTrimmedOrNil(draft.instructions) != nil }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(draft.id == nil ? "新增常驻准则" : "编辑常驻准则").font(Typeface.display(17)).foregroundStyle(Palette.ink)
      Labeled(label: "标题") { Field(prompt: "例如：夜间巡检只记录不自动推送", text: $draft.title) }
      Labeled(label: "适用范围", note: "可选，留空表示全局") { Field(prompt: "global 或项目名", text: $draft.scope) }
      Labeled(label: "准则内容") { automationMultilineEditor($draft.instructions, height: 92) }
      Labeled(label: "边界限制", note: "可选") { Field(prompt: "例如：绝不自动执行 git push 或删除文件", text: $draft.boundaries) }
      HStack {
        Text("启用这条准则").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink2)
        Spacer()
        Switch(isOn: $draft.enabled)
      }
      HStack(spacing: 8) {
        if let errorText { Text(errorText).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk).lineLimit(1) }
        Spacer(minLength: 8)
        Button("取消", action: close).buttonStyle(QuietButton()).keyboardShortcut(.cancelAction)
        Button(saving ? "保存中…" : "保存") {
          Task {
            saving = true; let err = await save(draft); saving = false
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

// MARK: Automation Sheet (Create & Edit)

struct AutomationDraft {
  var id: AutomationId?
  var name = "", descriptionText = "", scriptPath = "", prompt = ""
  var mode: AutomationMode = .agent
  var scheduleKind: AutomationScheduleKind = .interval
  var intervalMinutes = "60", cronExpr = "0 9 * * 1-5"
  var runAtDate = Date().addingTimeInterval(3_600)
  var cwd: String
  var respectQuietHours = true, idleOnly = false

  init(cwd: String) { self.cwd = cwd }
  init(item: Automation) {
    id = item.id; name = item.name; descriptionText = item.description
    mode = item.mode; scheduleKind = item.scheduleKind
    intervalMinutes = String(item.intervalMinutes ?? 60)
    cronExpr = item.cronExpr ?? "0 9 * * 1-5"
    runAtDate = item.runAt.flatMap(ScheduleDateCodec.parseISO) ?? Date().addingTimeInterval(3_600)
    scriptPath = item.scriptPath ?? ""; prompt = item.prompt ?? ""
    cwd = item.cwd ?? ""; respectQuietHours = item.respectQuietHours; idleOnly = item.idleOnly
  }
}

struct AutomationSheet: View {
  let scriptsDir: URL
  let close: () -> Void
  let save: (AutomationDraft) async -> String?

  @State private var draft: AutomationDraft
  @State private var saving = false
  @State private var errorText: String?

  init(initial: AutomationDraft, scriptsDir: URL, close: @escaping () -> Void, save: @escaping (AutomationDraft) async -> String?) {
    self.scriptsDir = scriptsDir; self.close = close; self.save = save; self._draft = State(initialValue: initial)
  }

  private var canSave: Bool {
    guard automationTrimmedOrNil(draft.name) != nil else { return false }
    return draft.mode == .scriptOnly ? automationTrimmedOrNil(draft.scriptPath) != nil : automationTrimmedOrNil(draft.prompt) != nil
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(draft.id == nil ? "新建定时托付" : "编辑定时托付").font(Typeface.display(17)).foregroundStyle(Palette.ink)
      Labeled(label: "名称") { Field(prompt: "例如：每日构建与依赖体检", text: $draft.name) }
      Labeled(label: "说明", note: "可选") { Field(prompt: "一句话说明这项托付的目的", text: $draft.descriptionText) }
      Labeled(label: "执行模式") {
        Choice(options: AutomationMode.allCases, selection: $draft.mode) { item in
          Text(item == .scriptOnly ? "零Token脚本" : item == .agent ? "后台代理" : "LayerFS预演")
        }
      }
      HStack(alignment: .top, spacing: 10) {
        Labeled(label: "调度方式") {
          Choice(options: [AutomationScheduleKind.interval, .cron, .once], selection: $draft.scheduleKind) { kind in
            Text(kind == .interval ? "按间隔" : kind == .cron ? "Cron" : "单次")
          }
          .frame(height: 28)
        }
        if draft.scheduleKind == .interval {
          Labeled(label: "间隔（分钟）") { Field(prompt: "60", text: $draft.intervalMinutes, mono: true).frame(width: 96) }
        } else if draft.scheduleKind == .cron {
          Labeled(label: "Cron 表达式") { Field(prompt: "0 9 * * *", text: $draft.cronExpr, mono: true) }
        } else {
          Labeled(label: "执行时间") {
            DatePicker("执行时间", selection: $draft.runAtDate, displayedComponents: [.date, .hourAndMinute])
              .labelsHidden()
              .datePickerStyle(.compact)
              .font(.system(size: Metrics.ui).monospacedDigit())
              .padding(.horizontal, 8)
              .frame(height: 28)
              .background(Palette.paper, in: .rect(cornerRadius: 7))
              .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.line2, lineWidth: 0.5))
          }
        }
      }
      if draft.mode == .scriptOnly {
        Labeled(label: "脚本相对路径", note: "限 scripts/ 目录内") {
          HStack(spacing: 8) {
            Field(prompt: "例如：check-build.sh", text: $draft.scriptPath, mono: true)
            Button("选择…") { pickScriptInSandbox() }.buttonStyle(QuietButton())
            Button("打开目录") { openScriptsFolder() }.buttonStyle(QuietButton())
          }
        }
      } else {
        Labeled(label: "托付指令") { automationMultilineEditor($draft.prompt, height: 82) }
      }
      Labeled(label: "工作目录", note: "可选") {
        HStack(spacing: 8) {
          Field(prompt: "留空则不绑定项目目录", text: $draft.cwd, mono: true)
          Button("选目录…") { pickDirectory { draft.cwd = $0 } }.buttonStyle(QuietButton())
        }
      }
      HStack(spacing: 20) {
        HStack(spacing: 8) { Switch(isOn: $draft.respectQuietHours); Text("避开免打扰时段").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2) }
        HStack(spacing: 8) { Switch(isOn: $draft.idleOnly); Text("仅空闲时运行").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2) }
        Spacer(minLength: 0)
      }
      HStack(spacing: 8) {
        if let errorText { Text(errorText).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk).lineLimit(2) }
        Spacer(minLength: 8)
        Button("取消", action: close).buttonStyle(QuietButton()).keyboardShortcut(.cancelAction)
        Button(saving ? "保存中…" : (draft.id == nil ? "创建" : "保存")) {
          Task {
            saving = true; let err = await save(draft); saving = false
            if let err { errorText = err } else { close() }
          }
        }
        .buttonStyle(PrimaryButton()).disabled(!canSave || saving)
      }
      .padding(.top, 4)
    }
    .padding(.horizontal, 22).padding(.vertical, 18).frame(width: 520)
  }

  private func openScriptsFolder() {
    try? FileManager.default.createDirectory(at: scriptsDir, withIntermediateDirectories: true)
    NSWorkspace.shared.open(scriptsDir)
  }

  private func pickScriptInSandbox() {
    try? FileManager.default.createDirectory(at: scriptsDir, withIntermediateDirectories: true)
    let panel = NSOpenPanel()
    panel.directoryURL = scriptsDir
    panel.canChooseDirectories = false; panel.canChooseFiles = true; panel.allowsMultipleSelection = false
    guard panel.runModal() == .OK, let picked = panel.url else { return }
    let rootPath = scriptsDir.resolvingSymlinksInPath().standardizedFileURL.path
    let pickedPath = picked.resolvingSymlinksInPath().standardizedFileURL.path
    let prefix = rootPath.hasSuffix("/") ? rootPath : rootPath + "/"
    if pickedPath.hasPrefix(prefix) {
      draft.scriptPath = String(pickedPath.dropFirst(prefix.count))
      errorText = nil
    } else {
      errorText = "为了安全，零 Token 脚本只能放在 scripts/ 目录内。可点「打开目录」移入后再选。"
    }
  }

  private func pickDirectory(_ apply: (String) -> Void) {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true; panel.canChooseFiles = false; panel.allowsMultipleSelection = false
    if panel.runModal() == .OK, let url = panel.url { apply(url.path) }
  }
}
