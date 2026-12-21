import AppKit
import KubaiIcons
import SwiftUI
import WivynKit

enum SettingsSection: String, CaseIterable, Identifiable {
  case general, appearance, models, automations, hooks, channels, skills, mcp, lsp, web
  /// The motion sample page; on sample data only.
  case motion
  var id: Self { self }

  var title: String {
    switch self {
    case .general: "通用"
    case .appearance: "外观"
    case .models: "模型"
    case .automations: "常驻托付"
    case .hooks: "生命周期钩子"
    case .channels: "离桌通道"
    case .skills: "Skills"
    case .mcp: "MCP"
    case .lsp: "LSP"
    case .web: "联网"
    case .motion: "动效样板"
    }
  }

  var icon: KubaiLineName {
    switch self {
    case .general: .settings
    case .appearance: .sunMoon
    case .models: .cpu
    case .automations: .clockCheck
    case .hooks: .zap
    case .channels: .send
    case .skills: .wandSparkles
    case .mcp: .waypoints
    case .lsp: .braces
    case .web: .globe
    case .motion: .audioWaveform
    }
  }
}

/// Settings in the sidebar's place, after Linear: the way back on top, then the sections. Escape goes back too,
/// unless a form is open over the page, which Escape closes first.
struct SettingsNav: View {
  @Environment(Session.self) private var session
  @State private var backHovered = false
  var body: some View {
    VStack(spacing: 1) {
      Button { session.back() } label: {
        HStack(spacing: 9) {
          WivynIcon(.chevronLeft, size: 13, color: Palette.wisteria, background: Palette.well, active: backHovered)
            .frame(width: 18)
          Text("返回").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
          Spacer(minLength: 0)
          Keycap(text: "esc")
        }
        .padding(.horizontal, Metrics.sidebarInset)
        .frame(height: Metrics.sidebarRow)
        .modifier(Haze(onHoverChange: { backHovered = $0 }))
        .background(Palette.well, in: .rect(cornerRadius: 7))
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .keyboardShortcut(
        !session.windowSheet.isPresented && !(session.section == .skills && session.settings.skill != nil)
          ? .cancelAction
          : nil
      )
      .padding(.top, 6)
      .accessibilityIdentifier("settings.back")

      GroupLabel(title: "基础")
      ForEach([SettingsSection.general, .appearance, .models]) { section in
        navRow(section)
      }
      GroupLabel(title: "常驻与自动化")
      ForEach([SettingsSection.automations, .hooks, .channels]) { section in
        navRow(section)
      }
      GroupLabel(title: "扩展与工具")
      ForEach([SettingsSection.skills, .mcp, .lsp, .web] + (session.design ? [.motion] : [])) { section in
        navRow(section)
      }
      Spacer(minLength: 0)
    }
    .modifier(SlipTrack())
    .padding(.horizontal, Metrics.sidebarInset)
  }

  private func navRow(_ section: SettingsSection) -> some View {
    SidebarAction(title: section.title, icon: section.icon, shortcut: nil, selected: session.section == section) {
      session.section = section
    }
    .accessibilityIdentifier("settings.section.\(section.rawValue)")
  }
}

struct SettingsPages: View {
  @Environment(Session.self) private var session

  var body: some View {
    Group {
      switch session.section {
      case .general: GeneralSettings()
      case .appearance: AppearanceSettings()
      case .models: ModelSettingsPage()
      case .automations: AutomationsSettings()
      case .hooks: HooksSettings()
      case .channels: ChannelsSettings()
      case .skills: SkillSettings()
      case .mcp: McpSettings()
      case .lsp: LspSettings()
      case .web: WebSettingsPage()
      case .motion: MotionLab()
      }
    }
    .id(session.section)
    .transition(.opacity)
    .animation(Motion.leave, value: session.section)
  }
}

// MARK: The parts every settings page is built from

/// One settings page: its name in the serif, a line on what it is for, and its groups down the reading column.
struct SettingsPage<Accessory: View, Content: View>: View {
  let title: String
  let note: String
  @ViewBuilder var accessory: Accessory
  @ViewBuilder var content: Content

  var body: some View {
    NativeScrollView(showsIndicators: true, tag: "settings-page") {
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .lastTextBaseline) {
          VStack(alignment: .leading, spacing: 7) {
            Text(title).font(Typeface.display(22)).tracking(1).foregroundStyle(Palette.ink)
            Text(note).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3).lineSpacing(3)
          }
          Spacer(minLength: 16)
          accessory
        }
        .padding(.bottom, 26)
        content
      }
      .frame(maxWidth: Metrics.column, alignment: .leading)
      .padding(.horizontal, 32)
      .padding(.top, 40)
      .padding(.bottom, 48)
      .frame(maxWidth: .infinity)
    }
  }
}

extension SettingsPage where Accessory == EmptyView {
  init(title: String, note: String, @ViewBuilder content: () -> Content) {
    self.init(title: title, note: note, accessory: { EmptyView() }, content: content)
  }
}

/// A named group of rows on one card. The rows are told apart by hairlines the card draws between them.
struct SettingsGroup<Trailing: View, Content: View>: View {
  var title: String?
  @ViewBuilder var trailing: Trailing
  @ViewBuilder var content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      if let title {
        HStack(alignment: .lastTextBaseline, spacing: 8) {
          Text(title).font(Typeface.label(Metrics.label)).tracking(1).foregroundStyle(Palette.ink3)
          Spacer(minLength: 8)
          trailing
        }
        .frame(minHeight: 17)
        .padding(.horizontal, 2)
      }
      Card { content }
    }
    .padding(.bottom, 24)
  }
}

extension SettingsGroup where Trailing == EmptyView {
  init(title: String? = nil, @ViewBuilder content: () -> Content) {
    self.init(title: title, trailing: { EmptyView() }, content: content)
  }
}

/// A raised sheet of rows with a hairline between each two.
struct Card<Content: View>: View {
  @ViewBuilder var content: Content

  var body: some View {
    VStack(spacing: 0) {
      Group(subviews: content) { rows in
        ForEach(rows) { row in
          if row.id != rows.first?.id { Hairline().padding(.horizontal, 12) }
          row
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.surface, in: .rect(cornerRadius: Metrics.radius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line, lineWidth: 0.5))
  }
}

/// A setting: what it is, a line on what it does, and its control at the end.
struct SettingsRow<Control: View>: View {
  let title: String
  var note: String?
  @ViewBuilder var control: Control

  var body: some View {
    HStack(spacing: 16) {
      VStack(alignment: .leading, spacing: 3) {
        Text(title).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
        if let note { Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3).lineSpacing(2).fixedSize(horizontal: false, vertical: true) }
      }
      Spacer(minLength: 8)
      control
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 11)
    .frame(minHeight: 44)
  }
}

/// A labelled field in a form.
struct Labeled<Content: View>: View {
  let label: String
  var note: String?
  @ViewBuilder var content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      HStack(alignment: .firstTextBaseline) {
        Text(label).font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.ink2)
        Spacer(minLength: 8)
        if let note { Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4) }
      }
      content
    }
  }
}

/// A small word on a tinted ground: a kind, a state, a count.
struct Tag: View {
  let text: String
  var tone = Palette.ink3
  var ground = Palette.well

  var body: some View {
    Text(text).font(Typeface.ui(10.5, weight: .medium)).foregroundStyle(tone)
      .padding(.horizontal, 6).frame(height: 17)
      .background(ground, in: .rect(cornerRadius: 5))
  }
}

/// A line that tells the owner something about the whole page: where a value comes from, what has to happen next.
struct Banner<Action: View>: View {
  let icon: KubaiLineName
  let text: String
  var tone = Palette.fog
  @ViewBuilder var action: Action

  init(symbol: String, text: String, tone: Color = Palette.fog, @ViewBuilder action: () -> Action) {
    self.icon = WivynIconMapper.lineName(for: symbol)
    self.text = text
    self.tone = tone
    self.action = action()
  }

  init(icon: KubaiLineName, text: String, tone: Color = Palette.fog, @ViewBuilder action: () -> Action) {
    self.icon = icon
    self.text = text
    self.tone = tone
    self.action = action()
  }

  var body: some View {
    HStack(spacing: 9) {
      WivynIcon(icon, size: 13.5, color: tone, background: Palette.well)
      Text(text).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 8)
      action
    }
    .padding(.leading, 12).padding(.trailing, 6)
    .frame(minHeight: 36)
    .background(Palette.well, in: .rect(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.line, lineWidth: 0.5))
  }
}

extension Banner where Action == EmptyView {
  init(symbol: String, text: String, tone: Color = Palette.fog) { self.init(symbol: symbol, text: text, tone: tone) { EmptyView() } }
  init(icon: KubaiLineName, text: String, tone: Color = Palette.fog) { self.init(icon: icon, text: text, tone: tone) { EmptyView() } }
}

/// Lightweight two-step confirmation button for destructive settings actions (no jarring modal alert).
struct ConfirmDestructiveButton<Label: View>: View {
  let confirmTitle: String
  var helpText: String? = nil
  var accessibilityLabelText: String? = nil
  var accessibilityId: String? = nil
  var disabled = false
  let action: () -> Void
  @ViewBuilder let label: () -> Label

  @State private var confirming = false
  @State private var resetTask: Task<Void, Never>?

  var body: some View {
    Group {
      if confirming {
        Button(confirmTitle) {
          resetTask?.cancel()
          resetTask = nil
          confirming = false
          action()
        }
        .buttonStyle(DangerButton())
        .accessibilityLabel(confirmTitle)
        .optionalAccessibilityIdentifier(accessibilityId.map { "\($0).confirm" })
      } else {
        Button {
          confirming = true
          resetTask?.cancel()
          resetTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(3.5))
            guard !Task.isCancelled else { return }
            confirming = false
          }
        } label: {
          label()
        }
        .buttonStyle(QuietButton())
        .disabled(disabled)
        .help(helpText ?? "")
        .accessibilityLabel(accessibilityLabelText ?? confirmTitle)
        .optionalAccessibilityIdentifier(accessibilityId)
      }
    }
    .animation(Motion.hoverOut, value: confirming)
    .onDisappear {
      resetTask?.cancel()
      resetTask = nil
      confirming = false
    }
  }
}

/// The page when there is nothing on it yet: what belongs here, and the way to get the first one.
struct EmptyNote<Action: View>: View {
  let title: String
  let note: String
  @ViewBuilder var action: Action

  var body: some View {
    VStack(spacing: 8) {
      Text(title).font(Typeface.name(Metrics.body)).foregroundStyle(Palette.ink2)
      Text(note).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).multilineTextAlignment(.center).lineSpacing(3)
      action.padding(.top, 6)
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 34).padding(.horizontal, 24)
    .background(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line2, style: StrokeStyle(lineWidth: 0.5, dash: [4, 3])))
  }
}

// MARK: 外观

struct AppearanceSettings: View {
  @Environment(Session.self) private var session
  @AppStorage(Appearance.key) private var appearance = Appearance.system
  @State private var atmosphere = AtmospherePreferences.shared

  var body: some View {
    let paths = session.runtimePaths
    SettingsPage(title: "外观", note: "藤雾和漆夜是同一片紫藤的白天和夜里。") {
      HStack(spacing: 12) {
        ForEach(Appearance.allCases) { option in
          Button {
            option.apply()
            appearance = option
          } label: {
            VStack(alignment: .leading, spacing: 9) {
              ThemePlate(appearance: option)
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(option == appearance ? Palette.wisteria : Palette.line2, lineWidth: option == appearance ? 1.5 : 0.5))
              HStack(spacing: 6) {
                Text(option.name).font(.system(size: Metrics.ui, weight: option == appearance ? .medium : .regular)).foregroundStyle(Palette.ink)
                if option == appearance {
                  WivynIcon(.check, size: 12, color: Palette.wisteria, strokeWidth: 2.0, background: Palette.paper, trigger: appearance)
                }
              }
              .padding(.horizontal, 2)
            }
            .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(option == appearance ? .isSelected : [])
        }
      }
      .padding(.bottom, 28)

      SettingsGroup(title: "书房氛围") {
        SettingsRow(title: "窗外天色微光", note: "随清晨、午后、薄暮与深夜为纸面边缘染上极克制的色温微光与漆夜星尘，不降低文字对比度。") {
          Switch(isOn: $atmosphere.circadianLightEnabled)
            .accessibilityIdentifier("appearance.circadianLight")
        }
        SettingsRow(title: "心境光语", note: "让标题漆梭、光学粒子与侧栏「心智」门缝微光随她的心境与苏醒轻轻呼吸。") {
          Switch(isOn: $atmosphere.moodOpticsEnabled)
            .accessibilityIdentifier("appearance.moodOptics")
        }
        SettingsRow(title: "手账页眉与紫藤书签", note: "跨日续聊时落一枚时辰页眉，可在任意回复纸缘夹入燕尾紫藤书签，起始页保留上次停笔的一页。") {
          Switch(isOn: $atmosphere.editorialEnabled)
            .accessibilityIdentifier("appearance.editorial")
        }
        SettingsRow(title: "微声提示", note: "气泡落纸、引用归位与后台任务完成时响起柔和的原生合成微声，免打扰时段自动静默。") {
          Switch(isOn: $atmosphere.soundEnabled)
            .accessibilityIdentifier("appearance.sound")
        }
        if atmosphere.soundEnabled {
          SettingsRow(title: "音色质感", note: atmosphere.soundProfile.subtitle) {
            HStack(spacing: 8) {
              Choice(
                options: [WivynSoundEngine.Profile.paperWood, .harmonicChime],
                selection: Binding(
                  get: { atmosphere.soundProfile == .harmonicChime ? .harmonicChime : .paperWood },
                  set: { atmosphere.soundProfile = $0 }
                )
              ) { item in
                Text(item.title)
              }
              .fixedSize()
              Button("试听") {
                WivynSoundEngine.shared.trigger(.turnComplete, force: true)
              }
              .buttonStyle(QuietButton())
            }
          }
        }
        SettingsRow(title: "触控板微震", note: "在消息落纸、夹取书签与呼出悬浮入口时提供轻柔的 Force Touch 指尖回响。") {
          Switch(isOn: $atmosphere.hapticsEnabled)
            .accessibilityIdentifier("appearance.haptics")
        }
      }

      SettingsGroup(title: "版本与存储") {
        SettingsRow(title: paths.channel.productName, note: "各通道的记忆、配置与会话库彼此独立。") {
          HStack(spacing: 8) {
            Tag(
              text: paths.channel.title,
              tone: paths.channel == .nightly ? Palette.wisteria : Palette.ink3
            )
            Text(paths.version)
              .font(.system(size: Metrics.meta, design: .monospaced))
              .foregroundStyle(Palette.ink3)
              .textSelection(.enabled)
          }
        }
        SettingsRow(title: "配置与记忆目录", note: "身份、记忆、Skills、模型与 MCP 配置所在目录。") {
          HStack(spacing: 8) {
            Text(paths.displayHome)
              .font(.system(size: Metrics.meta, design: .monospaced))
              .foregroundStyle(Palette.ink2)
              .textSelection(.enabled)
              .accessibilityIdentifier("appearance.channelHome")
            if !session.design {
              Button("在访达中显示") {
                NSWorkspace.shared.open(paths.homeURL)
              }
              .buttonStyle(QuietButton())
            }
          }
        }
        SettingsRow(title: "会话与运行态目录", note: "wivyn.sqlite 会话库、索引与运行锁所在目录。") {
          Text(paths.displayDataDirectory)
            .font(.system(size: Metrics.meta, design: .monospaced))
            .foregroundStyle(Palette.ink2)
            .textSelection(.enabled)
            .accessibilityIdentifier("appearance.channelData")
        }
      }
    }
  }
}

private extension Appearance {
  var name: String {
    switch self {
    case .system: "跟随系统"
    case .light: "藤雾 · 亮"
    case .dark: "漆夜 · 暗"
    }
  }
}

/// A theme as a small window of itself: canvas, a sidebar with the open slip, paper with a few lines and the seal.
private struct ThemePlate: View {
  let appearance: Appearance

  var body: some View {
    Group {
      switch appearance {
      case .light: plate.environment(\.colorScheme, .light)
      case .dark: plate.environment(\.colorScheme, .dark)
      // Day and night, cut on the diagonal.
      case .system:
        ZStack {
          plate.environment(\.colorScheme, .light)
          plate.environment(\.colorScheme, .dark).mask(Diagonal())
        }
      }
    }
    .aspectRatio(1.5, contentMode: .fit)
    .clipShape(.rect(cornerRadius: 10))
  }

  private var plate: some View {
    GeometryReader { proxy in
      let unit = proxy.size.width / 60
      HStack(spacing: 0) {
        VStack(alignment: .leading, spacing: unit * 1.6) {
          bar(8, Palette.line2, unit: unit)
          bar(11, Palette.line2, unit: unit)
          RoundedRectangle(cornerRadius: unit).fill(Palette.surface).frame(width: unit * 14, height: unit * 3.4)
            .overlay(alignment: .leading) { bar(8, Palette.ink3, unit: unit).padding(.leading, unit) }
          bar(9, Palette.line2, unit: unit)
          Spacer(minLength: 0)
        }
        .padding(.leading, unit * 2.4).padding(.top, unit * 6)
        .frame(width: unit * 19, alignment: .leading)
        VStack(alignment: .leading, spacing: unit * 1.8) {
          bar(18, Palette.ink, unit: unit)
          bar(26, Palette.ink3, unit: unit)
          bar(22, Palette.ink3, unit: unit)
          Spacer(minLength: 0)
          RoundedRectangle(cornerRadius: unit * 1.6).fill(Palette.well).frame(height: unit * 7)
            .overlay(RoundedRectangle(cornerRadius: unit * 1.6).strokeBorder(Palette.line, lineWidth: 0.5))
            .overlay(alignment: .bottomTrailing) { Circle().fill(Palette.wisteria).frame(width: unit * 3.2, height: unit * 3.2).padding(unit * 1.4) }
        }
        .padding(unit * 3.4)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Palette.paper, in: .rect(cornerRadius: unit * 2))
        .overlay(RoundedRectangle(cornerRadius: unit * 2).strokeBorder(Palette.line, lineWidth: 0.5))
        .padding([.trailing, .bottom], unit * 1.6).padding(.top, unit * 4)
      }
      .background(Palette.canvas)
    }
  }

  private func bar(_ units: CGFloat, _ color: Color, unit: CGFloat) -> some View {
    Capsule().fill(color).frame(width: units * unit * 0.72, height: max(1.5, unit * 0.75))
  }
}

private struct Diagonal: Shape {
  func path(in rect: CGRect) -> Path {
    var path = Path()
    path.move(to: CGPoint(x: rect.maxX, y: rect.minY))
    path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
    path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
    path.closeSubpath()
    return path
  }
}
