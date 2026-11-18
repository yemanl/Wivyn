import AppKit
import SwiftUI
import WivynKit

// MARK: 通用

/// What makes Wivyn stay with the owner while they work elsewhere: notifications and the global shortcut.
struct GeneralSettings: View {
  @Environment(Session.self) private var session
  @State private var access: NotificationAccess?
  @State private var perRunTokens = "80000"
  @State private var dailyTokens = "300000"
  /// The budget as the core last said it is, which the fields go back to when what was typed cannot be kept.
  @State private var budget: ExplorationBudget?

  var body: some View {
    @Bindable var session = session
    SettingsPage(title: "通用", note: "你在别的应用里做事时，Wivyn 怎样找你、你怎样找回它。") {
      SettingsGroup(title: "通知") {
        SettingsRow(title: "系统通知", note: "你不在看那段对话时，Wivyn 等你回答、计划写好、较长的一轮做完或出错，会发一条通知。点它回到那段对话。") {
          Switch(isOn: $session.notificationsEnabled).accessibilityIdentifier("general.notifications")
        }
      }
      if session.notificationsEnabled, access == .denied {
        Banner(symbol: "bell.slash", text: "系统设置里关掉了 Wivyn 的通知，打开后才收得到。") {
          Button("打开系统设置") {
            NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")!)
          }
          .buttonStyle(QuietButton())
        }
        .padding(.top, -12)
        .padding(.bottom, 24)
      }

      SettingsGroup(title: "全局快捷键") {
        SettingsRow(title: "随时唤起", note: "在任何应用里按下它，Wivyn 到前面来、光标落在输入框；正在输入框里打字时再按一次，它退到后面。") {
          Switch(isOn: $session.hotKeyEnabled).accessibilityIdentifier("general.hotKey")
        }
        if session.hotKeyEnabled {
          SettingsRow(title: "组合键", note: session.hotKeyTaken ? "这个组合键被别的应用占着了，换一个。" : "点一下，然后按下想用的组合键；至少带 ⌘、⌥ 或 ⌃。") {
            ShortcutRecorder(combo: $session.hotKeyCombo)
          }
        }
      }

      // Her explorations spend tokens of the owner's; the figures belong here, among the settings, and never on the
      // mind page, which only says where to find them.
      SettingsGroup(title: "她的探索") {
        SettingsRow(title: "每次探索", note: "她自己出门弄明白一件事时，一次最多花这么多 Token。") {
          Field(prompt: "80000", text: $perRunTokens, mono: true).frame(width: 110)
            .onSubmit(saveBudget)
            .accessibilityIdentifier("general.explorationPerRun")
        }
        SettingsRow(title: "每天", note: "一天里所有探索加起来的上限；用完了，这天就不再出门。你来找她时，她总是先停下探索。") {
          Field(prompt: "300000", text: $dailyTokens, mono: true).frame(width: 110)
            .onSubmit(saveBudget)
            .accessibilityIdentifier("general.explorationDaily")
        }
      }
    }
    .task(id: session.notificationsEnabled) { access = await Session.notifier.access() }
    .task { await readBudget() }
    // Typing is kept when the owner leaves the page as well as on Return.
    .onDisappear(perform: saveBudget)
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
      Task { access = await Session.notifier.access() }
    }
  }
}

extension GeneralSettings {
  private func readBudget() async {
    guard !session.design, let core = session.core, let read = try? await core.call(Modules.Pulse.Settings.self, .init()) else { return }
    show(read.budget)
  }

  /// Keeps whole positive figures the core accepts; anything else goes back to the budget as it was.
  private func saveBudget() {
    guard !session.design, let core = session.core, let saved = budget else { return }
    guard let perRun = Int(perRunTokens.trimmingCharacters(in: .whitespaces)), let daily = Int(dailyTokens.trimmingCharacters(in: .whitespaces)),
      perRun > 0, daily > 0, perRun != saved.perRunTokens || daily != saved.dailyTokens
    else { return show(saved) }
    Task {
      let next = try? await core.call(Modules.Pulse.Settings.self, .init(budget: ExplorationBudget(perRunTokens: perRun, dailyTokens: daily)))
      show(next?.budget ?? saved)
    }
  }

  private func show(_ budget: ExplorationBudget) {
    self.budget = budget
    perRunTokens = String(budget.perRunTokens)
    dailyTokens = String(budget.dailyTokens)
  }
}

/// Shows a shortcut; clicked, it takes the next key combination pressed. Escape gives up.
private struct ShortcutRecorder: View {
  @Binding var combo: HotKeyCombo
  @State private var monitor: Any?

  var body: some View {
    Button {
      monitor == nil ? start() : stop()
    } label: {
      Text(monitor == nil ? combo.display : "按下组合键…")
        .font(.system(size: Metrics.label, design: .monospaced))
        .foregroundStyle(monitor == nil ? Palette.ink : Palette.wisteria)
        .padding(.horizontal, 10)
        .frame(minWidth: 96, minHeight: 24)
        .background(Palette.well, in: .rect(cornerRadius: 7))
        .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(monitor == nil ? Palette.line2 : Palette.wisteria, lineWidth: monitor == nil ? 0.5 : 1))
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("general.hotKeyCombo")
    .onDisappear(perform: stop)
  }

  private func start() {
    monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
      if event.keyCode == 53 {
        stop()
        return nil
      }
      guard let next = GlobalHotKey.combo(from: event) else { return nil }
      combo = next
      stop()
      return nil
    }
  }

  private func stop() {
    if let monitor { NSEvent.removeMonitor(monitor) }
    monitor = nil
  }
}
