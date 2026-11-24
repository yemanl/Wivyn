import SwiftUI
import WivynKit

/// 心智: where the owner looks at her and tends her. Three facets of one mind — 脉络 (her days and what she carries),
/// 记忆 (what she remembers and where each memory came from) and 修枝 (every change to her mind, each one able to be
/// taken back). Quiet by rule: no figures anywhere on it, no meters, no graphs (docs/design/README.md#the-mind-page).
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
      HStack(spacing: 16) {
        Choice(options: MindStore.Facet.allCases, selection: $mind.facet, identifier: { "mind.facet.\($0.rawValue)" }) { Text($0.title) }
        Spacer(minLength: 16)
        MindStateLine()
      }
      .padding(.horizontal, 20)
      .padding(.top, 14)
      .padding(.bottom, 6)

      if let line = justAwakenedLine, !isSleepingNow {
        HStack(spacing: 10) {
          Circle()
            .fill(CircadianOptics.pearlBeacon)
            .frame(width: 5.5, height: 5.5)
          Text(Typeface.voice("“\(line)”", size: 12.5))
            .foregroundStyle(Palette.ink)
            .lineSpacing(3)
            .fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 8)
          Button("去聊聊") {
            justAwakenedLine = nil
            session.newConversation()
          }
          .buttonStyle(.plain)
          .font(.system(size: Metrics.label, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.horizontal, 8)
          .frame(height: 22)
          .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 6))

          Button {
            withAnimation(Motion.leave) { justAwakenedLine = nil }
          } label: {
            Image(systemName: "xmark")
              .font(Typeface.ui(9.5, weight: .medium))
              .foregroundStyle(Palette.ink4)
          }
          .buttonStyle(.plain)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(Palette.wisteriaSoft.opacity(0.55), in: .rect(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.wisteria.opacity(0.24), lineWidth: 0.5))
        .padding(.horizontal, 20)
        .padding(.top, 4)
        .padding(.bottom, 4)
        .transition(.mist(blur: 5, scale: 0.99, y: -4))
      }

      ZStack {
        ZStack {
          switch mind.facet {
          case .thread: ThreadFacet()
          case .memory: MemoryFacet()
          case .prune: PruneFacet()
          }
        }
        .id(mind.facet)
        // A facet comes into focus in place; it does not slide in from the side it was picked on.
        .transition(.asymmetric(insertion: .mist(blur: 6, scale: 0.99), removal: .opacity.animation(Motion.leave)))
        .frame(maxWidth: .infinity, maxHeight: .infinity)

        // Sleep curtain lives on its own overlay layer and is only mounted while sleeping/transitioning,
        // so native ScrollViews inside Thread/Memory/Prune are never rasterized offscreen.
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
              .background(Palette.surface.opacity(0.92), in: Capsule())
              .overlay(Capsule().strokeBorder(Palette.line2, lineWidth: 0.5))
              .shadow(color: Palette.shadow.opacity(0.14), radius: 10, y: 4)
            }
            .buttonStyle(Squish())
            .padding(.bottom, 16)
          }
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .animation(Motion.spring(0.34) ?? Motion.leave, value: mind.facet)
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

  /// ⌘1, ⌘2 and ⌘3 go to the facets.
  private var facetKeys: some View {
    ForEach(Array(MindStore.Facet.allCases.enumerated()), id: \.element) { index, facet in
      Button(facet.title) { session.mind.facet = facet }
        .keyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: .command)
        .opacity(0).accessibilityHidden(true)
    }
  }
}

/// How she is right now, in a few words at the top of the page: awake, asleep, or out on an exploration of her own;
/// and, when something was done to her mind that the owner must see, a mark that leads to it.
private struct MindStateLine: View {
  @Environment(Session.self) private var session

  var body: some View {
    let mind = session.mind
    HStack(spacing: 14) {
      if !mind.alarms.isEmpty {
        Button { session.mind.facet = .prune } label: {
          HStack(spacing: 5) {
            Image(systemName: "exclamationmark.shield").font(Typeface.ui(10.5, weight: .medium))
            Text("有异样")
          }
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.roseInk)
          .padding(.horizontal, 8).frame(height: 22)
          .background(Palette.roseSoft, in: .rect(cornerRadius: 6))
          .contentShape(.rect)
        }
        .buttonStyle(Squish())
        .help("去修枝里看")
        .transition(.mist(blur: 4, scale: 0.8))
      }
      if let error = mind.sleepError {
        Text(error)
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.roseInk)
          .lineLimit(1)
          .transition(.mist(blur: 4, scale: 0.9))
      }
      HStack(spacing: 7) {
        mark(mind.state).frame(width: 12)
        Text(words(mind)).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).lineLimit(1)
        if mind.state == .exploring, let live = mind.explorations.first(where: \.live) {
          Button("去看看") { session.openExploration(live.conversationId) }
            .buttonStyle(.plain)
            .font(.system(size: Metrics.label, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
        }
      }
      .id(mind.state)
      .transition(.asymmetric(insertion: .mist(blur: 4, y: 5), removal: .mist(blur: 4, y: -5)))
      if mind.state == .awake {
        Button {
          WivynSoundEngine.shared.trigger(.pulseTap)
          session.mind.sleepNow()
        } label: {
          HStack(spacing: 5) {
            Image(systemName: "moon").font(Typeface.ui(10, weight: .medium))
            Text("睡一觉")
          }
          .font(.system(size: Metrics.label, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.horizontal, 8).frame(height: 22)
          .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 6))
          .contentShape(.rect)
        }
        .buttonStyle(Squish())
        .disabled(mind.triggeringSleep)
        .accessibilityIdentifier("mind.sleepNow")
        .help("现在把最近的经历整理一遍")
        .transition(.mist(blur: 4, scale: 0.9))
      }
    }
    .animation(Motion.spring(0.3) ?? Motion.leave, value: mind.state)
    .animation(Motion.spring(0.26) ?? Motion.leave, value: mind.sleepError)
    .accessibilityElement(children: .contain)
  }

  @ViewBuilder private func mark(_ state: MindState) -> some View {
    switch state {
    case .awake: Circle().fill(Palette.petal).frame(width: 5, height: 5)
    case .sleeping: Image(systemName: "moon").font(Typeface.ui(10, weight: .medium)).foregroundStyle(Palette.fog).modifier(Breathing())
    case .exploring: Bud()
    }
  }

  private func words(_ mind: MindStore) -> String {
    switch mind.state {
    case .awake: "醒着 · " + (mind.lastSleepAt.map { MindWords.slept($0) + "睡过一觉" } ?? "还没睡过觉")
    case .sleeping: "睡着了 · 在把白天的事理一遍"
    case .exploring: "出门探索了" + (mind.explorations.first(where: \.live).map { " · " + $0.title } ?? "")
    }
  }
}

/// Calm dream core floating over the sleep curtain while Wivyn consolidates memories.
private struct MindSleepVeilOverlay: View {
  let progress: Double
  let time: Double
  let fragments: [String]
  let onPeek: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let t = time
    let frame = AgentParticleGeometry.batch(AgentParticleGeometry.field(at: t * 0.42, events: [], reduced: reduceMotion))

    ZStack {
      VStack(spacing: 14) {
        ZStack {
          ForEach(Array(fragments.enumerated()), id: \.offset) { idx, word in
            let angle = t * 0.24 + Double(idx) * (Double.pi * 2 / 3)
            let orbitX = cos(angle) * 168 * progress
            let orbitY = sin(angle) * 62 * progress
            let wordAlpha = (reduceMotion ? 0.65 : max(0, sin(t * 0.78 + Double(idx) * 2.1) * 0.40 + 0.52)) * progress
            Text(word)
              .font(Typeface.italic(12))
              .foregroundStyle(Color(nsColor: .oklch((0.92, 0.025, 290))).opacity(wordAlpha))
              .offset(x: orbitX, y: orbitY)
          }

          MoodParticleCanvas(frame: frame, dark: true, valence: 0.78, arousal: 0.14, side: 82)
            .scaleEffect(0.86 + 0.14 * progress)
        }
        .frame(height: 152)

        Text(Typeface.voice("把今天的碎片收进梦里…", size: 14))
          .foregroundStyle(Color(nsColor: .oklch((0.95, 0.018, 292))).opacity(0.92))

        Button("轻掀纱帘看看") {
          onPeek()
        }
        .buttonStyle(.plain)
        .font(Typeface.ui(Metrics.meta))
        .foregroundStyle(Color(nsColor: .oklch((0.88, 0.032, 292))).opacity(0.84))
        .padding(.horizontal, 11)
        .frame(height: 24)
        .background(Palette.pureWhite.opacity(0.08), in: Capsule())
        .overlay(Capsule().strokeBorder(Palette.pureWhite.opacity(0.16), lineWidth: 0.5))
        .padding(.top, 6)
      }
      .opacity(max(0, (progress - 0.15) / 0.85))
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

/// A slow rise and fall, for a thing at rest that is still alive. Still under Reduce Motion.
struct Breathing: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  func body(content: Content) -> some View {
    if reduceMotion {
      content
    } else {
      content.phaseAnimator([1.0, 0.45]) { view, opacity in view.opacity(opacity) } animation: { _ in Motion.easeInOut(2.2) }
    }
  }
}

// MARK: Parts the facets share

/// A section of a facet: its name in the label serif, then what it holds.
struct MindSection<Content: View>: View {
  let title: String
  var note: String?
  @ViewBuilder var content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .lastTextBaseline, spacing: 10) {
        Text(title).font(Typeface.label(Metrics.label)).tracking(1).foregroundStyle(Palette.ink3)
        if let note { Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4) }
      }
      .padding(.horizontal, 2)
      content
    }
    .padding(.bottom, 32)
  }
}

/// A facet's reading column, centred on the page.
struct MindColumn<Content: View>: View {
  @ViewBuilder var content: Content

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) { content }
        .frame(maxWidth: Metrics.column, alignment: .leading)
        .padding(.horizontal, 32)
        .padding(.top, 22)
        .padding(.bottom, 48)
        .frame(maxWidth: .infinity)
    }
    .scrollIndicators(.never)
  }
}

/// The small square a row of the mind page leads with, after the tiles of a run's steps.
struct MindTile: View {
  let symbol: String
  var tone = Palette.wisteriaInk
  var ground = Palette.surface

  var body: some View {
    Image(systemName: symbol)
      .font(Typeface.ui(9.5, weight: .medium))
      .foregroundStyle(tone)
      .frame(width: Metrics.traceMark, height: Metrics.traceMark)
      .background(ground, in: .rect(cornerRadius: Metrics.traceTileRadius))
      .overlay(RoundedRectangle(cornerRadius: Metrics.traceTileRadius).strokeBorder(Palette.line2, lineWidth: 0.5))
  }
}

/// Text that is hers: the italic voice, as the title and the colophon speak.
struct HerWords: View {
  let text: String
  var tone = Palette.ink2

  var body: some View {
    Text(Typeface.voice(text, size: Metrics.body)).foregroundStyle(tone)
      .lineSpacing(Metrics.bodyLeading - 1).fixedSize(horizontal: false, vertical: true)
      .textSelection(.enabled)
  }
}
