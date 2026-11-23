import AppKit
import QuartzCore
import SwiftUI
import WivynKit

/// The motion sample page (`-design YES -page settings -section motion`): the app's own controls (`Controls.swift`,
/// `Motion.swift`) in every state, with a bar at the foot that slows them down and changes the candidates the owner
/// has not settled (bounce, the squeeze on press). A run of tool calls is seen in a conversation instead
/// (`-conversation 0`), where it works while you watch.
struct MotionLab: View {
  @State private var tuning = Motion.tuning

  var body: some View {
    SettingsPage(title: "动效样板", note: "每个控件的每个状态。底下那条调速度、弹性和按压，改完再碰一下控件就生效。") {
      SettingsGroup(title: "SendFlight 新方案 Demo（仅样板试飞）") {
        SendFlightDemoASpecimen()
        SendFlightDemoBSpecimen()
      }
      SettingsGroup(title: "按钮") {
        ButtonSpecimens()
        SealSpecimen()
      }
      SettingsGroup(title: "开关") { SwitchSpecimens() }
      SettingsGroup(title: "分段选择和输入框") {
        ChoiceSpecimen()
        FieldSpecimens()
      }
      SettingsGroup(title: "列表") { RowSpecimens() }
      SettingsGroup(title: "浮层") {
        PanelSpecimen()
        SheetSpecimen()
      }
      SettingsGroup(title: "小反馈") { FeedbackSpecimens() }
      SettingsGroup(title: "单时钟动效引擎") {
        EngineSpecimen()
        SendFlightSpecimen()
      }
      Color.clear.frame(height: 40)
    }
    .safeAreaInset(edge: .bottom) { TuningBar(tuning: $tuning) }
    .onChange(of: tuning) { Motion.tuning = tuning }
    .onDisappear { Motion.tuning = Motion.Tuning() }
  }
}

private struct TuningBar: View {
  @Binding var tuning: Motion.Tuning

  var body: some View {
    HStack(spacing: 16) {
      knob("速度") { Choice(options: [1.0, 4, 10], selection: $tuning.slow) { Text($0 == 1 ? "1×" : $0 == 4 ? "¼×" : "⅒×") } }
      knob("弹性") { Choice(options: [0.0, 0.15, 0.35], selection: $tuning.bounce) { Text($0 == 0 ? "不弹" : $0 == 0.15 ? "克制" : "活泼") } }
      knob("按压缩放") { Switch(isOn: $tuning.squish) }
    }
    .padding(.horizontal, 14).padding(.vertical, 9)
    .background(Palette.surface, in: .rect(cornerRadius: 12))
    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.line2, lineWidth: 0.5))
    .shadow(color: Palette.shadow.opacity(0.14), radius: 18, y: 8)
    .padding(.bottom, 14)
  }

  private func knob(_ title: String, @ViewBuilder control: () -> some View) -> some View {
    HStack(spacing: 8) {
      Text(title).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
      control()
    }
  }
}

/// One sample on the card: what it is, what to look for, and the thing itself.
private struct Specimen<Content: View>: View {
  let title: String
  let note: String
  @ViewBuilder var content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(title).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
      Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
      content.padding(.top, 10)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 14).padding(.vertical, 13)
  }
}

private struct Caption: View {
  let text: String
  init(_ text: String) { self.text = text }
  var body: some View { Text(text).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4) }
}

private func sample(_ caption: String, @ViewBuilder control: () -> some View) -> some View {
  VStack(alignment: .leading, spacing: 8) {
    control().frame(minHeight: 20)
    Caption(caption)
  }
}

// MARK: Buttons

private struct ButtonSpecimens: View {
  var body: some View {
    Specimen(title: "三种按钮，五个状态", note: "前五列是定格，最后一列上手。悬停是一层藤雾：整块薄薄一层，指针底下更浓的一团跟着指针走，字也染上藤色；按下雾变浓。主要按钮悬停时浮起一点，按下贴平。") {
      Grid(alignment: .leading, horizontalSpacing: 22, verticalSpacing: 14) {
        GridRow {
          Caption("")
          ForEach(ControlState.allCases) { Caption($0.rawValue) }
          Caption("上手")
        }
        ForEach(ButtonKind.allCases) { kind in
          GridRow {
            Caption(kind.rawValue)
            ForEach(ControlState.allCases) { state in
              button(kind).buttonStyle(Pressable(kind: kind, forced: state)).disabled(state == .disabled).allowsHitTesting(false)
            }
            button(kind).buttonStyle(Pressable(kind: kind))
          }
        }
      }
    }
  }

  private func button(_ kind: ButtonKind) -> some View {
    Button {} label: {
      switch kind {
      case .primary: Text("保存")
      case .quiet: Text("取消")
      case .key: Image(systemName: "paperclip")
      case .danger: Text("遗忘")
      }
    }
  }
}

private struct SealSpecimen: View {
  @State private var running = false
  @State private var turn: Task<Void, Never>?

  var body: some View {
    Specimen(title: "发送印章", note: "一块印泥，两种大小：发出去时它缩成中间的停止方块，留下的印框上有一段光沿边走；这一轮结束，印泥涨回来，箭头从雾里显出。按下的瞬间印框外晕开一圈。") {
      HStack(alignment: .top, spacing: 34) {
        sample("上手：点它，两秒多后这一轮结束") {
          SendSeal(running: running, ready: true) {
            turn?.cancel()
            running.toggle()
            guard running else { return }
            turn = Task {
              try? await Task.sleep(for: .seconds(2.4 * Motion.slow.squareRoot()))
              if !Task.isCancelled { running = false }
            }
          }
        }
        sample("没字可发") { SendSeal(running: false, ready: false) {} }
      }
    }
  }
}

// MARK: Switch, choice, field

private struct SwitchSpecimens: View {
  @State private var slip = true
  @State private var bloom = false

  var body: some View {
    Specimen(title: "开关", note: "纸片款是应用里在用的：分段选择缩成两格，开了槽里灌满藤色，纸片上的记号从 ○ 变成 |。花苞款留着对照：关着是空槽里一粒苞，开了涨成满的一朵。走法都和选中纸片一样，前缘先到、拉长、不回弹；按住时朝要去的那边探出一点。") {
      HStack(alignment: .top, spacing: 40) {
        sample("纸片款（在用）") { Switch(isOn: $slip) }
        sample("花苞款") { Switch(isOn: $bloom, look: .bloom) }
      }
    }
  }
}

private struct ChoiceSpecimen: View {
  @State private var size = "中"

  var body: some View {
    Specimen(title: "分段选择", note: "纸片不是整块平移：朝着去的那一边先到，后面那边慢半拍跟上，中途被拉长，到了再收拢，不回弹。字色跟着淡过去，字重不变，所以不抖。从「小」直接点「特大」最明显。") {
      Choice(options: ["小", "中", "大", "特大"], selection: $size) { Text($0) }
    }
  }
}

private struct FieldSpecimens: View {
  @State private var text = ""
  @State private var verdict: Bool?

  var body: some View {
    Specimen(title: "输入框", note: "点进去：光晕从描边里晕开，提示字让出一步；开始打字，提示字向右淡走。填完按回车：以 https:// 开头算对，对勾从雾里显出来；不对就摇头，转玫红。再改字，判断就收回。") {
      HStack(spacing: 14) {
        Field(prompt: "https://…", text: $text, invalid: verdict == false, valid: verdict == true)
          .onSubmit { verdict = text.hasPrefix("https://") }
          .onChange(of: text) { verdict = nil }
        Field(prompt: "", text: .constant("定格：有光标"), lit: true).allowsHitTesting(false)
        Field(prompt: "", text: .constant("定格：不对"), invalid: true).allowsHitTesting(false)
      }
    }
  }
}

// MARK: Rows

private struct RowSpecimens: View {
  @State private var selection = 1
  private let titles = ["重排侧边栏的分组", "紫藤背景的呼吸节奏", "输入区的附件预览", "记忆页的搜索", "核心进程的重启"]

  var body: some View {
    Specimen(title: "列表行", note: "选中的纸片和分段选择是同一种走法：朝着去的那边先到，另一边跟上，中途拉长，不回弹；隔得太远就这边淡出、那边淡入。悬停的藤雾立刻到、离开时淡出。") {
      VStack(spacing: 1) {
        ForEach(titles.indices, id: \.self) { index in
          Button { selection = index } label: {
            Text(titles[index]).font(.system(size: Metrics.ui)).foregroundStyle(selection == index ? Palette.ink : Palette.ink2).lineLimit(1)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, Metrics.sidebarInset)
              .frame(height: Metrics.sidebarRow)
              .modifier(Haze(active: selection != index, instant: true))
              .slipMark(selection == index ? index : nil)
              .contentShape(.rect)
          }
          .buttonStyle(.plain)
        }
      }
      .modifier(SlipTrack())
      .padding(6)
      .frame(width: 248)
      .background(Palette.canvas, in: .rect(cornerRadius: 10))
      .animation(Motion.hoverOut, value: selection)
    }
  }
}

// MARK: Panels

private struct PanelSpecimen: View {
  @State private var open = false
  @State private var picked = "Fable 5.2"
  private let models = ["Fable 5.2", "Opus 5.5", "Sonnet 5.5", "Haiku 5.5"]

  var body: some View {
    Specimen(title: "锚点生长面板", note: "由单时钟 AnimationEngine 驱动：从触发按钮的锚点宽先高后展开，动画中走离屏 Metal 合成；中途点关会从当前进度无缝倒回。") {
      Button { open.toggle() } label: {
        HStack(spacing: 5) {
          Text(picked)
          Image(systemName: "chevron.up.chevron.down").font(.system(size: 8, weight: .semibold))
        }
      }
      .buttonStyle(Pressable(kind: .quiet, forced: open ? .hover : nil))
      .overlay(alignment: .bottomLeading) {
        AnchoredPanel(isPresented: open, anchor: .bottomLeading, cornerRadius: 10, shadowOpacity: 0.16, shadowRadius: 20, shadowY: 8) {
          VStack(spacing: 1) {
            ForEach(models, id: \.self) { model in
              Button {
                picked = model
                open = false
              } label: {
                HStack {
                  Text(model).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
                  Spacer(minLength: 8)
                  if model == picked { Image(systemName: "checkmark").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(Palette.wisteria) }
                }
                .padding(.horizontal, 8)
                .frame(height: 26)
                .modifier(Haze(radius: 6, instant: true))
                .contentShape(.rect)
              }
              .buttonStyle(.plain)
            }
          }
          .padding(4)
          .frame(width: 168)
        }
        .offset(y: -30)
      }
    }
  }
}

private struct SheetSpecimen: View {
  @State private var open = false
  @State private var name = ""
  private let providers = ["Anthropic", "OpenRouter", "本机 Ollama"]

  var body: some View {
    Specimen(title: "弹窗表单", note: "底层页面保持纹丝不动（零卡顿），柔暗幕淡入，16pt 连续圆角卡片带双层环境阴影轻盈弹起，收起时干脆利落。") {
      VStack(alignment: .leading, spacing: 0) {
        HStack {
          Text("服务商").font(Typeface.label(Metrics.label)).foregroundStyle(Palette.ink3)
          Spacer()
          Button("添加服务商") { open = true }.buttonStyle(PrimaryButton())
        }
        .padding(.bottom, 10)
        ForEach(providers, id: \.self) { provider in
          HStack {
            Text(provider).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
            Spacer()
            Text("已连接").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
          }
          .frame(height: 34)
          if provider != providers.last { Hairline() }
        }
        Spacer(minLength: 0)
      }
      .padding(16)
      .frame(maxWidth: .infinity).frame(height: 236)
      .sheet(open, close: { open = false }) {
        VStack(alignment: .leading, spacing: 14) {
          Text("添加服务商").font(Typeface.display(15)).foregroundStyle(Palette.ink)
          Field(prompt: "服务商名称", text: $name)
          HStack(spacing: 8) {
            Spacer()
            Button("取消") { open = false }.buttonStyle(QuietButton())
            Button("保存") { open = false }.buttonStyle(PrimaryButton())
          }
        }
        .padding(18)
        .frame(width: 292)
      }
      .background(Palette.paper, in: .rect(cornerRadius: 10))
      .clipShape(.rect(cornerRadius: 10))
      .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.line, lineWidth: 0.5))
    }
  }
}

// MARK: Small feedback

private struct FeedbackSpecimens: View {
  @State private var copied = false
  @State private var count = 76_400

  var body: some View {
    Specimen(title: "复制和数字", note: "复制后图标换成对勾，一秒半后换回来；数字变的时候逐位滚，不整块闪。") {
      HStack(spacing: 28) {
        Button {
          copied = true
          Task {
            try? await Task.sleep(for: .seconds(1.5))
            copied = false
          }
        } label: {
          Image(systemName: copied ? "checkmark" : "doc.on.doc").font(.system(size: 12, weight: .medium))
            .contentTransition(.symbolEffect(.replace))
            .foregroundStyle(copied ? Palette.moss : Palette.ink3)
            .frame(width: 28, height: 28)
            .contentShape(.rect)
        }
        .buttonStyle(Squish(small: true))
        .animation(Motion.hoverOut, value: copied)

        HStack(spacing: 8) {
          Button { count -= 1_300 } label: { Image(systemName: "minus") }.buttonStyle(KeyButton())
          Text(count.formatted()).font(.system(size: Metrics.ui).monospacedDigit()).foregroundStyle(Palette.ink)
            .contentTransition(.numericText(value: Double(count)))
            .frame(width: 60)
          Button { count += 1_300 } label: { Image(systemName: "plus") }.buttonStyle(KeyButton())
        }
        .animation(Motion.spring(0.3) ?? Motion.leave, value: count)
      }
    }
  }
}

// MARK: Engine

private struct EngineSpecimen: View {
  @State private var forward = false
  @State private var quint = ScalarAnimator(0)
  @State private var circ = ScalarAnimator(0)
  @State private var bumpy = ScalarAnimator(0)

  private let tracks: [(label: String, easing: Easing)] = [
    ("easeOutQuint（主展开）", .easeOutQuint),
    ("easeOutCirc（轻快落位）", .easeOutCirc),
    ("bumpy 1.12（微弹过冲）", .bumpy(overshoot: 1.12)),
  ]

  var body: some View {
    Specimen(title: "曲线与中途打断反向", note: "切到底部 ¼× 或 ⅒× 慢放后快速连点按钮：滑块会从当前进度立刻平滑倒回，不跳帧、不瞬移，空闲时自动停表。") {
      VStack(alignment: .leading, spacing: 12) {
        HStack(spacing: 10) {
          Button(forward ? "倒回起点" : "推向终点") {
            forward.toggle()
            let target = forward ? 1.0 : 0.0
            quint.animate(to: target, duration: 0.42, easing: .easeOutQuint)
            circ.animate(to: target, duration: 0.42, easing: .easeOutCirc)
            bumpy.animate(to: target, duration: 0.48, easing: .bumpy(overshoot: 1.12))
          }
          .buttonStyle(PrimaryButton())
          Text(quint.isAnimating || circ.isAnimating || bumpy.isAnimating ? "时钟运行中" : "时钟休眠（零开销）")
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink4)
        }

        VStack(alignment: .leading, spacing: 10) {
          trackRow(tracks[0].label, value: quint.value)
          trackRow(tracks[1].label, value: circ.value)
          trackRow(tracks[2].label, value: bumpy.value)
        }
      }
    }
  }

  private func trackRow(_ label: String, value: Double) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack {
        Text(label).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
        Spacer()
        Text(String(format: "%.2f", value))
          .font(.system(size: Metrics.meta).monospacedDigit())
          .foregroundStyle(Palette.ink4)
      }
      GeometryReader { proxy in
        let travel = max(0, proxy.size.width - 28)
        ZStack(alignment: .leading) {
          Capsule().fill(Palette.canvas).frame(height: 6)
          Capsule()
            .fill(Palette.wisteria)
            .frame(width: 28, height: 10)
            .offset(x: travel * value)
        }
        .frame(maxHeight: .infinity)
      }
      .frame(height: 14)
    }
    .frame(maxWidth: 320)
  }
}

private struct SendFlightSpecimen: View {
  @State private var coordinator = FlightCoordinator()
  @State private var landed = false
  @State private var seq = 0
  @State private var targetFrame: CGRect = .zero

  private let sampleText = "这条消息会从输入框里起飞，再被淡紫藤气泡轻轻包住"

  var body: some View {
    Specimen(title: "消息发送飞行（SendFlight v2）", note: "切到 ¼× 或 ⅒× 慢放后点「试飞一条」：文字从左侧输入框位置起飞，沿微拱抛物线飞向右上气泡位，气泡外壳在空中平滑包裹并带柔和浮起阴影；飞行帧只重绘覆盖层，零卡顿。") {
      VStack(alignment: .leading, spacing: 12) {
        HStack {
          Spacer()
          sampleBubble(drawSurface: true)
            .opacity(landed && !coordinator.isFlying ? 1 : 0)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("flightLab")) } action: { rect in
              if rect.width > 0, rect.height > 0 { targetFrame = rect }
            }
        }
        .frame(minHeight: 68, alignment: .top)

        HStack(spacing: 10) {
          Text(coordinator.isFlying ? "" : sampleText)
            .font(.system(size: Metrics.body))
            .foregroundStyle(Palette.ink2)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("flightLab")) } action: { rect in
              if rect.width > 0, rect.height > 0 { coordinator.inputFrame = rect }
            }
          Button("试飞引用") {
            coordinator.launchQuote(text: sampleText)
          }
          .buttonStyle(QuietButton())
          Button("试飞一条") {
            seq += 1
            landed = true
            let msg = TranscriptItem.Message(seq: seq, requestId: "lab-\(seq)", live: false, role: .owner, text: sampleText, images: nil, imagePaths: nil, files: nil)
            coordinator.launch(requestId: "lab-\(seq)", message: msg, targetFrame: targetFrame)
          }
          .buttonStyle(PrimaryButton())
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Palette.surface, in: .rect(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.line2, lineWidth: 0.5))
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("flightLab")) } action: { rect in
          if rect.width > 0, rect.height > 0 { coordinator.composerFrame = rect }
        }
      }
      .padding(14)
      .frame(maxWidth: 460)
      .background(Palette.paper, in: .rect(cornerRadius: 10))
      .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.line, lineWidth: 0.5))
      .coordinateSpace(name: "flightLab")
      .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("flightLab")) } action: { rect in
        if rect.width > 0, rect.height > 0 { coordinator.conversationBounds = rect }
      }
      .overlay(alignment: .topLeading) {
        SendFlightOverlay(coordinator: coordinator) { _ in
          sampleBubble(drawSurface: false)
        }
      }
      .overlay(alignment: .topLeading) {
        QuoteFlightOverlay(coordinator: coordinator)
      }
      .onDisappear { coordinator.cancel() }
    }
  }

  private func sampleBubble(drawSurface: Bool) -> some View {
    Text(sampleText)
      .font(.system(size: Metrics.body))
      .foregroundStyle(Palette.ink)
      .padding(.horizontal, 12)
      .padding(.vertical, 7.5)
      .background {
        if drawSurface {
          RoundedRectangle(cornerRadius: Metrics.radius)
            .fill(Palette.wisteriaSoft)
            .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line.opacity(0.55), lineWidth: 0.5))
        }
      }
  }
}

// MARK: - SendFlight Candidate Demos (MotionLab-only prototypes)

private enum SendFlightDemoMode {
  case ballisticA // Plan A: tactile recoil + velocity-stretched liquid wrap + landing cushion
  case mirrorOrbB // Plan B: 3-stage mirror of quote orb -> wisteria arrow bead -> bloom into bubble
}

private struct SendFlightDemoRun: Equatable {
  let id: UUID
  let mode: SendFlightDemoMode
  let text: String
  let startCenter: CGPoint
  let startSize: CGSize
  let targetFrame: CGRect
  let duration: Double
}

/// Demo A: Physical ballistic launch with composer recoil, velocity-stretched liquid bubble wrap,
/// subtle wisteria stardust trail, and cushioned top-overshoot landing halo.
private struct SendFlightDemoASpecimen: View {
  @State private var activeRun: SendFlightDemoRun?
  @State private var landed = false
  @State private var recoil = false
  @State private var recoilTask: Task<Void, Never>?
  @State private var inputFrame: CGRect = .zero
  @State private var targetFrame: CGRect = .zero

  private let sampleText = "走吧，把这段发出去看看物理弹射和轻撞停靠的手感"

  var body: some View {
    Specimen(
      title: "方案 A · 物理弹射 + 液态裹挟 + 轻撞停靠（0.42s）",
      note: "高频发消息文字全程清晰可读：发射瞬间输入框微沉反冲并闪出紫藤微光，消息带速度拉伸与 3 颗星尘微尘沿弧线上扬、气泡外壳液态包裹成形，抵达右上角轻冲压停并掠过定格光环。"
    ) {
      SendFlightDemoStage(
        spaceName: "sendDemoA",
        sampleText: sampleText,
        buttonTitle: "发射方案 A",
        buttonId: "motionLab.sendDemoA",
        activeRun: activeRun,
        landed: landed,
        recoil: recoil,
        onInputFrame: { inputFrame = $0 },
        onTargetFrame: { targetFrame = $0 },
        onLaunch: triggerLaunch,
        onComplete: { runId in
          if activeRun?.id == runId { activeRun = nil }
        }
      )
    }
    .onDisappear { recoilTask?.cancel() }
  }

  private func triggerLaunch() {
    guard targetFrame.width > 0, inputFrame.width > 0 else { return }
    landed = true
    recoilTask?.cancel()
    withAnimation(.easeOut(duration: 0.07)) { recoil = true }
    recoilTask = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(72))
      guard !Task.isCancelled else { return }
      withAnimation(.spring(response: 0.28, dampingFraction: 0.56)) { recoil = false }
    }
    let startCenter = CGPoint(
      x: inputFrame.minX + min(targetFrame.width * 0.48, inputFrame.width * 0.45),
      y: inputFrame.midY
    )
    activeRun = SendFlightDemoRun(
      id: UUID(),
      mode: .ballisticA,
      text: sampleText,
      startCenter: startCenter,
      startSize: CGSize(width: min(inputFrame.width, targetFrame.width), height: 24),
      targetFrame: targetFrame,
      duration: 0.42 * max(Motion.slow, 0.01)
    )
  }
}

/// Demo B: 3-stage mirror counterpart to the quote orb flight:
/// 1) Condense text in composer into a wisteria upward-arrow bead with launch recoil + pluck ring
/// 2) High-momentum arc dive upward with stardust trail
/// 3) Impact squash & bloom halo at the transcript landing slot, expanding horizontally into the bubble.
private struct SendFlightDemoBSpecimen: View {
  @State private var activeRun: SendFlightDemoRun?
  @State private var landed = false
  @State private var recoil = false
  @State private var recoilTask: Task<Void, Never>?
  @State private var inputFrame: CGRect = .zero
  @State private var targetFrame: CGRect = .zero

  private let sampleText = "试试镜像三段式：先凝成紫藤箭羽光珠冲上去，再绽放成气泡"

  var body: some View {
    Specimen(
      title: "方案 B · 镜像三段式「紫藤箭羽光珠」（0.54s）",
      note: "与「引用」形成一收一放的镜像对称：输入框先下压蓄力，文字原地收束成带白色向上箭羽的紫藤光珠，拖着星尘疾射到右上落点，触碰瞬间荡开光环并哗地绽放成完整消息气泡。"
    ) {
      SendFlightDemoStage(
        spaceName: "sendDemoB",
        sampleText: sampleText,
        buttonTitle: "发射方案 B",
        buttonId: "motionLab.sendDemoB",
        activeRun: activeRun,
        landed: landed,
        recoil: recoil,
        onInputFrame: { inputFrame = $0 },
        onTargetFrame: { targetFrame = $0 },
        onLaunch: triggerLaunch,
        onComplete: { runId in
          if activeRun?.id == runId { activeRun = nil }
        }
      )
    }
    .onDisappear { recoilTask?.cancel() }
  }

  private func triggerLaunch() {
    guard targetFrame.width > 0, inputFrame.width > 0 else { return }
    landed = true
    recoilTask?.cancel()
    withAnimation(.easeOut(duration: 0.085)) { recoil = true }
    recoilTask = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(90))
      guard !Task.isCancelled else { return }
      withAnimation(.spring(response: 0.30, dampingFraction: 0.50)) { recoil = false }
    }
    let startCenter = CGPoint(
      x: inputFrame.minX + min(targetFrame.width * 0.46, inputFrame.width * 0.45),
      y: inputFrame.midY
    )
    activeRun = SendFlightDemoRun(
      id: UUID(),
      mode: .mirrorOrbB,
      text: sampleText,
      startCenter: startCenter,
      startSize: CGSize(width: min(inputFrame.width * 0.78, 250), height: 24),
      targetFrame: targetFrame,
      duration: 0.54 * max(Motion.slow, 0.01)
    )
  }
}

private struct SendFlightDemoStage: View {
  let spaceName: String
  let sampleText: String
  let buttonTitle: String
  let buttonId: String
  let activeRun: SendFlightDemoRun?
  let landed: Bool
  let recoil: Bool
  let onInputFrame: (CGRect) -> Void
  let onTargetFrame: (CGRect) -> Void
  let onLaunch: () -> Void
  let onComplete: (UUID) -> Void

  private var isFlying: Bool { activeRun != nil }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      // Upper transcript landing slot with generous vertical runway (~132pt) so arc & trail read clearly
      HStack {
        Spacer(minLength: 48)
        demoBubble(drawSurface: true)
          .opacity(landed && !isFlying ? 1 : 0)
          .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(spaceName)) } action: { rect in
            if rect.width > 0, rect.height > 0 { onTargetFrame(rect) }
          }
      }
      .frame(height: 132, alignment: .top)

      // Simulated composer bar with real physical recoil & subtle wisteria border flash
      HStack(spacing: 10) {
        Text(isFlying ? "" : sampleText)
          .font(.system(size: Metrics.body))
          .tracking(Metrics.bodyTracking)
          .foregroundStyle(Palette.ink2)
          .lineLimit(1)
          .truncationMode(.tail)
          .frame(maxWidth: .infinity, alignment: .leading)
          .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(spaceName)) } action: { rect in
            if rect.width > 0, rect.height > 0 { onInputFrame(rect) }
          }

        Button(buttonTitle, action: onLaunch)
          .buttonStyle(PrimaryButton())
          .accessibilityIdentifier(buttonId)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .background(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .fill(Palette.surface)
          .shadow(color: Palette.shadow.opacity(0.07), radius: 3, y: 1)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .strokeBorder(
            recoil ? Palette.wisteria.opacity(0.55) : Palette.line2,
            lineWidth: recoil ? 1 : 0.5
          )
      )
      .scaleEffect(x: recoil ? 1.007 : 1.0, y: recoil ? 0.988 : 1.0, anchor: .bottom)
      .offset(y: recoil ? 2.5 : 0)
    }
    .padding(14)
    .frame(maxWidth: 500)
    .background(Palette.paper, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(Palette.line, lineWidth: 0.5)
    )
    .coordinateSpace(name: spaceName)
    .overlay(alignment: .topLeading) {
      if let run = activeRun {
        SendFlightDemoOverlay(
          run: run,
          textSnapshot: renderTextSnapshot(for: run),
          sourceSnapshot: renderSourceSnapshot(for: run),
          arrowEmblem: run.mode == .mirrorOrbB ? renderArrowEmblem() : nil,
          onComplete: { onComplete(run.id) }
        )
        .allowsHitTesting(false)
        .id(run.id)
      }
    }
  }

  private func demoBubble(drawSurface: Bool) -> some View {
    Text(sampleText)
      .font(.system(size: Metrics.body))
      .tracking(Metrics.bodyTracking)
      .foregroundStyle(Palette.ink)
      .lineLimit(1)
      .padding(.horizontal, 12)
      .padding(.vertical, 7.5)
      .background {
        if drawSurface {
          RoundedRectangle(cornerRadius: Metrics.radius, style: .continuous)
            .fill(Palette.wisteriaSoft)
            .overlay(
              RoundedRectangle(cornerRadius: Metrics.radius, style: .continuous)
                .strokeBorder(Palette.line.opacity(0.55), lineWidth: 0.5)
            )
        }
      }
  }

  private func renderTextSnapshot(for run: SendFlightDemoRun) -> CGImage? {
    let scale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
    let content = demoBubble(drawSurface: false)
      .frame(width: run.targetFrame.width, height: run.targetFrame.height, alignment: .trailing)
    let renderer = ImageRenderer(content: content)
    renderer.scale = scale
    return renderer.cgImage
  }

  private func renderSourceSnapshot(for run: SendFlightDemoRun) -> CGImage? {
    let scale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
    let content = Text(run.text)
      .font(.system(size: Metrics.body))
      .tracking(Metrics.bodyTracking)
      .foregroundStyle(Palette.ink2)
      .lineLimit(1)
      .truncationMode(.tail)
      .padding(.horizontal, 6)
      .frame(width: run.startSize.width, height: run.startSize.height, alignment: .leading)
    let renderer = ImageRenderer(content: content)
    renderer.scale = scale
    return renderer.cgImage
  }

  private func renderArrowEmblem() -> CGImage? {
    let scale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
    let emblem = ZStack {
      Circle()
        .fill(
          RadialGradient(
            colors: [Color.white.opacity(0.45), Color.white.opacity(0)],
            center: UnitPoint(x: 0.30, y: 0.24),
            startRadius: 0.5,
            endRadius: 11
          )
        )
      Image(systemName: "arrow.up")
        .font(.system(size: 10, weight: .bold))
        .foregroundStyle(Color.white.opacity(0.96))
        .shadow(color: Color.black.opacity(0.14), radius: 1, y: 0.5)
    }
    .frame(width: 24, height: 24)
    let renderer = ImageRenderer(content: emblem)
    renderer.scale = scale
    return renderer.cgImage
  }
}

private struct SendFlightDemoOverlay: NSViewRepresentable {
  let run: SendFlightDemoRun
  let textSnapshot: CGImage?
  let sourceSnapshot: CGImage?
  let arrowEmblem: CGImage?
  let onComplete: @MainActor () -> Void

  func makeNSView(context: Context) -> FlippedHostView {
    let view = FlippedHostView()
    view.wantsLayer = true
    view.layer?.masksToBounds = false
    return view
  }

  func updateNSView(_ nsView: FlippedHostView, context: Context) {
    guard !context.coordinator.started else { return }
    context.coordinator.started = true
    context.coordinator.start(
      in: nsView,
      run: run,
      textSnapshot: textSnapshot,
      sourceSnapshot: sourceSnapshot,
      arrowEmblem: arrowEmblem,
      onComplete: onComplete
    )
  }

  func makeCoordinator() -> Coordinator { Coordinator() }

  final class FlippedHostView: NSView {
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
  }

  @MainActor final class Coordinator {
    var started = false

    private static func blendedColor(_ a: NSColor, _ b: NSColor, t: CGFloat) -> CGColor {
      let c1 = a.usingColorSpace(.sRGB) ?? a
      let c2 = b.usingColorSpace(.sRGB) ?? b
      let clamped = min(max(t, 0), 1)
      let r = c1.redComponent + (c2.redComponent - c1.redComponent) * clamped
      let g = c1.greenComponent + (c2.greenComponent - c1.greenComponent) * clamped
      let bl = c1.blueComponent + (c2.blueComponent - c1.blueComponent) * clamped
      let al = c1.alphaComponent + (c2.alphaComponent - c1.alphaComponent) * clamped
      return NSColor(srgbRed: r, green: g, blue: bl, alpha: al).cgColor
    }

    func start(
      in host: NSView,
      run: SendFlightDemoRun,
      textSnapshot: CGImage?,
      sourceSnapshot: CGImage?,
      arrowEmblem: CGImage?,
      onComplete: @escaping @MainActor () -> Void
    ) {
      guard let root = host.layer else {
        onComplete()
        return
      }
      switch run.mode {
      case .ballisticA:
        runBallisticA(in: root, run: run, textSnapshot: textSnapshot, onComplete: onComplete)
      case .mirrorOrbB:
        runMirrorOrbB(
          in: root,
          run: run,
          textSnapshot: textSnapshot,
          sourceSnapshot: sourceSnapshot,
          arrowEmblem: arrowEmblem,
          onComplete: onComplete
        )
      }
    }

    // MARK: Plan A - Tactile ballistic launch + velocity stretch + liquid wrap + cushioned landing
    private func runBallisticA(
      in root: CALayer,
      run: SendFlightDemoRun,
      textSnapshot: CGImage?,
      onComplete: @escaping @MainActor () -> Void
    ) {
      let backingScale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
      let end = CGPoint(x: run.targetFrame.midX, y: run.targetFrame.midY)
      let start = run.startCenter
      let size = run.targetFrame.size

      // 1) Launch flash halo at composer departure point
      let launchHalo = CALayer()
      launchHalo.position = start
      launchHalo.bounds = CGRect(x: 0, y: 0, width: min(size.width * 0.6, 180), height: 22)
      launchHalo.cornerRadius = 11
      launchHalo.cornerCurve = .continuous
      launchHalo.borderWidth = 1.2
      launchHalo.borderColor = NSColor(Palette.wisteria).withAlphaComponent(0.45).cgColor
      launchHalo.backgroundColor = NSColor(Palette.wisteriaSoft).withAlphaComponent(0.28).cgColor
      launchHalo.opacity = 0
      root.addSublayer(launchHalo)

      // 2) Landing cushion halo around destination bubble
      let landingHalo = CALayer()
      landingHalo.position = end
      landingHalo.bounds = CGRect(origin: .zero, size: size)
      landingHalo.cornerRadius = Metrics.radius
      landingHalo.cornerCurve = .continuous
      landingHalo.borderWidth = 1.3
      landingHalo.borderColor = NSColor(Palette.wisteria).withAlphaComponent(0.50).cgColor
      landingHalo.opacity = 0
      root.addSublayer(landingHalo)

      // 3) 3 subtle trailing wisteria stardust motes
      let trailSpecs: [(size: CGFloat, lag: Int, maxAlpha: Double)] = [
        (7.0, 2, 0.42),
        (5.0, 4, 0.26),
        (3.5, 6, 0.14),
      ]
      let trailLayers: [CALayer] = trailSpecs.map { spec in
        let mote = CALayer()
        mote.bounds = CGRect(x: 0, y: 0, width: spec.size, height: spec.size)
        mote.cornerRadius = spec.size * 0.5
        mote.backgroundColor = NSColor(Palette.petal).cgColor
        mote.opacity = 0
        root.addSublayer(mote)
        return mote
      }

      // 4) Flying message container
      let container = CALayer()
      container.bounds = CGRect(origin: .zero, size: size)
      container.position = end
      container.masksToBounds = false
      root.addSublayer(container)

      // 5) Liquid bubble shell wrapping around the text mid-flight
      let shell = CALayer()
      shell.position = CGPoint(x: size.width * 0.5, y: size.height * 0.5)
      shell.bounds = CGRect(origin: .zero, size: size)
      shell.cornerRadius = Metrics.radius
      shell.cornerCurve = .continuous
      shell.backgroundColor = NSColor(Palette.wisteriaSoft).cgColor
      shell.borderColor = NSColor(Palette.line).withAlphaComponent(0.55).cgColor
      shell.borderWidth = 0.5
      shell.shadowColor = NSColor(Palette.wisteriaInk).withAlphaComponent(0.40).cgColor
      shell.shadowRadius = 13
      shell.shadowOffset = CGSize(width: 0, height: 5)
      shell.shadowOpacity = 0
      shell.shadowPath = CGPath(roundedRect: shell.bounds, cornerWidth: Metrics.radius, cornerHeight: Metrics.radius, transform: nil)
      container.addSublayer(shell)

      // 6) Crisp pre-rasterized text layer
      let contentLayer = CALayer()
      contentLayer.frame = CGRect(origin: .zero, size: size)
      contentLayer.contents = textSnapshot
      contentLayer.contentsGravity = .resizeAspect
      contentLayer.contentsScale = backingScale
      container.addSublayer(contentLayer)

      let steps = 60
      var keyTimes: [NSNumber] = []
      var positions: [NSValue] = []
      var rawPoints: [CGPoint] = []
      var scaleXs: [NSNumber] = []
      var scaleYs: [NSNumber] = []
      var rotations: [NSNumber] = []
      var shellOpacities: [NSNumber] = []
      var shellScaleXs: [NSNumber] = []
      var shellScaleYs: [NSNumber] = []
      var shadows: [NSNumber] = []
      var launchBounds: [NSValue] = []
      var launchAlphas: [NSNumber] = []
      var landBounds: [NSValue] = []
      var landAlphas: [NSNumber] = []
      var trailStrengths: [Double] = []

      let lerp: (Double, Double, Double) -> Double = { a, b, t in a + (b - a) * t }

      for i in 0...steps {
        let p = Double(i) / Double(steps)
        keyTimes.append(NSNumber(value: p))

        // Trajectory: brisk ballistic launch -> high arc -> slight upward overshoot (-4pt) -> cushioned settle
        let xProg = Easing.easeOutQuint.evaluate(min(1, p * 1.10))
        let yProg = Easing.easeOutCubic.evaluate(min(1, p * 1.18))
        let midArc = -sin(.pi * min(1, p / 0.80)) * 22.0
        let settleOvershoot: Double = p > 0.72
          ? -sin(.pi * min(1, (p - 0.72) / 0.28)) * 4.0
          : 0
        let x = lerp(start.x, end.x, xProg)
        let y = lerp(start.y, end.y, yProg) + midArc + settleOvershoot
        rawPoints.append(CGPoint(x: x, y: y))
        positions.append(NSValue(point: NSPoint(x: x, y: y)))

        // Velocity stretch on liftoff (0..0.55) -> cushioned squash settle on landing (0.72..1.0)
        let sx: Double
        let sy: Double
        let rot: Double
        if p < 0.72 {
          let u = p / 0.72
          let stretch = sin(.pi * u)
          sx = 1.0 - 0.045 * stretch
          sy = 1.0 + 0.065 * stretch
          rot = -0.028 * sin(.pi * u)
        } else {
          let w = (p - 0.72) / 0.28
          let cushion = sin(.pi * w)
          sx = 1.0 + 0.026 * cushion
          sy = 1.0 - 0.036 * cushion
          rot = 0
        }
        scaleXs.append(NSNumber(value: sx))
        scaleYs.append(NSNumber(value: sy))
        rotations.append(NSNumber(value: rot))

        // Liquid bubble shell blooms around text between p = 0.06..0.68
        let sPhase = min(max((p - 0.06) / 0.60, 0), 1)
        shellOpacities.append(NSNumber(value: Easing.easeOutCubic.evaluate(sPhase)))
        let wrap = Easing.bumpy(overshoot: 1.035).evaluate(sPhase)
        shellScaleXs.append(NSNumber(value: lerp(0.70, 1.0, wrap)))
        shellScaleYs.append(NSNumber(value: lerp(0.82, 1.0, Easing.easeOutCubic.evaluate(sPhase))))
        shadows.append(NSNumber(value: sin(.pi * min(1, p / 0.88)) * 0.24))

        // Launch halo (0..0.34)
        let lh = min(max(p / 0.34, 0), 1)
        let lhE = Easing.easeOutCubic.evaluate(lh)
        let lw = min(size.width * 0.6, 180) + 28 * lhE
        let lheight = 22 + 12 * lhE
        launchBounds.append(NSValue(rect: CGRect(x: 0, y: 0, width: lw, height: lheight)))
        launchAlphas.append(NSNumber(value: lh > 0 && lh < 1 ? (1.0 - lhE) * 0.80 : 0))

        // Landing cushion halo (0.72..1.0)
        let rh = p > 0.72 ? min(max((p - 0.72) / 0.28, 0), 1) : 0
        let rhE = Easing.easeOutQuint.evaluate(rh)
        landBounds.append(NSValue(rect: CGRect(x: 0, y: 0, width: size.width + 18 * rhE, height: size.height + 12 * rhE)))
        landAlphas.append(NSNumber(value: rh > 0 && rh < 1 ? (1.0 - rhE) * 0.75 : 0))

        // Subtle comet motes during ascending middle
        let tPhase = p > 0.06 && p < 0.74 ? sin(.pi * (p - 0.06) / 0.68) : 0
        trailStrengths.append(tPhase)
      }

      let dur = run.duration
      CATransaction.begin()
      CATransaction.setCompletionBlock { [weak container, weak launchHalo, weak landingHalo] in
        container?.removeFromSuperlayer()
        launchHalo?.removeFromSuperlayer()
        landingHalo?.removeFromSuperlayer()
        for mote in trailLayers { mote.removeFromSuperlayer() }
        Task { @MainActor in onComplete() }
      }

      func kf(_ keyPath: String, _ values: [Any], hold: Bool = false) -> CAKeyframeAnimation {
        let a = CAKeyframeAnimation(keyPath: keyPath)
        a.values = values
        a.keyTimes = keyTimes
        a.duration = dur
        if hold {
          a.fillMode = .forwards
          a.isRemovedOnCompletion = false
        }
        return a
      }

      launchHalo.add(kf("bounds", launchBounds), forKey: "a.lhBounds")
      launchHalo.add(kf("opacity", launchAlphas, hold: true), forKey: "a.lhAlpha")

      landingHalo.add(kf("bounds", landBounds), forKey: "a.rhBounds")
      landingHalo.add(kf("opacity", landAlphas, hold: true), forKey: "a.rhAlpha")

      for (idx, mote) in trailLayers.enumerated() {
        let spec = trailSpecs[idx]
        var pts: [NSValue] = []
        var alphas: [NSNumber] = []
        for i in 0...steps {
          let pt = rawPoints[max(0, i - spec.lag)]
          pts.append(NSValue(point: NSPoint(x: pt.x - size.width * 0.24, y: pt.y + 4)))
          alphas.append(NSNumber(value: trailStrengths[i] * spec.maxAlpha))
        }
        mote.add(kf("position", pts), forKey: "a.motePos.\(idx)")
        mote.add(kf("opacity", alphas, hold: true), forKey: "a.moteAlpha.\(idx)")
      }

      container.add(kf("position", positions), forKey: "a.pos")
      container.add(kf("transform.scale.x", scaleXs), forKey: "a.sx")
      container.add(kf("transform.scale.y", scaleYs), forKey: "a.sy")
      container.add(kf("transform.rotation.z", rotations), forKey: "a.rot")

      shell.add(kf("opacity", shellOpacities, hold: true), forKey: "a.shellOpacity")
      shell.add(kf("transform.scale.x", shellScaleXs), forKey: "a.shellSx")
      shell.add(kf("transform.scale.y", shellScaleYs), forKey: "a.shellSy")
      shell.add(kf("shadowOpacity", shadows), forKey: "a.shadow")

      CATransaction.commit()
    }

    // MARK: Plan B - 3-stage mirror of quote orb: condense -> upward arrow wisteria orb -> bloom into bubble
    private func runMirrorOrbB(
      in root: CALayer,
      run: SendFlightDemoRun,
      textSnapshot: CGImage?,
      sourceSnapshot: CGImage?,
      arrowEmblem: CGImage?,
      onComplete: @escaping @MainActor () -> Void
    ) {
      let backingScale = NSApp?.keyWindow?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
      let start = run.startCenter
      let end = CGPoint(x: run.targetFrame.midX, y: run.targetFrame.midY)
      let startSize = run.startSize
      let targetSize = run.targetFrame.size
      let dotSize: CGFloat = 22

      // A) Launch pluck ring at composer
      let launchRing = CALayer()
      launchRing.position = start
      launchRing.bounds = CGRect(origin: .zero, size: startSize)
      launchRing.cornerRadius = 8
      launchRing.cornerCurve = .continuous
      launchRing.borderWidth = 1.25
      launchRing.borderColor = NSColor(Palette.wisteria).withAlphaComponent(0.55).cgColor
      launchRing.backgroundColor = NSColor(Palette.wisteriaSoft).withAlphaComponent(0.32).cgColor
      launchRing.opacity = 0
      root.addSublayer(launchRing)

      // B) Bloom impact ring at destination bubble
      let bloomRing = CALayer()
      bloomRing.position = end
      bloomRing.bounds = CGRect(x: 0, y: 0, width: 24, height: 14)
      bloomRing.cornerRadius = 7
      bloomRing.cornerCurve = .continuous
      bloomRing.borderWidth = 1.4
      bloomRing.borderColor = NSColor(Palette.wisteria).withAlphaComponent(0.55).cgColor
      bloomRing.backgroundColor = NSColor(Palette.wisteriaSoft).withAlphaComponent(0.28).cgColor
      bloomRing.opacity = 0
      root.addSublayer(bloomRing)

      // C) 3 trailing wisteria stardust motes
      let trailSpecs: [(size: CGFloat, lag: Int, maxAlpha: Double)] = [
        (8.0, 2, 0.46),
        (5.5, 4, 0.28),
        (3.5, 6, 0.16),
      ]
      let trailLayers: [CALayer] = trailSpecs.map { spec in
        let mote = CALayer()
        mote.bounds = CGRect(x: 0, y: 0, width: spec.size, height: spec.size)
        mote.cornerRadius = spec.size * 0.5
        mote.backgroundColor = NSColor(Palette.petal).cgColor
        mote.opacity = 0
        root.addSublayer(mote)
        return mote
      }

      // 1) Container layer
      let container = CALayer()
      container.bounds = .zero
      container.position = end
      container.opacity = 0
      container.masksToBounds = false
      container.shadowColor = NSColor(Palette.wisteriaInk).withAlphaComponent(0.45).cgColor
      container.shadowRadius = 11
      container.shadowOffset = CGSize(width: 0, height: 5)
      container.shadowOpacity = 0
      root.addSublayer(container)

      // 2) Morphing shell layer
      let shell = CALayer()
      shell.position = .zero
      shell.bounds = CGRect(origin: .zero, size: targetSize)
      shell.cornerRadius = Metrics.radius
      shell.cornerCurve = .continuous
      shell.borderColor = NSColor.white.withAlphaComponent(0.42).cgColor
      shell.borderWidth = 0
      shell.masksToBounds = true
      container.addSublayer(shell)

      // 3) Source text layer (condenses in Stage 1)
      let sourceLayer = CALayer()
      sourceLayer.bounds = CGRect(origin: .zero, size: startSize)
      sourceLayer.position = CGPoint(x: targetSize.width * 0.5, y: targetSize.height * 0.5)
      sourceLayer.contents = sourceSnapshot
      sourceLayer.contentsGravity = .center
      sourceLayer.contentsScale = backingScale
      sourceLayer.opacity = 0
      shell.addSublayer(sourceLayer)

      // 4) Custom white upward-arrow emblem inside the flying wisteria orb
      let emblemLayer = CALayer()
      emblemLayer.bounds = CGRect(x: 0, y: 0, width: 24, height: 24)
      emblemLayer.position = CGPoint(x: targetSize.width * 0.5, y: targetSize.height * 0.5)
      emblemLayer.contents = arrowEmblem
      emblemLayer.contentsGravity = .center
      emblemLayer.contentsScale = backingScale
      emblemLayer.opacity = 0
      shell.addSublayer(emblemLayer)

      // 5) Final bubble text layer (blooms in Stage 3)
      let bubbleTextLayer = CALayer()
      bubbleTextLayer.bounds = CGRect(origin: .zero, size: targetSize)
      bubbleTextLayer.position = CGPoint(x: targetSize.width * 0.5, y: targetSize.height * 0.5)
      bubbleTextLayer.contents = textSnapshot
      bubbleTextLayer.contentsGravity = .center
      bubbleTextLayer.contentsScale = backingScale
      bubbleTextLayer.opacity = 0
      shell.addSublayer(bubbleTextLayer)

      let startSurface = NSColor(Palette.wisteriaSoft)
      let dotSurface = NSColor(Palette.wisteria)
      let endSurface = NSColor(Palette.wisteriaSoft)

      let steps = 64
      let t1 = 0.25
      let t2 = 0.68
      let lerp: (Double, Double, Double) -> Double = { a, b, t in a + (b - a) * t }

      var keyTimes: [NSNumber] = []
      var positions: [NSValue] = []
      var rawPoints: [CGPoint] = []
      var rotations: [NSNumber] = []
      var opacities: [NSNumber] = []
      var shadows: [NSNumber] = []
      var shellBounds: [NSValue] = []
      var shellCorners: [NSNumber] = []
      var shellColors: [CGColor] = []
      var shellBorders: [NSNumber] = []
      var childCenters: [NSValue] = []
      var sourceOpacities: [NSNumber] = []
      var sourceScales: [NSNumber] = []
      var emblemOpacities: [NSNumber] = []
      var emblemScales: [NSNumber] = []
      var textOpacities: [NSNumber] = []
      var launchRingBounds: [NSValue] = []
      var launchRingAlphas: [NSNumber] = []
      var bloomRingBounds: [NSValue] = []
      var bloomRingCorners: [NSNumber] = []
      var bloomRingAlphas: [NSNumber] = []
      var trailStrengths: [Double] = []

      for i in 0...steps {
        let p = Double(i) / Double(steps)
        keyTimes.append(NSNumber(value: p))

        let xProg: Double
        let yProg: Double
        let arcY: Double
        let w: Double
        let h: Double
        let cr: Double
        let rot: Double
        let dotMix: Double
        let srcAlpha: Double
        let embAlpha: Double
        let embScale: Double
        let txtAlpha: Double
        let trail: Double
        let shAlpha: Double

        if p < t1 {
          // Stage 1: brief downward press anticipation (0..0.28) then brisk upward condense into arrow orb
          let u = p / t1
          if u < 0.28 {
            let lu = u / 0.28
            let ease = Easing.easeOutCubic.evaluate(lu)
            w = startSize.width * (1.0 + 0.03 * ease)
            h = startSize.height * (1.0 - 0.12 * ease)
            cr = lerp(6.0, 9.0, ease)
            arcY = 3.5 * ease // Slight downward press before firing up
            rot = 0.02 * ease
            xProg = 0
            yProg = 0
            srcAlpha = 1.0 - 0.25 * ease
            dotMix = 0.20 * ease
            embAlpha = 0
            embScale = 0.45
            shAlpha = 0.22 * ease
          } else {
            let cu = (u - 0.28) / 0.72
            let condense = 0.35 * Easing.sineInOut.evaluate(cu) + 0.65 * Easing.easeInCubic.evaluate(cu)
            w = lerp(startSize.width * 1.03, dotSize, condense)
            h = lerp(startSize.height * 0.88, dotSize, condense)
            cr = lerp(9.0, dotSize * 0.5, condense)
            arcY = lerp(3.5, -8.0, Easing.easeOutCubic.evaluate(cu))
            rot = sin(.pi * cu) * 0.15
            let pre = 0.04 * Easing.easeInCubic.evaluate(cu)
            xProg = pre
            yProg = pre
            srcAlpha = max(0, 0.75 * (1.0 - Easing.easeOutCubic.evaluate(min(1, cu / 0.50))))
            dotMix = lerp(0.20, 1.0, Easing.easeOutCubic.evaluate(min(1, cu * 1.15)))
            let ep = max(0, (cu - 0.34) / 0.66)
            embAlpha = Easing.easeOutCubic.evaluate(ep)
            embScale = lerp(0.45, 1.0, Easing.bumpy(overshoot: 1.12).evaluate(ep))
            shAlpha = 0.24
          }
          txtAlpha = 0
          trail = 0
        } else if p < t2 {
          // Stage 2: High-momentum upward arc launch with teardrop stretch & stardust trail
          let v = (p - t1) / (t2 - t1)
          let xCurve = Easing.sineInOut.evaluate(v)
          let yCurve = 0.40 * Easing.sineInOut.evaluate(v) + 0.60 * Easing.easeOutCubic.evaluate(v)
          xProg = lerp(0.04, 0.99, xCurve)
          yProg = lerp(0.04, 1.00, yCurve)
          arcY = -((1.0 - v) * 8.0 + sin(.pi * v) * 16.0)

          let speed = sin(.pi * min(1, v * 0.88 + 0.12))
          w = dotSize * (1.0 - 0.12 * speed)
          h = dotSize * (1.0 + 0.18 * speed)
          cr = min(w, h) * 0.5
          rot = -sin(.pi * v) * 0.10
          dotMix = 1.0
          srcAlpha = 0
          embAlpha = 1.0
          embScale = 1.0
          txtAlpha = 0
          trail = sin(.pi * v)
          shAlpha = 0.24 + 0.08 * sin(.pi * v)
        } else {
          // Stage 3: Upward impact overshoot (-4.5pt) + squash -> energetic horizontal bloom into bubble
          let bw = (p - t2) / (1.0 - t2)
          xProg = lerp(0.99, 1.0, Easing.easeOutQuint.evaluate(min(1, bw * 2.5)))
          yProg = 1.0
          arcY = bw < 0.46 ? -sin(.pi * (bw / 0.46)) * 4.5 : 0
          rot = 0

          let squashEnd = 0.22
          if bw < squashEnd {
            let su = bw / squashEnd
            let se = Easing.easeOutCubic.evaluate(su)
            w = lerp(dotSize * 0.92, max(dotSize * 2.8, targetSize.width * 0.28), se)
            h = lerp(dotSize * 1.12, 16.0, se)
            cr = min(h * 0.5, Metrics.radius)
            dotMix = lerp(1.0, 0.72, se)
            embAlpha = 1.0 - se
            embScale = lerp(1.0, 0.55, se)
            txtAlpha = 0
            shAlpha = lerp(0.24, 0.08, se)
          } else {
            let bu = (bw - squashEnd) / (1.0 - squashEnd)
            let startW = max(dotSize * 2.8, targetSize.width * 0.28)
            let expW = Easing.bumpy(overshoot: 1.025).evaluate(bu)
            let expH = Easing.bumpy(overshoot: 1.04).evaluate(min(1, bu * 1.12))
            w = max(dotSize, lerp(startW, targetSize.width, expW))
            h = max(16.0, lerp(16.0, targetSize.height, expH))
            cr = lerp(8.0, Metrics.radius, Easing.easeOutCubic.evaluate(bu))
            dotMix = max(0, 0.72 * (1.0 - Easing.easeOutCubic.evaluate(min(1, bu / 0.55))))
            embAlpha = 0
            embScale = 0.55
            txtAlpha = Easing.easeOutCubic.evaluate(max(0, (bu - 0.14) / 0.52))
            shAlpha = 0.08 * (1.0 - Easing.easeOutCubic.evaluate(bu))
          }
          srcAlpha = 0
          trail = 0
        }

        let x = lerp(start.x, end.x, xProg)
        let y = lerp(start.y, end.y, yProg) + arcY
        rawPoints.append(CGPoint(x: x, y: y))
        positions.append(NSValue(point: NSPoint(x: x, y: y)))
        rotations.append(NSNumber(value: rot))

        let fadeIn = Easing.easeOutCubic.evaluate(min(1, p / 0.04))
        let fadeOut = p > 0.94 ? 1.0 - Easing.easeOutCubic.evaluate((p - 0.94) / 0.06) : 1.0
        opacities.append(NSNumber(value: fadeIn * fadeOut))
        shadows.append(NSNumber(value: shAlpha))

        shellBounds.append(NSValue(rect: CGRect(x: 0, y: 0, width: w, height: h)))
        shellCorners.append(NSNumber(value: cr))
        shellBorders.append(NSNumber(value: 0.9 * dotMix))
        childCenters.append(NSValue(point: NSPoint(x: w * 0.5, y: h * 0.5)))

        let baseColor = p >= t2 ? endSurface : startSurface
        shellColors.append(Self.blendedColor(baseColor, dotSurface, t: CGFloat(dotMix)))

        sourceOpacities.append(NSNumber(value: srcAlpha))
        sourceScales.append(NSNumber(value: 0.78 + 0.22 * srcAlpha))
        emblemOpacities.append(NSNumber(value: embAlpha))
        emblemScales.append(NSNumber(value: embScale))
        textOpacities.append(NSNumber(value: txtAlpha))
        trailStrengths.append(trail)

        let pr = min(max(p / 0.24, 0), 1)
        let prE = Easing.easeOutCubic.evaluate(pr)
        launchRingBounds.append(NSValue(rect: CGRect(x: 0, y: 0, width: startSize.width + 18 * prE, height: startSize.height + 10 * prE)))
        launchRingAlphas.append(NSNumber(value: pr > 0 && pr < 1 ? sin(.pi * min(1, pr * 1.15)) * (1.0 - prE) * 0.85 : 0))

        let ir = p >= t2 ? min(max((p - t2) / 0.28, 0), 1) : 0
        let irE = Easing.easeOutQuint.evaluate(ir)
        let bwRing = 24 + (targetSize.width * 0.80) * irE
        let bhRing = 14 + 28 * irE
        bloomRingBounds.append(NSValue(rect: CGRect(x: 0, y: 0, width: bwRing, height: bhRing)))
        bloomRingCorners.append(NSNumber(value: min(bhRing * 0.5, Metrics.radius + 2)))
        bloomRingAlphas.append(NSNumber(value: ir > 0 && ir < 1 ? (1.0 - irE) * 0.85 : 0))
      }

      let dur = run.duration
      CATransaction.begin()
      CATransaction.setCompletionBlock { [weak container, weak launchRing, weak bloomRing] in
        container?.removeFromSuperlayer()
        launchRing?.removeFromSuperlayer()
        bloomRing?.removeFromSuperlayer()
        for mote in trailLayers { mote.removeFromSuperlayer() }
        Task { @MainActor in onComplete() }
      }

      func kf(_ keyPath: String, _ values: [Any], hold: Bool = false) -> CAKeyframeAnimation {
        let a = CAKeyframeAnimation(keyPath: keyPath)
        a.values = values
        a.keyTimes = keyTimes
        a.duration = dur
        if hold {
          a.fillMode = .forwards
          a.isRemovedOnCompletion = false
        }
        return a
      }

      launchRing.add(kf("bounds", launchRingBounds), forKey: "b.lrBounds")
      launchRing.add(kf("opacity", launchRingAlphas, hold: true), forKey: "b.lrAlpha")

      bloomRing.add(kf("bounds", bloomRingBounds), forKey: "b.brBounds")
      bloomRing.add(kf("cornerRadius", bloomRingCorners), forKey: "b.brCorner")
      bloomRing.add(kf("opacity", bloomRingAlphas, hold: true), forKey: "b.brAlpha")

      for (idx, mote) in trailLayers.enumerated() {
        let spec = trailSpecs[idx]
        var pts: [NSValue] = []
        var alphas: [NSNumber] = []
        for i in 0...steps {
          let pt = rawPoints[max(0, i - spec.lag)]
          pts.append(NSValue(point: NSPoint(x: pt.x, y: pt.y)))
          alphas.append(NSNumber(value: trailStrengths[i] * spec.maxAlpha))
        }
        mote.add(kf("position", pts), forKey: "b.motePos.\(idx)")
        mote.add(kf("opacity", alphas, hold: true), forKey: "b.moteAlpha.\(idx)")
      }

      container.add(kf("position", positions), forKey: "b.pos")
      container.add(kf("transform.rotation.z", rotations), forKey: "b.rot")
      container.add(kf("opacity", opacities, hold: true), forKey: "b.alpha")
      container.add(kf("shadowOpacity", shadows), forKey: "b.shadow")

      shell.add(kf("bounds", shellBounds, hold: true), forKey: "b.bounds")
      shell.add(kf("cornerRadius", shellCorners, hold: true), forKey: "b.corner")
      shell.add(kf("backgroundColor", shellColors, hold: true), forKey: "b.bg")
      shell.add(kf("borderWidth", shellBorders, hold: true), forKey: "b.border")

      sourceLayer.add(kf("position", childCenters), forKey: "b.srcPos")
      sourceLayer.add(kf("opacity", sourceOpacities, hold: true), forKey: "b.srcAlpha")
      sourceLayer.add(kf("transform.scale", sourceScales), forKey: "b.srcScale")

      emblemLayer.add(kf("position", childCenters), forKey: "b.embPos")
      emblemLayer.add(kf("opacity", emblemOpacities, hold: true), forKey: "b.embAlpha")
      emblemLayer.add(kf("transform.scale", emblemScales), forKey: "b.embScale")

      bubbleTextLayer.add(kf("position", childCenters, hold: true), forKey: "b.txtPos")
      bubbleTextLayer.add(kf("opacity", textOpacities, hold: true), forKey: "b.txtAlpha")

      CATransaction.commit()
    }
  }
}
