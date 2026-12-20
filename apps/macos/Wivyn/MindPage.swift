import SwiftUI
import WivynKit

/// 心智: Wivyn's inner studio — four airy, high-density workspaces framed inside calm whitespace:
/// 脉络 (days, inline mood strand, concerns & explorations), 自画像 (narrative & typographic trait index),
/// 记忆 (slim index & serene reading dossier), and 修枝 (timeline & borderless change ledger).
struct MindPage: View {
  @Environment(Session.self) private var session
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var curtainTarget: Double = 0
  @State private var curtainFrom: Double = 0
  @State private var curtainTransitionStart = Date.distantPast
  @State private var curtainMounted = false
  @State private var peekBehindCurtain = false
  @State private var justAwakenedLine: String?
  @State private var wasSleeping = false

  private var isSleepingNow: Bool {
    session.mind.state == .sleeping || session.mind.triggeringSleep
  }

  private static let curtainDuration: Double = 0.95

  private func transitionCurtain(to next: Double, animated: Bool) {
    let now = Date()
    let current = curtainValue(at: now)
    curtainFrom = animated && !reduceMotion ? current : next
    curtainTarget = next
    curtainTransitionStart = animated && !reduceMotion ? now : .distantPast
    if next > 0.001 {
      curtainMounted = true
    } else if !animated || reduceMotion {
      curtainMounted = false
    } else {
      let expectedStart = curtainTransitionStart
      Task { @MainActor in
        try? await Task.sleep(for: .milliseconds(Int((Self.curtainDuration + 0.08) * 1000)))
        if curtainTarget <= 0.001, curtainTransitionStart == expectedStart {
          curtainMounted = false
        }
      }
    }
  }

  private func curtainValue(at date: Date) -> Double {
    guard curtainTransitionStart != .distantPast else { return curtainTarget }
    let elapsed = max(0, date.timeIntervalSince(curtainTransitionStart))
    let t = min(1, elapsed / Self.curtainDuration)
    let eased = t * t * (3 - 2 * t)
    return curtainFrom + (curtainTarget - curtainFrom) * eased
  }

  private var dreamFragments: [String] {
    func clip(_ raw: String) -> String {
      let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      let clause = clean.split(whereSeparator: { "，。！？；、".contains($0) }).first.map(String.init) ?? clean
      if clause.count <= 9 { return clause }
      return String(clause.prefix(8)) + "…"
    }
    var picks: [String] = []
    for concern in session.mind.openConcerns.prefix(2) {
      let short = clip(concern.summary)
      if !short.isEmpty && !picks.contains(short) { picks.append(short) }
    }
    if let felt = session.mind.days.first?.felt.first {
      let short = clip(felt)
      if !short.isEmpty && !picks.contains(short) { picks.append(short) }
    }
    let fallbacks = ["藤雾微光", "收拢白日", "留一盏灯"]
    for item in fallbacks where picks.count < 3 {
      if !picks.contains(item) { picks.append(item) }
    }
    return Array(picks.prefix(3))
  }

  var body: some View {
    @Bindable var mind = session.mind
    let showCurtain = isSleepingNow && !peekBehindCurtain

    VStack(spacing: 0) {
      VStack(spacing: 0) {
        HStack(spacing: 16) {
          MindFacetSwitcher(
            selection: $mind.facet,
            hasOpenConcerns: !mind.openConcerns.isEmpty,
            hasAlarms: !mind.alarms.isEmpty
          )
          Spacer(minLength: 16)
          MindStateLine()
        }
        .padding(.top, 16)
        .padding(.bottom, 12)

        Rectangle()
          .fill(Palette.lineSoft)
          .frame(height: 0.5)
      }
      .frame(maxWidth: MindLayout.maxWidth)
      .padding(.horizontal, MindLayout.outerPadding)
      .frame(maxWidth: .infinity)

      if let line = justAwakenedLine, !isSleepingNow {
        HStack(spacing: 10) {
          Circle()
            .fill(CircadianOptics.pearlBeacon)
            .frame(width: 5, height: 5)
          Text(Typeface.voice("“\(line)”", size: 12.5))
            .foregroundStyle(Palette.ink)
            .lineSpacing(3)
            .fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 8)
          Button("去聊聊") {
            justAwakenedLine = nil
            session.openWivynConversation()
          }
          .buttonStyle(.plain)
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)

          Button {
            withAnimation(Motion.leave) { justAwakenedLine = nil }
          } label: {
            Image(systemName: "xmark")
              .font(Typeface.ui(9, weight: .medium))
              .foregroundStyle(Palette.ink4)
          }
          .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Palette.wisteriaSoft.opacity(0.45), in: .rect(cornerRadius: 8))
        .frame(maxWidth: MindLayout.maxWidth)
        .padding(.horizontal, MindLayout.outerPadding)
        .padding(.top, 12)
        .frame(maxWidth: .infinity)
        .transition(.mist(blur: 5, scale: 0.99, y: -4))
      }

      ZStack {
        ZStack {
          switch mind.facet {
          case .thread: ThreadFacet()
          case .portrait: PortraitFacet()
          case .memory: MemoryFacet()
          case .prune: PruneFacet()
          }
        }
        .id(mind.facet)
        .transition(.asymmetric(insertion: .mist(blur: 4, scale: 0.995), removal: .opacity.animation(Motion.leave)))
        .frame(maxWidth: .infinity, maxHeight: .infinity)

        if curtainMounted {
          let darkFlag: Float = colorScheme == .dark ? 1 : 0
          TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: reduceMotion && curtainTransitionStart == .distantPast)) { timeline in
            let progress = curtainValue(at: timeline.date)
            let shaderTime = Float(timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 10_000))
            ZStack {
              Rectangle()
                .fill(Palette.pureWhite)
                .visualEffect { content, proxy in
                  content.colorEffect(
                    ShaderLibrary.sleepCurtain(
                      .float2(proxy.size),
                      .float(Float(progress)),
                      .float(shaderTime),
                      .float(darkFlag)
                    )
                  )
                }
                .allowsHitTesting(progress > 0.15)

              if progress > 0.05 {
                MindSleepVeilOverlay(
                  progress: progress,
                  time: timeline.date.timeIntervalSinceReferenceDate,
                  fragments: dreamFragments,
                  onPeek: {
                    peekBehindCurtain = true
                    transitionCurtain(to: 0, animated: true)
                  }
                )
              }
            }
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if isSleepingNow && peekBehindCurtain {
          VStack {
            Spacer()
            Button {
              peekBehindCurtain = false
              transitionCurtain(to: 1, animated: true)
            } label: {
              HStack(spacing: 6) {
                Image(systemName: "moon").font(Typeface.ui(10))
                Text("拉回梦境纱帘")
              }
              .font(Typeface.ui(Metrics.meta, weight: .medium))
              .foregroundStyle(Palette.wisteriaInk)
              .padding(.horizontal, 11)
              .frame(height: 26)
              .background(Palette.surface.opacity(0.92), in: .rect(cornerRadius: 8))
              .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.line2, lineWidth: 0.5))
              .shadow(color: Palette.shadow.opacity(0.14), radius: 10, y: 4)
            }
            .buttonStyle(Squish())
            .padding(.bottom, 16)
          }
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .animation(Motion.spring(0.32) ?? Motion.leave, value: mind.facet)
    .animation(Motion.spring(0.35) ?? Motion.leave, value: justAwakenedLine)
    .sheet(mind.form != nil, close: { mind.form = nil }) { MindForm() }
    .background { facetKeys }
    .onAppear {
      mind.load()
      session.acknowledgeWakeBeacon()
      wasSleeping = isSleepingNow
      transitionCurtain(to: showCurtain ? 1 : 0, animated: false)
    }
    .onChange(of: isSleepingNow) { oldVal, sleeping in
      if sleeping {
        wasSleeping = true
        peekBehindCurtain = false
        justAwakenedLine = nil
        transitionCurtain(to: 1, animated: true)
      } else {
        transitionCurtain(to: 0, animated: true)
        if oldVal || wasSleeping {
          wasSleeping = false
          WivynSoundEngine.shared.trigger(.wakeChime)
          if let line = session.presence {
            withAnimation(Motion.spring(0.45) ?? Motion.leave) {
              justAwakenedLine = line
            }
          }
        }
      }
    }
    .onChange(of: session.presence) { _, newLine in
      if !isSleepingNow, let newLine, justAwakenedLine == nil, wasSleeping {
        withAnimation(Motion.spring(0.45) ?? Motion.leave) {
          justAwakenedLine = newLine
        }
      }
    }
  }

  /// ⌘1–⌘4 switch facets; ⌘F focuses search in the current facet (or jumps to 记忆 from 自画像).
  private var facetKeys: some View {
    Group {
      ForEach(Array(MindStore.Facet.allCases.enumerated()), id: \.element) { index, facet in
        Button(facet.title) { session.mind.facet = facet }
          .keyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: .command)
          .opacity(0).accessibilityHidden(true)
      }
      Button("搜索心智") {
        if session.mind.facet == .portrait {
          session.mind.facet = .memory
        }
        session.mind.focusSearch()
      }
      .keyboardShortcut("f", modifiers: .command)
      .opacity(0).accessibilityHidden(true)
    }
  }
}
