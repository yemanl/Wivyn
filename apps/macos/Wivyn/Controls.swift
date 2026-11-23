import AppKit
import SwiftUI
import WivynKit

// The controls every page is built from, in the app's own shapes and motion (`Motion.swift`).

// MARK: Switch

/// A switch in the app's own shape, not the system's pill.
enum SwitchLook {
  /// A choice of two shrunk down: a slip of paper in a well. On, the well fills with wisteria and the mark on the
  /// slip turns from ○ to |.
  case slip
  /// A bud in an empty well that opens into a full bloom.
  case bloom
}

struct Switch: View {
  @Binding var isOn: Bool
  var look = SwitchLook.slip
  @State private var held = false
  @State private var hovered = false
  /// The thumb's two edges and its height; the edges move apart from each other, so it stretches on the way.
  @State private var left: CGFloat = 0
  @State private var right: CGFloat = 0
  @State private var tall: CGFloat = 0
  @FocusState private var focused: Bool

  private var size: CGSize { look == .slip ? CGSize(width: 34, height: 20) : CGSize(width: 32, height: 18) }
  private var corner: CGFloat { look == .slip ? 6.5 : 9 }

  /// Where the thumb rests. Held, it leans a little toward where it is about to go.
  private var rest: (left: CGFloat, right: CGFloat, tall: CGFloat) {
    switch (look, isOn) {
    case (.slip, false): (2, held ? 22 : 18, 16)
    case (.slip, true): (held ? 12 : 16, 32, 16)
    case (.bloom, false): (5, held ? 17 : 13, held ? 9 : 8)
    case (.bloom, true): (held ? 12 : 16, 30, 14)
    }
  }

  var body: some View {
    ZStack(alignment: .leading) {
      track
      thumb.frame(width: max(0, right - left), height: tall).offset(x: left)
    }
    .frame(width: size.width, height: size.height)
    .overlay { RoundedRectangle(cornerRadius: corner + 3).strokeBorder(Palette.wisteria.opacity(focused ? 0.55 : 0), lineWidth: 2).padding(-3.5) }
    .contentShape(.rect(cornerRadius: corner))
    .onHover { hovered = $0 }
    .gesture(
      DragGesture(minimumDistance: 0)
        .onChanged { _ in held = true }
        .onEnded { _ in
          held = false
          isOn.toggle()
        }
    )
    .focusable()
    .focused($focused)
    .focusEffectDisabled()
    .onKeyPress(.space) {
      isOn.toggle()
      return .handled
    }
    .onAppear { (left, right, tall) = rest }
    .onChange(of: held) { if held { withAnimation(Motion.pressIn) { (left, right, tall) = rest } } }
    .onChange(of: isOn) {
      let target = rest
      let rightward = target.right > right
      withAnimation(rightward ? Motion.behind : Motion.ahead) { left = target.left }
      withAnimation(rightward ? Motion.ahead : Motion.behind) { right = target.right }
      withAnimation(Motion.behind) { tall = target.tall }
    }
    .animation(Motion.spring(0.3) ?? Motion.leave, value: isOn)
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .animation(Motion.hoverOut, value: focused)
    .accessibilityRepresentation { Toggle("", isOn: $isOn) }
  }

  @ViewBuilder private var track: some View {
    let lit = hovered ? Palette.wisteriaHover : Palette.wisteria
    switch look {
    case .slip:
      RoundedRectangle(cornerRadius: corner).fill(isOn ? lit : Palette.well)
        .overlay(RoundedRectangle(cornerRadius: corner).strokeBorder(Palette.line2.opacity(isOn ? 0 : 1), lineWidth: 0.5))
        .modifier(Haze(radius: corner, active: !isOn))
    case .bloom:
      Capsule().fill(isOn ? lit : lit.opacity(0))
        .overlay(Capsule().strokeBorder(Palette.line2.opacity(isOn ? 0 : 1), lineWidth: 1))
        .modifier(Haze(radius: corner, active: !isOn))
    }
  }

  @ViewBuilder private var thumb: some View {
    switch look {
    case .slip:
      RoundedRectangle(cornerRadius: 4.5).fill(isOn ? Palette.thumb : Palette.surface)
        .overlay(RoundedRectangle(cornerRadius: 4.5).strokeBorder(Palette.line2.opacity(isOn ? 0 : 1), lineWidth: 0.5))
        .shadow(color: Palette.shadow.opacity(isOn ? 0.22 : 0.10), radius: isOn ? 2 : 3, y: 1)
        .overlay {
          ZStack {
            Circle().strokeBorder(Palette.ink4, lineWidth: 1).frame(width: 5, height: 5).modifier(Mist(blur: isOn ? 3 : 0, scale: isOn ? 0.4 : 1, opacity: isOn ? 0 : 1))
            Capsule().fill(Palette.wisteria).frame(width: 1.5, height: 6).modifier(Mist(blur: isOn ? 0 : 3, scale: isOn ? 1 : 0.4, opacity: isOn ? 1 : 0))
          }
        }
    case .bloom:
      Capsule().fill(isOn ? Palette.thumb : Palette.ink4)
        .shadow(color: Palette.shadow.opacity(isOn ? 0.22 : 0), radius: 1.5, y: 0.5)
    }
  }
}

// MARK: Choice

/// A few choices side by side; the chosen one is a slip that stretches across to it, as the selection does in the
/// sidebar. The weight of the words never changes, so nothing shifts as the slip moves.
struct Choice<Value: Hashable, Label: View>: View {
  let options: [Value]
  @Binding var selection: Value
  /// Names each choice for the accessibility tree, so a smoke run can pick one.
  var identifier: ((Value) -> String)?
  @ViewBuilder let label: (Value) -> Label
  @State private var hovered: Value?

  var body: some View {
    HStack(spacing: 2) {
      ForEach(options, id: \.self) { option in
        Button { selection = option } label: {
          label(option)
            .font(.system(size: Metrics.label, weight: .medium))
            .foregroundStyle(option == selection ? Palette.ink : option == hovered ? Palette.ink2 : Palette.ink3)
            .padding(.horizontal, 10)
            .frame(height: 22)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .slipMark(option == selection ? option : nil)
        .onHover { hovered = $0 ? option : hovered == option ? nil : hovered }
        .accessibilityAddTraits(option == selection ? .isSelected : [])
        .accessibilityIdentifier(identifier?(option) ?? "")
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

// MARK: Field

/// The ground and ring of a field. With the caret the ring turns wisteria and a halo grows out of it; when what is in
/// the field will not do, both turn rose and the field shakes its head once.
struct FieldRing: ViewModifier {
  let lit: Bool
  var invalid = false
  /// A line of text is one height; a box of several lines takes the height of what is in it.
  var height: CGFloat? = 28
  @State private var shakes = 0

  func body(content: Content) -> some View {
    let on = lit || invalid
    let tone = invalid ? Palette.rose : Palette.wisteria
    content
      .padding(.horizontal, 9)
      .padding(.vertical, height == nil ? 7 : 0)
      .frame(height: height)
      .background(Palette.paper, in: .rect(cornerRadius: 7))
      .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(on ? tone : Palette.line2, lineWidth: on ? 1 : 0.5))
      .background(RoundedRectangle(cornerRadius: on ? 10 : 7).fill(tone.opacity(on ? 0.16 : 0)).padding(on ? -3 : 0))
      .keyframeAnimator(initialValue: CGFloat(0), trigger: shakes) { field, x in field.offset(x: x) } keyframes: { _ in
        KeyframeTrack {
          CubicKeyframe(-6, duration: 0.06 * Motion.slow)
          CubicKeyframe(5, duration: 0.08 * Motion.slow)
          CubicKeyframe(-3, duration: 0.08 * Motion.slow)
          CubicKeyframe(2, duration: 0.07 * Motion.slow)
          CubicKeyframe(0, duration: 0.07 * Motion.slow)
        }
      }
      .onChange(of: invalid) { if invalid && !Motion.reduce { shakes += 1 } }
      .animation(on ? Motion.spring(0.3, bounce: Motion.bounce) ?? Motion.hoverIn : Motion.hoverOut, value: on)
      .animation(Motion.hoverOut, value: invalid)
  }
}

/// A line of text to fill in. The prompt steps aside for the caret and drifts off as the first letter is typed; a
/// field that has been checked and found right shows a tick.
struct Field: View {
  let prompt: String
  @Binding var text: String
  var secret = false
  var mono = false
  var invalid = false
  var valid = false
  /// Held as if it had the caret, for a specimen.
  var lit = false
  var accessibilityId: String? = nil
  @FocusState private var focused: Bool

  var body: some View {
    HStack(spacing: 6) {
      Group {
        if secret {
          SecureField("", text: $text).optionalAccessibilityIdentifier(accessibilityId)
        } else {
          TextField("", text: $text).optionalAccessibilityIdentifier(accessibilityId)
        }
      }
      .textFieldStyle(.plain)
      .font(.system(size: Metrics.ui, design: mono ? .monospaced : .default))
      .foregroundStyle(Palette.ink)
      .focused($focused)
      .overlay(alignment: .leading) {
        if text.isEmpty {
          Text(prompt).font(.system(size: Metrics.ui, design: mono ? .monospaced : .default)).foregroundStyle(Palette.ink4).lineLimit(1)
            .offset(x: focused ? 3 : 0)
            .allowsHitTesting(false)
            .transition(.mist(blur: 3).combined(with: .offset(x: 8)))
        }
      }
      if !text.isEmpty {
        Button {
          text = ""
          focused = true
        } label: {
          Image(systemName: "xmark.circle.fill")
            .font(.system(size: 11))
            .foregroundStyle(Palette.ink4)
        }
        .buttonStyle(.plain)
        .help("清空")
        .accessibilityLabel("清空")
        .transition(.mist(blur: 3, scale: 0.7))
      }
      if valid {
        Image(systemName: "checkmark").font(.system(size: 10.5, weight: .semibold)).foregroundStyle(Palette.moss)
          .transition(.mist(blur: 4, scale: 0.5))
      }
    }
    .modifier(FieldRing(lit: focused || lit, invalid: invalid))
    .animation(Motion.hoverOut, value: focused)
    .animation(Motion.spring(0.26) ?? Motion.leave, value: text.isEmpty)
    .animation(Motion.spring(0.3, bounce: Motion.bounce) ?? Motion.leave, value: valid)
  }
}

// MARK: Sheet

/// A crisp, GPU-composited modal sheet over the page.
/// The underlying page stays completely still (zero heavy re-layout or offscreen scaling)
/// while a clean translucent scrim fades in and the continuous-corner card lifts into place
/// via a native Core Animation spring.
struct Sheet<Content: View>: View {
  let isPresented: Bool
  let close: () -> Void
  @ViewBuilder let content: () -> Content

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var mounted = false
  @State private var shown = false
  @State private var dismissTask: Task<Void, Never>?

  init(isPresented: Bool, close: @escaping () -> Void, @ViewBuilder content: @escaping () -> Content) {
    self.isPresented = isPresented
    self.close = close
    self.content = content
    self._mounted = State(initialValue: isPresented)
    self._shown = State(initialValue: isPresented)
  }

  var body: some View {
    Group {
      if mounted {
        ZStack {
          Color.black.opacity(shown ? 0.18 : 0)
            .contentShape(.rect)
            .onTapGesture { if isPresented { close() } }
            .animation(
              shown ? .easeOut(duration: 0.18) : .easeOut(duration: 0.14),
              value: shown
            )

          content()
            .background(
              RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(Palette.surface)
            )
            .overlay(
              RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(
                  LinearGradient(
                    colors: [Color.white.opacity(0.45), Palette.line2.opacity(0.5)],
                    startPoint: .top,
                    endPoint: .bottom
                  ),
                  lineWidth: 0.75
                )
            )
            .overlay(
              RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(Palette.line2, lineWidth: 0.5)
            )
            .compositingGroup()
            .shadow(color: Color.black.opacity(shown ? 0.07 : 0), radius: 6, y: 2)
            .shadow(color: Color.black.opacity(shown ? 0.15 : 0), radius: 28, y: 14)
            .padding(24)
            .scaleEffect(shown ? 1.0 : (reduceMotion ? 1.0 : 0.96), anchor: .center)
            .offset(y: shown ? 0 : (reduceMotion ? 0 : 8))
            .opacity(shown ? 1 : 0)
            .animation(
              reduceMotion
                ? .easeOut(duration: 0.12)
                : (shown
                    ? .spring(response: 0.24, dampingFraction: 0.86)
                    : .easeOut(duration: 0.14)),
              value: shown
            )
        }
        .background {
          if isPresented {
            Button("关闭", action: close).keyboardShortcut(.cancelAction).opacity(0).accessibilityHidden(true)
          }
        }
        .allowsHitTesting(isPresented)
      }
    }
    .onChange(of: isPresented) { _, nowUp in
      dismissTask?.cancel()
      dismissTask = nil
      if nowUp {
        mounted = true
        // Trigger on the next runloop tick so Core Animation interpolates cleanly from hidden -> shown.
        Task { @MainActor in
          await Task.yield()
          guard isPresented else { return }
          shown = true
        }
      } else {
        shown = false
        dismissTask = Task { @MainActor in
          try? await Task.sleep(for: .milliseconds(170))
          guard !Task.isCancelled, !isPresented else { return }
          mounted = false
        }
      }
    }
    .onDisappear {
      dismissTask?.cancel()
      dismissTask = nil
    }
  }
}

extension View {
  @ViewBuilder
  func optionalAccessibilityIdentifier(_ id: String?) -> some View {
    if let id { accessibilityIdentifier(id) } else { self }
  }

  /// Kept as a lightweight no-op so underlying heavy pages (TextKit 2 / ScrollViews)
  /// stay crisp at 120fps when a modal `Sheet` appears above them.
  func recedes(_ back: Bool) -> some View {
    self
  }

  /// A crisp GPU-composited `Sheet` over this page while `up`.
  func sheet<Form: View>(_ up: Bool, close: @escaping () -> Void, @ViewBuilder form: @escaping () -> Form) -> some View {
    overlay { Sheet(isPresented: up, close: close, content: form) }
  }
}

// MARK: The seal

/// The seal: a rounded square, not a circle, and one block of ink in two sizes. It sends; as it does the ink draws in
/// to the small stop square at its middle, a ring spreads from its frame and is gone, and while Wivyn works a stroke
/// of light walks the frame, so the seal is its own spinner. When the turn ends the ink floods back and the arrow
/// comes out of the mist.
struct SendSeal: View {
  let running: Bool
  let ready: Bool
  let action: () -> Void
  @State private var hovered = false
  @State private var sends = 0
  private let side: CGFloat = 28

  var body: some View {
    let dot: CGFloat = hovered ? 10.5 : 9
    let live = ready || running
    Button(action: action) {
      ZStack {
        RoundedRectangle(cornerRadius: 8, style: .circular).strokeBorder(Palette.wisteria.opacity(Motion.reduce ? 0.5 : 0.2), lineWidth: 1.5)
          .opacity(running ? 1 : 0)
        if running && !Motion.reduce { SealRunner(side: side).transition(.opacity) }
        RoundedRectangle(cornerRadius: running ? 2.5 : 8, style: .circular)
          .fill(!live ? Palette.well : hovered && !running ? Palette.wisteriaHover : Palette.wisteria)
          .frame(width: running ? dot : side, height: running ? dot : side)
          .shadow(color: Palette.shadow.opacity(ready && !running ? (hovered ? 0.30 : 0.18) : 0), radius: hovered ? 5 : 1.5, y: hovered ? 2.5 : 1)
        if !running {
          Image(systemName: "arrow.up").font(.system(size: 12, weight: .bold)).foregroundStyle(ready ? Palette.paper : Palette.ink4)
            .transition(.asymmetric(insertion: .mist(blur: 4, scale: 0.6, y: 7), removal: .mist(blur: 4, scale: 0.7, y: -9)))
        }
        if sends > 0 && !Motion.reduce { SealRipple().id(sends) }
      }
      .frame(width: side, height: side)
      .contentShape(.rect)
    }
    .buttonStyle(Squish(small: true))
    .disabled(!live)
    .onHover { hovered = $0 }
    .onChange(of: running) { if running { sends += 1 } }
    .animation(Motion.spring(0.36, bounce: Motion.bounce) ?? Motion.leave, value: running)
    .animation(Motion.hoverOut, value: ready)
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .help(running ? "停下这一轮" : "发送（↩）")
    .accessibilityLabel(running ? "停止" : "发送")
    .accessibilityIdentifier("composer.seal")
  }
}

/// A stroke of light that walks the seal's frame while Wivyn works.
private struct SealRunner: View {
  let side: CGFloat

  var body: some View {
    // The length of the line the stroke is drawn on: the frame, inset by half the stroke.
    let radius = 8 - 0.75, edge = side - 1.5
    let around = 4 * (edge - 2 * radius) + 2 * .pi * radius
    TimelineView(.animation) { context in
      let turn = (context.date.timeIntervalSinceReferenceDate / (1.5 * Motion.slow)).truncatingRemainder(dividingBy: 1)
      RoundedRectangle(cornerRadius: 8, style: .circular)
        .strokeBorder(Palette.wisteria, style: StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [around * 0.24, around * 0.76], dashPhase: -turn * around))
    }
  }
}

/// The mark a seal leaves as it comes down: one ring that widens and is gone.
private struct SealRipple: View {
  @State private var spread = false

  var body: some View {
    RoundedRectangle(cornerRadius: 8, style: .circular).strokeBorder(Palette.wisteria, lineWidth: 1.5)
      .scaleEffect(spread ? 1.6 : 1)
      .opacity(spread ? 0 : 0.45)
      .allowsHitTesting(false)
      .onAppear { withAnimation(.easeOut(duration: 0.6).speed(1 / Motion.slow)) { spread = true } }
  }
}

// MARK: Horizontal scroll

/// Renders `content` inline when it fits the column, and only mounts an `NSScrollView` when a wide line or table
/// actually overflows horizontally — eliminating nested scroll views for ordinary blocks while keeping vertical
/// trackpad gestures 1:1 on wide ones too.
struct SidewaysScroll<Content: View>: View {
  var fillsWidth = false
  @ViewBuilder var content: Content

  var body: some View {
    ViewThatFits(in: .horizontal) {
      content
      HorizontalScroll(fillsWidth: fillsWidth) { content }
    }
  }
}

/// Sideways scroll for wide code, tables and diffs that never steals vertical trackpad gestures from the page.
struct HorizontalScroll<Content: View>: NSViewRepresentable {
  var fillsWidth = false
  @ViewBuilder var content: Content

  func makeNSView(context: Context) -> HorizontalClipScrollView<Content> {
    HorizontalClipScrollView(rootView: content, fillsWidth: fillsWidth)
  }

  func updateNSView(_ view: HorizontalClipScrollView<Content>, context: Context) {
    view.update(rootView: content, fillsWidth: fillsWidth)
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: HorizontalClipScrollView<Content>, context: Context) -> CGSize? {
    let natural = nsView.naturalSize()
    let width: CGFloat = switch proposal.width {
    case .some(let w) where w.isFinite: max(0, w)
    case .some: .infinity
    case .none: natural.width
    }
    return CGSize(width: width, height: natural.height)
  }
}

final class HorizontalClipScrollView<Content: View>: NSScrollView {
  private let controller: NSHostingController<Content>
  private var fillsWidth: Bool
  private var cachedNaturalSize: CGSize?
  private var trackingHorizontal = false

  init(rootView: Content, fillsWidth: Bool) {
    self.controller = NSHostingController(rootView: rootView)
    self.fillsWidth = fillsWidth
    controller.sizingOptions = []
    super.init(frame: .zero)
    drawsBackground = false
    borderType = .noBorder
    hasVerticalScroller = false
    hasHorizontalScroller = true
    autohidesScrollers = true
    scrollerStyle = .overlay
    usesPredominantAxisScrolling = false
    horizontalScrollElasticity = .allowed
    verticalScrollElasticity = .none
    documentView = controller.view
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func update(rootView: Content, fillsWidth: Bool) {
    let previous = cachedNaturalSize
    self.fillsWidth = fillsWidth
    controller.rootView = rootView
    cachedNaturalSize = nil
    let updated = naturalSize()
    if previous != updated {
      invalidateIntrinsicContentSize()
    }
    needsLayout = true
  }

  func naturalSize() -> CGSize {
    if let cachedNaturalSize { return cachedNaturalSize }
    let raw = controller.sizeThatFits(in: CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude))
    let measured = CGSize(width: ceil(max(0, raw.width)), height: ceil(max(0, raw.height)))
    cachedNaturalSize = measured
    return measured
  }

  override func layout() {
    super.layout()
    let natural = naturalSize()
    let docWidth = fillsWidth ? max(contentView.bounds.width, natural.width) : natural.width
    let target = CGRect(x: 0, y: 0, width: docWidth, height: max(contentView.bounds.height, natural.height))
    if controller.view.frame != target {
      controller.view.frame = target
    }
  }

  private var overflowsHorizontally: Bool {
    guard let doc = documentView else { return false }
    return doc.frame.width > contentView.bounds.width + 0.5
  }

  private func forwardVertical(_ event: NSEvent) {
    var ancestor = superview
    while let view = ancestor {
      if let outer = view as? NSScrollView {
        outer.scrollWheel(with: event)
        return
      }
      ancestor = view.superview
    }
    nextResponder?.scrollWheel(with: event)
  }

  override func scrollWheel(with event: NSEvent) {
    guard overflowsHorizontally else {
      trackingHorizontal = false
      forwardVertical(event)
      return
    }
    if event.phase == .mayBegin {
      trackingHorizontal = false
      forwardVertical(event)
      return
    }
    if event.phase == .began || (event.phase.isEmpty && event.momentumPhase.isEmpty) {
      trackingHorizontal = abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY) * 1.15
    }
    if trackingHorizontal {
      super.scrollWheel(with: event)
      if event.phase == .ended || event.phase == .cancelled || event.momentumPhase == .ended || event.momentumPhase == .cancelled {
        trackingHorizontal = false
      }
    } else {
      forwardVertical(event)
    }
  }
}
