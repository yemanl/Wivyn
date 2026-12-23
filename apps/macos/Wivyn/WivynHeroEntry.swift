import AppKit
import SwiftUI
import WivynKit

/// Top personal-agent crown in the sidebar — Frameless Centered Gallery Lintel (无框居中画廊门楣).
/// Lets the 56pt `露珠星轨` companion, italic `Wivyn` wordmark, and single-line status/whisper breathe
/// directly on `Palette.canvas`, parted from Projects by a 0.5pt architectural hairline with a centered
/// static 24×1.5pt wisteria mark while Wivyn's personal main conversation is active.
struct WivynHeroEntry: View {
  @Environment(Session.self) private var session
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.sidebarInteractive) private var sidebarInteractive
  @FocusState private var focused: Bool
  @State private var hovered = false
  @State private var typedReply = ""
  @State private var showingReply = false
  @State private var pokeTurn = 0
  @State private var lastLineIndex = -1
  @State private var previewExpression: WivynPetExpression? =
    UserDefaults.standard.string(forKey: "petExpr").flatMap(WivynPetExpression.init(rawValue:))

  private static let defaultWhisper = "日常的事直接在这儿丢给我"
  private static let pokeLines = ["在呢。", "听着呢。", "嗯？怎么了。", "随时在。", "说吧，我在看。"]
  private static let sleepPokeLines = [
    "在整理记忆，有事可以直接说。",
    "休眠整理中，随时可发消息。",
    "低功耗整理中，消息会正常收到。",
  ]

  private var selected: Bool { session.isViewingPersonalConversation }
  private var working: Bool { session.isPersonalWorking }
  private var finished: Bool { session.isPersonalFinished }
  private var isSleeping: Bool { session.mind.state == .sleeping || session.mind.triggeringSleep }
  private var isDark: Bool { colorScheme == .dark }
  private var historicalPersonal: [ConversationMetadata] { session.personalConversations }

  private var subtitle: String {
    if showingReply { return typedReply }
    if isSleeping { return "睡着了 · 正在整理记忆" }
    if working { return "正在整理回复…" }
    if finished { return "刚留了新回复，等你来看" }
    if let presence = session.presence, !presence.isEmpty { return presence }
    return Self.defaultWhisper
  }

  private var previewGaze: CGPoint? {
    UserDefaults.standard.string(forKey: "snapshot") != nil ? CGPoint(x: 0.34, y: -0.08) : nil
  }

  private var titleInk: Color {
    if selected { return isDark ? Palette.thumb : Palette.ink }
    return hovered ? Palette.ink : Palette.ink2
  }

  private var whisperInk: Color {
    if showingReply { return isDark ? Palette.wisteria : Palette.wisteriaInk }
    if selected { return isDark ? Palette.inkBody : Palette.ink3 }
    return isDark ? (hovered ? Palette.ink2 : Palette.ink3) : (hovered ? Palette.ink3 : Palette.ink4)
  }

  var body: some View {
    VStack(spacing: 0) {
      VStack(spacing: 0) {
        WivynPetView(
          follow: 64,
          bounce: 30,
          size: 56,
          working: working,
          sleeping: isSleeping,
          active: sidebarInteractive,
          previewGaze: previewGaze,
          previewExpression: previewExpression,
          onPoke: pokePet
        )
        .opacity(selected || hovered ? 1.0 : 0.88)

        Text("Wivyn")
          .font(Typeface.italic(17.5))
          .tracking(0.35)
          .foregroundStyle(titleInk)
          .lineLimit(1)
          .overlay(alignment: .trailing) {
            if working || finished {
              SidebarWorkIndicator(open: !working, compact: true, baselineOffset: 0.5)
                .offset(x: working ? 26 : 16)
                .transition(.opacity)
            }
          }
          .padding(.top, 10)

        HStack(spacing: 2) {
          Text(subtitle)
            .font(Typeface.ui(Metrics.meta))
            .foregroundStyle(whisperInk)
            .multilineTextAlignment(.center)
            .lineLimit(1)
            .truncationMode(.tail)

          if showingReply {
            RoundedRectangle(cornerRadius: 0.75)
              .fill(Palette.wisteria)
              .frame(width: 1.5, height: 11)
              .transition(.opacity)
          }
        }
        .padding(.top, 4)
        .padding(.horizontal, 14)
      }
      .frame(maxWidth: .infinity)
      .padding(.top, 12)
      .padding(.bottom, 14)
      .modifier(Haze(radius: 10, active: !selected && sidebarInteractive, instant: false, onHoverChange: { hovered = $0 }))
      .overlay {
        if focused {
          RoundedRectangle(cornerRadius: 10, style: .continuous)
            .strokeBorder(Palette.wisteria.opacity(0.65), lineWidth: 1.5)
            .allowsHitTesting(false)
        }
      }
      .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
      .padding(.horizontal, Metrics.sidebarInset)
      .padding(.top, 2)
      .padding(.bottom, 2)
      .onTapGesture { session.openWivynConversation() }
      .focusable(sidebarInteractive)
      .focused($focused)
      .focusEffectDisabled()
      .onKeyPress(.return) { session.openWivynConversation(); return .handled }
      .onKeyPress(.space) { session.openWivynConversation(); return .handled }

      // Quiet 0.5pt architectural hairline parting the crown from Projects, with a static centered mark while active.
      ZStack {
        Rectangle()
          .fill(isDark ? Palette.line2 : Palette.line)
          .frame(height: 0.5)
        if selected {
          RoundedRectangle(cornerRadius: 0.75, style: .continuous)
            .fill(Palette.wisteria)
            .frame(width: 24, height: 1.5)
            .transition(.opacity)
        }
      }
      .padding(.horizontal, 16)
      .padding(.bottom, 13)
    }
    .contextMenu { contextMenuItems }
    .animation(Motion.reveal ?? Motion.leave, value: selected)
    .animation(Motion.hoverIn, value: hovered)
    .animation(Motion.hoverIn, value: showingReply)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("sidebar.wivyn")
    .accessibilityLabel("Wivyn 主会话")
    .accessibilityValue(subtitle)
    .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    .accessibilityAction { session.openWivynConversation() }
    .accessibilityAction(named: Text("戳一下 Wivyn")) { pokePet() }
  }

  @ViewBuilder
  private var contextMenuItems: some View {
    Button("戳一下") { pokePet() }
    Button("打开心智", systemImage: "camera.macro") { session.openMind() }
    Button("打开日程", systemImage: "calendar") { session.openSchedule() }
    if session.design {
      Button(isSleeping ? "叫醒 Wivyn" : "让 Wivyn 小睡") {
        session.mind.state = isSleeping ? .awake : .sleeping
      }
    } else if !isSleeping {
      Button("让 Wivyn 睡一觉", systemImage: "moon") {
        session.mind.sleepNow()
      }
    }
    if historicalPersonal.count > 1 {
      Divider()
      Menu("历史个人对话") {
        ForEach(historicalPersonal, id: \.conversationId) { item in
          Button {
            session.place = .conversation
            session.selection = item.conversationId
          } label: {
            let prefix = item.conversationId == session.selection ? "✓ " : ""
            Text("\(prefix)\(item.title) · \(RelativeTime.short(item.updatedAt))")
          }
        }
      }
    }
    Divider()
    Button("开启新个人对话", systemImage: "square.and.pencil") {
      session.newConversation(cwd: nil)
    }
  }

  private func pokePet() {
    session.openWivynConversation()
    pokeTurn &+= 1
    let mine = pokeTurn
    let lines = isSleeping ? Self.sleepPokeLines : Self.pokeLines
    let pool = lines.indices.filter { $0 != lastLineIndex }
    let chosen = pool.randomElement() ?? 0
    lastLineIndex = chosen
    let line = lines[chosen]
    typedReply = ""
    showingReply = true
    Task { @MainActor in
      for count in 1...line.count {
        try? await Task.sleep(for: .milliseconds(Int.random(in: 38...68)))
        guard mine == pokeTurn else { return }
        typedReply = String(line.prefix(count))
      }
      try? await Task.sleep(for: .milliseconds(1600))
      guard mine == pokeTurn else { return }
      withAnimation(Motion.leave) { showingReply = false }
    }
  }
}
