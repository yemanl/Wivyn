import SwiftUI
import WivynKit

/// Shared proportions for the Mind studio: generous outer whitespace framing compact, high-density panes.
enum MindLayout {
  static let maxWidth: CGFloat = 900
  static let outerPadding: CGFloat = 32
  static let indexWidth: CGFloat = 268
  static let dockWidth: CGFloat = 292
  static let columnGutter: CGFloat = 44
  static let portraitGutter: CGFloat = 56
}

// MARK: Facet switcher & state line

/// Text-first four-way facet switcher on Wivyn's stretching SlipTrack — no decorative icons,
/// only a quiet dot when open concerns or security alerts wait.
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
          HStack(spacing: 4.5) {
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
          .padding(.horizontal, 11)
          .frame(height: 23)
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
    .background(Palette.well.opacity(0.85), in: .rect(cornerRadius: 8))
    .animation(Motion.hoverOut, value: selection)
    .animation(Motion.hoverOut, value: hovered)
  }
}

/// How she is right now, in a few quiet words at the top right: awake, asleep, or exploring.
struct MindStateLine: View {
  @Environment(Session.self) private var session
  @State private var sleepHovered = false

  var body: some View {
    let mind = session.mind
    HStack(spacing: 10) {
      if !mind.alarms.isEmpty {
        Button { session.mind.facet = .prune } label: {
          HStack(spacing: 4) {
            WivynIcon(.shieldAlert, size: 12.5, color: Palette.roseInk, emphasized: true, background: Palette.roseSoft)
            Text("有异样")
          }
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.roseInk)
          .padding(.horizontal, 7).frame(height: 21)
          .background(Palette.roseSoft, in: .rect(cornerRadius: 5.5))
          .contentShape(.rect)
        }
        .buttonStyle(Squish(small: true))
        .help("去修枝里看")
        .accessibilityIdentifier("mind.alarmBadge")
        .transition(.mist(blur: 4, scale: 0.85))
      }

      if let error = mind.sleepError {
        Text(error)
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.roseInk)
          .lineLimit(1)
          .transition(.mist(blur: 4, scale: 0.9))
      }

      HStack(spacing: 6) {
        mark(mind.state).frame(width: 10)
        Text(words(mind))
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.ink3)
          .lineLimit(1)
        if mind.state == .exploring, let live = mind.explorations.first(where: \.live) {
          Button("查看") { session.openExploration(live.conversationId) }
            .buttonStyle(.plain)
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
        }
      }
      .id(mind.state)
      .transition(.asymmetric(insertion: .mist(blur: 4, y: 4), removal: .mist(blur: 4, y: -4)))

      if mind.state == .awake {
        Button {
          WivynSoundEngine.shared.trigger(.pulseTap)
          session.mind.sleepNow()
        } label: {
          HStack(spacing: 4.5) {
            WivynIcon(.moon, size: 12, color: Palette.wisteriaInk, emphasized: sleepHovered, background: Palette.wisteriaSoft, active: sleepHovered)
            Text("睡一觉")
          }
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.horizontal, 8.5)
          .frame(height: 22)
          .background(
            sleepHovered ? Palette.wisteriaSoftHover : Palette.wisteriaSoft.opacity(0.72),
            in: .rect(cornerRadius: 6)
          )
          .contentShape(.rect)
        }
        .buttonStyle(Squish(small: true))
        .onHover { sleepHovered = $0 }
        .disabled(mind.triggeringSleep)
        .accessibilityIdentifier("mind.sleepNow")
        .help("把最近的经历整理一遍")
        .animation(sleepHovered ? Motion.hoverIn : Motion.hoverOut, value: sleepHovered)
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
    case .sleeping: WivynIcon(.moon, size: 12, color: Palette.fog, background: Palette.paper).modifier(Breathing())
    case .exploring: Bud()
    }
  }

  private func words(_ mind: MindStore) -> String {
    switch mind.state {
    case .awake: "醒着 · " + (mind.lastSleepAt.map { MindWords.slept($0) + "睡过" } ?? "尚未入眠")
    case .sleeping: "睡着了 · 整理中"
    case .exploring: "探索中" + (mind.explorations.first(where: \.live).map { " · " + $0.title } ?? "")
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

// MARK: Shared Airy Primitives

/// A facet's centred reading column, used for empty states.
struct MindColumn<Content: View>: View {
  @ViewBuilder var content: Content

  var body: some View {
    NativeScrollView(showsIndicators: false, tag: "mind-chrome") {
      VStack(alignment: .leading, spacing: 0) { content }
        .frame(maxWidth: Metrics.column, alignment: .leading)
        .padding(.horizontal, MindLayout.outerPadding)
        .padding(.top, 36)
        .padding(.bottom, 48)
        .frame(maxWidth: .infinity)
    }
  }
}

/// Borderless, whisper-light text tab strip with a hairline wisteria indicator beneath the active choice.
struct MindTextTabs<Option: Hashable>: View {
  let options: [Option]
  @Binding var selection: Option
  var spacing: CGFloat = 12
  var label: (Option) -> String
  var identifier: ((Option) -> String)? = nil

  @State private var hovered: Option?
  @Namespace private var underline

  var body: some View {
    HStack(spacing: spacing) {
      ForEach(options, id: \.self) { option in
        let active = option == selection
        let over = hovered == option
        Button {
          if selection != option {
            withAnimation(Motion.spring(0.26) ?? Motion.leave) { selection = option }
          }
        } label: {
          Text(label(option))
            .font(.system(size: Metrics.meta, weight: active ? .medium : .regular))
            .foregroundStyle(active ? Palette.wisteriaInk : over ? Palette.ink : Palette.ink3)
            .lineLimit(1)
            .fixedSize()
            .padding(.top, 2)
            .padding(.bottom, 5)
            .overlay(alignment: .bottom) {
              if active {
                Capsule()
                  .fill(Palette.wisteria)
                  .frame(height: 1.5)
                  .matchedGeometryEffect(id: "tab-line", in: underline)
              }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 ? option : hovered == option ? nil : hovered }
        .accessibilityAddTraits(active ? .isSelected : [])
        .optionalAccessibilityIdentifier(identifier?(option))
      }
    }
    .animation(Motion.hoverOut, value: hovered)
  }
}

/// Slim inline search field without heavy outer chrome, with ⌘F focus support and clear control.
struct MindSearchField: View {
  let prompt: String
  @Binding var text: String
  var focusNonce: Int = 0
  var accessibilityId: String? = nil
  var onSubmit: (() -> Void)? = nil
  @FocusState private var focused: Bool

  var body: some View {
    HStack(spacing: 6) {
      WivynIcon(.search, size: 12.5, color: focused ? Palette.wisteriaInk : Palette.ink4, background: focused ? Palette.surface : Palette.well, active: focused)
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
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink4)
              .lineLimit(1)
              .allowsHitTesting(false)
          }
        }
      if !text.isEmpty {
        Button {
          text = ""
          focused = true
        } label: {
          WivynIcon(.circleX, size: 12.5, color: Palette.ink4, background: Palette.surface)
        }
        .buttonStyle(.plain)
        .help("清空搜索")
        .accessibilityLabel("清空搜索")
        .accessibilityIdentifier("mind.search.clear")
        .transition(.mist(blur: 2, scale: 0.8))
      }
    }
    .padding(.horizontal, 8.5)
    .frame(height: 27)
    .background(focused ? Palette.surface : Palette.well.opacity(0.68), in: .rect(cornerRadius: 7))
    .overlay(
      RoundedRectangle(cornerRadius: 7)
        .strokeBorder(focused ? Palette.wisteria.opacity(0.45) : Palette.lineSoft.opacity(0.8), lineWidth: focused ? 0.75 : 0.5)
    )
    .animation(Motion.hoverOut, value: focused)
    .animation(Motion.spring(0.22) ?? Motion.leave, value: text.isEmpty)
    .onChange(of: focusNonce) { _, _ in
      focused = true
    }
  }
}

/// Hairline vertical divider between open studio panes (respects top & bottom breathing room).
struct MindPaneDivider: View {
  var body: some View {
    Rectangle()
      .fill(Palette.lineSoft)
      .frame(width: 0.5)
      .padding(.vertical, 20)
  }
}

/// Weightless icon button for secondary toolbar controls (filter, organize, copy, search toggle).
struct MindIconAction: View {
  let symbol: String
  var active: Bool = false
  var dot: Bool = false
  var tone: Color = Palette.wisteriaInk
  var helpText: String
  var accessibilityId: String? = nil
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      ZStack(alignment: .topTrailing) {
        WivynIcon(
          WivynIconMapper.lineName(for: symbol),
          size: 13.5,
          color: active ? tone : hovered ? Palette.ink : Palette.ink3,
          emphasized: active,
          background: active ? Palette.wisteriaSoft : Palette.paper,
          active: hovered,
          trigger: active
        )
        .frame(width: 26, height: 26)
        .background(active ? Palette.wisteriaSoft.opacity(0.78) : hovered ? Palette.hover.opacity(0.75) : .clear, in: .rect(cornerRadius: 6))
        .contentShape(.rect)
        if dot {
          Circle()
            .fill(Palette.wisteria)
            .frame(width: 4.5, height: 4.5)
            .offset(x: -3, y: 3)
        }
      }
    }
    .buttonStyle(Squish(small: true))
    .onHover { hovered = $0 }
    .help(helpText)
    .accessibilityLabel(helpText)
    .optionalAccessibilityIdentifier(accessibilityId)
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .animation(Motion.hoverOut, value: active)
  }
}

/// Weightless text action (replaces heavy bordered QuietButton boxes inside dense lists and headers).
struct MindQuietTextButton: View {
  let title: String
  var symbol: String? = nil
  var tone: Color = Palette.ink3
  var hoverTone: Color = Palette.ink
  var disabled: Bool = false
  var accessibilityId: String? = nil
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 4) {
        if let symbol {
          WivynIcon(
            WivynIconMapper.lineName(for: symbol),
            size: 11.5,
            color: disabled ? Palette.ink4.opacity(0.55) : hovered ? hoverTone : tone,
            background: Palette.paper,
            active: hovered && !disabled
          )
        }
        Text(title).font(.system(size: Metrics.meta, weight: .medium))
      }
      .foregroundStyle(disabled ? Palette.ink4.opacity(0.55) : hovered ? hoverTone : tone)
      .padding(.horizontal, 6)
      .frame(height: 22)
      .background(hovered && !disabled ? Palette.hover.opacity(0.75) : .clear, in: .rect(cornerRadius: 5))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .disabled(disabled)
    .onHover { hovered = $0 }
    .optionalAccessibilityIdentifier(accessibilityId)
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
  }
}

/// Ultra-quiet tabular count label used beside headers.
struct MindCountLabel: View {
  let text: String

  var body: some View {
    Text(text)
      .font(.system(size: Metrics.meta).monospacedDigit())
      .foregroundStyle(Palette.ink4)
      .contentTransition(.numericText())
  }
}

/// Text that is hers: the italic voice, as the title and the colophon speak.
struct HerWords: View {
  let text: String
  var tone = Palette.ink2
  var size: CGFloat = Metrics.body

  var body: some View {
    Text(Typeface.voice(text, size: size)).foregroundStyle(tone)
      .lineSpacing(Metrics.bodyLeading - 1.5).fixedSize(horizontal: false, vertical: true)
      .textSelection(.enabled)
  }
}
