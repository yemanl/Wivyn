import AppKit
import SwiftUI
import WivynKit

/// The pages with nothing to read on them: a new conversation, the core coming up, the core gone. Each stands under
/// the wisteria (`Wisteria.swift`), and says in words what the vine only suggests.

/// A new conversation: a greeting for the hour, the composer, and the way back to where the owner last was.
struct StartPage: View {
  let conversation: Conversation
  let composerSpace: Namespace.ID
  var onComposerFrame: (CGRect) -> Void = { _ in }
  @Environment(Session.self) private var session
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var arrived = false
  @State private var spoke = false
  /// Her line as this page showed it: it stays while the page is open, though the core has it as seen by then.
  @State private var line: String?

  var body: some View {
    Below {
      VStack(spacing: 7) {
        Text(Self.greeting(Date()))
          .font(Typeface.display(22)).tracking(1).foregroundStyle(Palette.ink)
        // What she woke up wanting to say takes the place of the line about her; with nothing to say, the page is
        // as it always was. It is hers, so it speaks in the italic voice, and comes into focus after the greeting.
        if let line {
          Text(Typeface.voice(line, size: Metrics.body))
            .foregroundStyle(Palette.ink2)
            .multilineTextAlignment(.center).lineSpacing(4)
            .frame(maxWidth: 440).fixedSize(horizontal: false, vertical: true)
            .modifier(Mist(blur: spoke ? 0 : 6, scale: spoke ? 1 : 0.98, opacity: spoke ? 1 : 0))
            .accessibilityLabel("她醒来想说：" + line)
            .accessibilityIdentifier("start.presence")
        } else {
          Text("Wivyn 记得你们之前说过的事。").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
        }
      }
      .padding(.bottom, 22)
      .padding(.top, 18)
      .background { Veil().padding(.horizontal, -110).padding(.top, -24).padding(.bottom, -6) }
      .opacity(arrived ? 1 : 0)
      .offset(y: arrived || reduceMotion ? 0 : 6)
      Composer(conversation: conversation, roomy: true)
        .matchedGeometryEffect(id: "composer", in: composerSpace)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("conversation")) } action: { frame in
          if frame.width > 0, frame.height > 0 { onComposerFrame(frame) }
        }
        .frame(maxWidth: Metrics.column + Composer.bleed * 2).padding(.horizontal, 32 - Composer.bleed)
      if needsModelSetup {
        ModelSetupPrompt(misconfigured: session.readiness == .misconfigured).padding(.top, 12).opacity(arrived ? 1 : 0)
      }
      if let last { Resume(conversation: last).padding(.top, 12).opacity(arrived ? 1 : 0) }
    }
    .overlay(alignment: .bottom) {
      // The colophon: the name and what it promises, set like a printer's line at the foot of a page.
      Text("Wivyn — grows with you").font(Typeface.name(Metrics.meta, weight: .regular)).italic().tracking(0.4)
        .foregroundStyle(Palette.ink4).padding(.bottom, 14)
        .accessibilityHidden(true)
    }
    .onAppear {
      hearPresence()
      withAnimation(Motion.enter) { arrived = true }
      withAnimation((Motion.spring(0.6) ?? Motion.enter).delay(Motion.reduce ? 0 : 0.35 * Motion.slow)) { spoke = true }
    }
    // She can wake while the page is open; her line then comes in where the line about her was.
    .onChange(of: session.presence) { withAnimation(Motion.spring(0.6) ?? Motion.enter) { hearPresence() } }
  }

  private func hearPresence() {
    guard line == nil, let presence = session.presence else { return }
    line = presence
    session.presenceShown()
  }

  private var needsModelSetup: Bool {
    !session.design
      && (session.readiness == .notConfigured || session.readiness == .misconfigured)
      && session.composerNotice(for: session.selection) == nil
  }

  /// The conversation the owner was in last, other than this blank one.
  private var last: ConversationMetadata? {
    session.conversations.filter { !$0.archived && $0.conversationId != session.selection && !["Conversation", "新对话"].contains($0.title) }
      .max { $0.updatedAt < $1.updatedAt }
  }

  static func greeting(_ date: Date) -> String {
    switch Calendar.current.component(.hour, from: date) {
    case 5..<11: "早。今天从哪儿开始？"
    case 11..<14: "午安。手上在忙什么？"
    case 14..<18: "下午好。接着做点什么？"
    case 18..<23: "晚上好。今天还想做点什么？"
    default: "夜深了。想聊点什么？"
    }
  }
}

private struct ModelSetupPrompt: View {
  let misconfigured: Bool
  @Environment(Session.self) private var session
  @State private var hovered = false

  var body: some View {
    Button {
      session.openSettings(.models)
    } label: {
      HStack(spacing: 7) {
        Image(systemName: "sparkles").font(.system(size: 10, weight: .medium)).foregroundStyle(Palette.wisteria)
        Text(misconfigured ? "模型配置不完整，点这里检查设置" : "还没有配置模型，先添加一个服务商就能开始聊")
          .foregroundStyle(Palette.ink2)
        Text("配置模型").fontWeight(.medium).foregroundStyle(hovered ? Palette.wisteriaHover : Palette.wisteriaInk)
      }
      .font(.system(size: Metrics.label))
      .padding(.horizontal, 11)
      .frame(height: 28)
      .modifier(Haze())
      .background(Palette.paper.opacity(0.75), in: .rect(cornerRadius: 7))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
    .accessibilityLabel("配置模型")
    .accessibilityIdentifier("start.configureModel")
  }
}

private struct Resume: View {
  let conversation: ConversationMetadata
  @Environment(Session.self) private var session
  @State private var hovered = false

  var body: some View {
    Button {
      session.selection = conversation.conversationId
    } label: {
      HStack(spacing: 7) {
        Image(systemName: "arrow.uturn.backward").font(.system(size: 9.5, weight: .medium)).foregroundStyle(hovered ? Palette.wisteria : Palette.ink4)
        Text("接着聊").foregroundStyle(Palette.ink3)
        Text(conversation.title).foregroundStyle(Palette.ink2).lineLimit(1)
        Text(RelativeTime.short(conversation.updatedAt)).font(.system(size: Metrics.meta)).monospacedDigit().foregroundStyle(Palette.ink4)
      }
      .font(.system(size: Metrics.label))
      .padding(.horizontal, 10)
      .frame(height: 26)
      .modifier(Haze())
      .background(Palette.paper.opacity(0.7), in: .rect(cornerRadius: 7))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
    .frame(maxWidth: Metrics.column)
    .accessibilityLabel("接着聊：\(conversation.title)")
  }
}

/// The core is coming up. Usually this is gone before it can be read; past a few seconds it owns up to the wait.
struct StartingPage: View {
  @State private var slow = false

  var body: some View {
    Below {
      VStack(spacing: 8) {
      HStack(spacing: 6) {
        Bud()
        Text("正在启动核心").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink2)
      }
      Text("比平时久一些，还在等它应答。").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).opacity(slow ? 1 : 0)
    }
      .padding(.horizontal, 60).padding(.vertical, 26)
      .background { Veil() }
    }
    .task {
      try? await Task.sleep(for: .seconds(6))
      withAnimation(Motion.enter) { slow = true }
    }
  }
}

/// The core is gone. What happened, what is safe, the one thing to do, and the raw reason for whoever wants it.
struct FailedPage: View {
  let failure: Session.Failure
  @Environment(Session.self) private var session
  @State private var copied = false

  var body: some View {
    Below {
      VStack(spacing: 0) {
      Text(failure.lost ? "核心停下了" : "核心没能启动")
        .font(Typeface.display(22)).tracking(1).foregroundStyle(Palette.ink)
      Text(failure.lost ? "对话都存在本机，一条没丢。重新启动就能接着聊。" : "Wivyn 的核心是一个本机进程，这次没能起来。已有的对话都还在。")
        .font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink2)
        .padding(.top, 9)
      Text(failure.detail)
        .font(.system(size: Metrics.meta, design: .monospaced)).foregroundStyle(Palette.ink3)
        .lineLimit(3).multilineTextAlignment(.center).textSelection(.enabled)
        .padding(.horizontal, 10).padding(.vertical, 6)
        .background(Palette.well, in: .rect(cornerRadius: 7))
        .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.line, lineWidth: 0.5))
        .padding(.top, 16)
      HStack(spacing: 6) {
        Button("重新启动") { session.restart() }.buttonStyle(PrimaryButton()).keyboardShortcut(.defaultAction)
        Button(copied ? "已复制" : "复制详情") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(failure.detail, forType: .string)
          copied = true
        }
        .buttonStyle(QuietButton())
      }
      .padding(.top, 20)
    }
      .frame(maxWidth: 420)
      .padding(.horizontal, 70).padding(.vertical, 26)
      .background { Veil() }
    }
  }
}

/// Paper let back in behind words that stand on the wisteria, so they never compete with it.
private struct Veil: View {
  var body: some View {
    Ellipse().fill(EllipticalGradient(colors: [Palette.paper, Palette.paper.opacity(0.85), Palette.paper.opacity(0)], center: .center))
  }
}
