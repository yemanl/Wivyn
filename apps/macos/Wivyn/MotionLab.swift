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

@MainActor private func sample(_ caption: String, @ViewBuilder control: () -> some View) -> some View {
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
      case .key: WivynIcon(.paperclip, size: 14.5, background: Palette.paper)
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
    Specimen(title: "锚点生长面板", note: "由 Core Animation Render Server 驱动：从触发按钮的锚点宽先高后展开，使用静态 shadowPath 与独立 GPU 合成，CPU 满载也能稳住 120fps；中途点关会从当前进度无缝倒回。") {
      Button { open.toggle() } label: {
        HStack(spacing: 5) {
          Text(picked)
          WivynIcon(.chevronsUpDown, size: 11, background: Palette.paper)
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
                  if model == picked { WivynIcon(.check, size: 12, color: Palette.wisteria, strokeWidth: 2.0, background: Palette.surface) }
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
          WivynIcon(
            copied ? .check : .copy,
            size: 14,
            color: copied ? Palette.moss : Palette.ink3,
            emphasized: copied,
            background: Palette.paper,
            trigger: copied
          )
          .frame(width: 28, height: 28)
          .contentShape(.rect)
        }
        .buttonStyle(Squish(small: true))
        .animation(Motion.hoverOut, value: copied)

        HStack(spacing: 8) {
          Button { count -= 1_300 } label: { WivynIcon(.minus, size: 14, background: Palette.paper) }.buttonStyle(KeyButton())
          Text(count.formatted()).font(.system(size: Metrics.ui).monospacedDigit()).foregroundStyle(Palette.ink)
            .contentTransition(.numericText(value: Double(count)))
            .frame(width: 60)
          Button { count += 1_300 } label: { WivynIcon(.plus, size: 14, background: Palette.paper) }.buttonStyle(KeyButton())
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
  @State private var recoil = false
  @State private var recoilTask: Task<Void, Never>?
  @State private var seq = 0
  @State private var targetFrame: CGRect = .zero

  private let sampleText = "凝成紫藤箭羽晶珠冲上去，再像花瓣一样绽放成气泡"

  var body: some View {
    Specimen(title: "镜像三段式收发飞行（SendFlight v3 & QuoteFlight）", note: "切到 ¼× 或 ⅒× 慢放试飞：发送向上凝成紫藤箭羽晶珠（↑）伴星尘丝带冲顶绽放，引用向下摘取紫藤引号晶珠（❝）俯冲砸进输入框回弹，首尾 1:1 零闪烁交接。") {
      VStack(alignment: .leading, spacing: 12) {
        HStack {
          Spacer(minLength: 48)
          sampleBubble(drawSurface: true)
            .opacity(landed && !coordinator.isFlying ? 1 : 0)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("flightLab")) } action: { rect in
              if rect.width > 0, rect.height > 0 { targetFrame = rect }
            }
        }
        .frame(height: 124, alignment: .top)

        HStack(spacing: 10) {
          Text(sampleText)
            .font(.system(size: Metrics.body))
            .tracking(Metrics.bodyTracking)
            .foregroundStyle(Palette.ink2)
            .lineLimit(1)
            .truncationMode(.tail)
            .opacity(coordinator.isFlying ? 0 : 1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("flightLab")) } action: { rect in
              if rect.width > 0, rect.height > 0 { coordinator.inputFrame = rect }
            }
          Button("试飞引用") {
            coordinator.launchQuote(text: sampleText, originRect: targetFrame)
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
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(recoil ? Palette.wisteria.opacity(0.55) : Palette.line2, lineWidth: recoil ? 1 : 0.5)
        )
        .scaleEffect(x: recoil ? 1.007 : 1.0, y: recoil ? 0.988 : 1.0, anchor: .bottom)
        .offset(y: recoil ? 2.5 : 0)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("flightLab")) } action: { rect in
          if rect.width > 0, rect.height > 0 { coordinator.composerFrame = rect }
        }
      }
      .padding(14)
      .frame(maxWidth: 480)
      .background(Palette.paper, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))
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
      .onChange(of: coordinator.composerLaunchNonce) { _, v in
        guard v > 0 else { return }
        triggerRecoil()
      }
      .onChange(of: coordinator.composerImpactNonce) { _, v in
        guard v > 0 else { return }
        triggerRecoil()
      }
      .onDisappear {
        recoilTask?.cancel()
        coordinator.cancel()
      }
    }
  }

  private func triggerRecoil() {
    recoilTask?.cancel()
    withAnimation(.easeOut(duration: 0.075)) { recoil = true }
    recoilTask = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(80))
      guard !Task.isCancelled else { return }
      withAnimation(.spring(response: 0.28, dampingFraction: 0.52)) { recoil = false }
    }
  }

  private func sampleBubble(drawSurface: Bool) -> some View {
    Text(sampleText)
      .font(.system(size: Metrics.body))
      .tracking(Metrics.bodyTracking)
      .foregroundStyle(Palette.ink)
      .padding(.horizontal, 12)
      .padding(.vertical, 7.5)
      .background {
        if drawSurface {
          RoundedRectangle(cornerRadius: Metrics.radius, style: .continuous)
            .fill(Palette.wisteriaSoft)
            .overlay(RoundedRectangle(cornerRadius: Metrics.radius, style: .continuous).strokeBorder(Palette.line.opacity(0.55), lineWidth: 0.5))
        }
      }
  }
}

