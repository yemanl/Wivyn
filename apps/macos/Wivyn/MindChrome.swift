import SwiftUI
import WivynKit

// MARK: Facet switcher & state line

/// Four-way facet bar built on Wivyn's stretching SlipTrack, pairing a fine symbol with each title
/// and a quiet indicator dot when open concerns or security alerts are waiting.
struct MindFacetSwitcher: View {
  @Binding var selection: MindStore.Facet
  let hasOpenConcerns: Bool
  let hasAlarms: Bool
  @State private var hovered: MindStore.Facet?

  var body: some View {
    HStack(spacing: 2) {
      ForEach(MindStore.Facet.allCases) { facet in
        let active = facet == selection
        let over = facet == hovered
        Button {
          if selection != facet {
            selection = facet
          }
        } label: {
          HStack(spacing: 5.5) {
            Image(systemName: facet.symbol)
              .font(Typeface.ui(10, weight: active ? .semibold : .medium))
              .foregroundStyle(active ? Palette.wisteriaInk : over ? Palette.ink2 : Palette.ink3)
            Text(facet.title)
              .font(.system(size: Metrics.label, weight: .medium))
              .foregroundStyle(active ? Palette.ink : over ? Palette.ink2 : Palette.ink3)
            if facet == .prune && hasAlarms {
              Circle()
                .fill(Palette.rose)
                .frame(width: 4.5, height: 4.5)
            } else if facet == .thread && hasOpenConcerns && !active {
              Circle()
                .fill(Palette.petal)
                .frame(width: 4, height: 4)
            }
          }
          .padding(.horizontal, 10)
          .frame(height: 24)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .slipMark(active ? facet : nil)
        .onHover { hovered = $0 ? facet : hovered == facet ? nil : hovered }
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityIdentifier("mind.facet.\(facet.rawValue)")
      }
    }
    .modifier(SlipTrack(axis: .horizontal))
    .padding(2)
    .background(Palette.well, in: .rect(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
    .animation(Motion.hoverOut, value: selection)
    .animation(Motion.hoverOut, value: hovered)
  }
}

/// How she is right now, in a few words at the top of the page: awake, asleep, or out on an exploration of her own;
/// and, when something was done to her mind that the owner must see, a mark that leads to it.
struct MindStateLine: View {
  @Environment(Session.self) private var session

  var body: some View {
    let mind = session.mind
    HStack(spacing: 12) {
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
          .padding(.horizontal, 9).frame(height: 24)
          .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 6.5))
          .overlay(RoundedRectangle(cornerRadius: 6.5).strokeBorder(Palette.wisteria.opacity(0.18), lineWidth: 0.5))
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
    case .awake: Circle().fill(Palette.petal).frame(width: 5.5, height: 5.5)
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
struct MindSleepVeilOverlay: View {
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
        .background(Palette.pureWhite.opacity(0.08), in: .rect(cornerRadius: 7))
        .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.pureWhite.opacity(0.16), lineWidth: 0.5))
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

// MARK: Shared Studio Primitives

/// A section of a facet: its name in the label sans, then what it holds.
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
    .padding(.bottom, 26)
  }
}

/// A facet's centred reading column, used for empty states.
struct MindColumn<Content: View>: View {
  @ViewBuilder var content: Content

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) { content }
        .frame(maxWidth: Metrics.column, alignment: .leading)
        .padding(.horizontal, 32)
        .padding(.top, 28)
        .padding(.bottom, 48)
        .frame(maxWidth: .infinity)
    }
    .scrollIndicators(.never)
  }
}

/// Compact search bar with magnifying glass, clear button and external ⌘F focus support.
struct MindSearchField: View {
  let prompt: String
  @Binding var text: String
  var focusNonce: Int = 0
  var accessibilityId: String? = nil
  var onSubmit: (() -> Void)? = nil
  @FocusState private var focused: Bool

  var body: some View {
    HStack(spacing: 6) {
      Image(systemName: "magnifyingglass")
        .font(Typeface.ui(10.5, weight: .medium))
        .foregroundStyle(focused ? Palette.wisteriaInk : Palette.ink4)
      TextField("", text: $text)
        .optionalAccessibilityIdentifier(accessibilityId)
        .textFieldStyle(.plain)
        .font(.system(size: Metrics.ui))
        .foregroundStyle(Palette.ink)
        .focused($focused)
        .onSubmit { onSubmit?() }
        .overlay(alignment: .leading) {
          if text.isEmpty {
            Text(prompt)
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink4)
              .lineLimit(1)
              .offset(x: focused ? 2 : 0)
              .allowsHitTesting(false)
              .transition(.mist(blur: 3).combined(with: .offset(x: 6)))
          }
        }
      if !text.isEmpty {
        Button {
          text = ""
          focused = true
        } label: {
          Image(systemName: "xmark.circle.fill")
            .font(Typeface.ui(11))
            .foregroundStyle(Palette.ink4)
        }
        .buttonStyle(.plain)
        .help("清空搜索")
        .accessibilityLabel("清空搜索")
        .transition(.mist(blur: 3, scale: 0.7))
      }
    }
    .modifier(FieldRing(lit: focused))
    .animation(Motion.hoverOut, value: focused)
    .animation(Motion.spring(0.24) ?? Motion.leave, value: text.isEmpty)
    .onChange(of: focusNonce) { _, _ in
      focused = true
    }
  }
}

/// Hairline vertical divider between split studio panes.
struct MindPaneDivider: View {
  var body: some View {
    Rectangle()
      .fill(Palette.lineSoft)
      .frame(width: 0.5)
      .ignoresSafeArea(.all, edges: .bottom)
  }
}

/// Restrained rectangular filter tag (never a pill) with haze hover and squish press.
struct MindFilterChip: View {
  let title: String
  var symbol: String? = nil
  let active: Bool
  var tone: Color = Palette.wisteriaInk
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 4.5) {
        if let symbol {
          Image(systemName: symbol)
            .font(Typeface.ui(9.5, weight: .medium))
            .foregroundStyle(active ? tone : Palette.ink3)
        }
        Text(title)
          .font(.system(size: Metrics.meta, weight: active ? .medium : .regular))
          .foregroundStyle(active ? tone : hovered ? Palette.ink : Palette.ink2)
          .lineLimit(1)
      }
      .padding(.horizontal, 8)
      .frame(height: 22)
      .background(active ? Palette.wisteriaSoft : hovered ? Palette.hover : Palette.well, in: .rect(cornerRadius: 6))
      .overlay(
        RoundedRectangle(cornerRadius: 6)
          .strokeBorder(active ? Palette.wisteria.opacity(0.32) : Palette.lineSoft, lineWidth: 0.5)
      )
      .contentShape(.rect)
    }
    .buttonStyle(Squish(small: true))
    .onHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .animation(Motion.hoverOut, value: active)
  }
}

/// Ultra-quiet tabular count label used beside management filters.
struct MindCountLabel: View {
  let text: String

  var body: some View {
    Text(text)
      .font(.system(size: Metrics.meta).monospacedDigit())
      .foregroundStyle(Palette.ink4)
      .contentTransition(.numericText())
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
  var size: CGFloat = Metrics.body

  var body: some View {
    Text(Typeface.voice(text, size: size)).foregroundStyle(tone)
      .lineSpacing(Metrics.bodyLeading - 1).fixedSize(horizontal: false, vertical: true)
      .textSelection(.enabled)
  }
}
