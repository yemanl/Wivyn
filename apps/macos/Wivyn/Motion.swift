import AppKit
import QuartzCore
import SwiftUI

/// How things move. Four steps and no others: feedback (hover, press, focus), settling (something lands in a new
/// place), revealing (something opens) and leaving. Colour fades stay under Reduce Motion; movement does not, which
/// is why the moving steps are optional and a view falls back to `leave` where it must still change.
///
/// Three habits run through the app and are built from these (docs/design/README.md#motion):
/// - what appears comes into focus (`Mist`) rather than sliding in;
/// - what is selected stretches to its new place, the edge ahead arriving first, and never bounces (`SlipTrack`);
/// - what is under the pointer gathers wisteria mist that follows it (`Haze`).
@MainActor enum Motion {
  /// What the sample page (`MotionLab`) may change while the owner looks; the app runs on the defaults.
  struct Tuning: Equatable {
    var slow = 1.0
    var bounce = 0.15
    var squish = true
  }

  static var tuning = Tuning()
  static var reduce: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
  static var slow: Double { tuning.slow }
  static var bounce: Double { tuning.bounce }

  /// In fast, out slow: the pointer never waits for a control, and a control never snaps off behind it.
  static var hoverIn: Animation { fade(0.08) }
  static var hoverOut: Animation { fade(0.16) }
  static var pressIn: Animation { fade(0.08) }
  static var leave: Animation { fade(0.12) }
  /// A page's own words arriving.
  static var enter: Animation { fade(0.36) }
  /// A pressed thing let go: the one place a little bounce belongs.
  static var release: Animation? { spring(0.3, bounce: bounce) }
  static var reveal: Animation? { spring(0.28) }
  /// Time-symmetric disclosure curve (`f(1 - t) == 1 - f(t)`) so expand and collapse feel identical in both directions.
  static var disclosure: Animation? { disclosure(for: 0) }
  static func disclosure(for span: CGFloat) -> Animation? {
    reduce ? nil : easeInOut(disclosureDuration(for: span))
  }
  static func disclosureDuration(for span: CGFloat) -> Double {
    min(0.36, max(0.24, 0.20 + Double(max(0, span)) * 0.00018))
  }
  /// A window control settles after the system's full-screen transition, with enough time to read the move.
  static var windowControl: Animation? { reduce ? nil : .easeInOut(duration: 0.36).speed(1 / slow) }
  /// The two edges of a stretching slip: the one ahead, and the one that follows.
  static var ahead: Animation? { spring(0.2) }
  static var behind: Animation? { spring(0.38) }

  static func spring(_ duration: Double, bounce: Double = 0) -> Animation? {
    reduce ? nil : .spring(duration: duration, bounce: bounce).speed(1 / slow)
  }

  static func responseSpring(response: Double, dampingFraction: Double) -> Animation? {
    reduce ? nil : .spring(response: response, dampingFraction: dampingFraction).speed(1 / slow)
  }

  /// How far a pressed control gives: a small key more than a wide button.
  static func scale(small: Bool) -> CGFloat { tuning.squish && !reduce ? (small ? 0.94 : 0.97) : 1 }

  static func fade(_ duration: Double) -> Animation { .easeOut(duration: duration).speed(1 / slow) }
  static func easeIn(_ duration: Double) -> Animation { .easeIn(duration: duration).speed(1 / slow) }
  static func easeInOut(_ duration: Double) -> Animation { .easeInOut(duration: duration).speed(1 / slow) }
}

// MARK: Mist

/// Something that comes out of the mist: out of focus and a little small, then sharp. The way a symbol is replaced.
struct Mist: ViewModifier {
  var blur: CGFloat = 0
  var scale: CGFloat = 1
  var y: CGFloat = 0
  var opacity = 1.0
  func body(content: Content) -> some View { content.scaleEffect(scale).offset(y: y).blur(radius: blur).opacity(opacity) }
}

extension AnyTransition {
  static func mist(blur: CGFloat = 8, scale: CGFloat = 1, y: CGFloat = 0) -> AnyTransition {
    .modifier(active: Mist(blur: blur, scale: scale, y: y, opacity: 0), identity: Mist())
  }
}

// MARK: Scroll activity

/// Tracks whether any `NSScrollView` in the window is in a live scroll or momentum glide, outside `@Observable` state
/// so starting or ending a scroll never invalidates SwiftUI views. Observers register with `queue: nil` (synchronous
/// on the main thread) plus a local `.scrollWheel` event monitor so hover and cursor work pauses on the very first
/// scroll frame instead of one RunLoop turn late.
@MainActor enum ScrollActivity {
  private static var installed = false
  private static var active = false
  private static var vsyncEngineActive = false
  private static var programmaticDepth = 0
  private static var lastTick: CFTimeInterval = 0
  private static var settleWorkItem: DispatchWorkItem?
  private static var wheelMonitor: Any?
  private static var observers: [UUID: @MainActor (Bool) -> Void] = [:]

  static var isScrolling: Bool {
    ensureInstalled()
    if vsyncEngineActive { return true }
    guard active else { return false }
    if CACurrentMediaTime() - lastTick > 0.14 {
      markEnded()
      return false
    }
    return true
  }

  /// Runs a synchronous programmatic scroll adjustment (such as bottom-pinning during streaming or row height
  /// animation) without marking `ScrollActivity.isScrolling = true` for 140ms.
  static func performProgrammaticScroll(_ body: () -> Void) {
    programmaticDepth += 1
    defer { programmaticDepth -= 1 }
    body()
  }

  /// Called by `VSyncScrollEngine` when a 160Hz VSync-locked gesture begins.
  static func markVSyncActive() {
    ensureInstalled()
    vsyncEngineActive = true
    markActive()
  }

  /// Called by `VSyncScrollEngine` only after VSync-resampled motion & momentum have fully come to rest.
  static func markVSyncSettled() {
    vsyncEngineActive = false
    scheduleDeferredEnd(delay: 0.03)
  }

  /// Called when a pointer click interrupts active VSync momentum so scroll activity ends immediately.
  static func markVSyncInterrupted() {
    vsyncEngineActive = false
    markEnded()
  }

  /// Ends any trailing scroll settle window immediately on pointer click.
  static func interruptForClick() {
    guard active, !vsyncEngineActive else { return }
    markEnded()
  }

  @discardableResult
  static func addObserver(_ handler: @escaping @MainActor (Bool) -> Void) -> UUID {
    ensureInstalled()
    let id = UUID()
    observers[id] = handler
    return id
  }

  static func removeObserver(_ id: UUID) {
    observers.removeValue(forKey: id)
  }

  static func ensureInstalled() {
    guard !installed else { return }
    installed = true
    let center = NotificationCenter.default
    let runSyncOnMain: (@escaping @MainActor () -> Void) -> Void = { body in
      if Thread.isMainThread {
        MainActor.assumeIsolated(body)
      } else {
        Task { @MainActor in body() }
      }
    }
    center.addObserver(forName: NSScrollView.willStartLiveScrollNotification, object: nil, queue: nil) { _ in
      runSyncOnMain { markActive() }
    }
    center.addObserver(forName: NSScrollView.didLiveScrollNotification, object: nil, queue: nil) { _ in
      runSyncOnMain { markActive() }
    }
    center.addObserver(forName: NSView.boundsDidChangeNotification, object: nil, queue: nil) { note in
      guard let clip = note.object as? NSClipView else { return }
      runSyncOnMain {
        guard programmaticDepth == 0,
              clip.window != nil,
              !(clip.documentView is NSTextView)
        else { return }
        markActive()
      }
    }
    center.addObserver(forName: NSScrollView.didEndLiveScrollNotification, object: nil, queue: nil) { _ in
      // Debounce didEndLiveScroll by 90ms so lifting fingers right before momentumPhase == .began
      // never triggers a premature flush/remeasure hitch on the first momentum frame.
      runSyncOnMain { scheduleDeferredEnd(delay: 0.09) }
    }
    wheelMonitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { event in
      noteWheelEvent(event)
      return event
    }
  }

  static func noteWheelEvent(_ event: NSEvent) {
    if event.momentumPhase == .ended || event.momentumPhase == .cancelled {
      scheduleDeferredEnd(delay: 0.04)
    } else if event.phase == .ended || event.phase == .cancelled {
      // Hold scrolling state across the ~2-16ms finger-lift-to-momentum hand-off gap.
      lastTick = CACurrentMediaTime()
      scheduleDeferredEnd(delay: 0.095)
    } else if event.phase == .began || event.phase == .changed
      || event.momentumPhase == .began || event.momentumPhase == .changed
      || abs(event.scrollingDeltaY) > 0.01 || abs(event.scrollingDeltaX) > 0.01
    {
      markActive()
    }
  }

  private static func scheduleDeferredEnd(delay: TimeInterval) {
    guard active else { return }
    settleWorkItem?.cancel()
    let scheduledAt = CACurrentMediaTime()
    let work = DispatchWorkItem {
      MainActor.assumeIsolated {
        settleWorkItem = nil
        guard active, !vsyncEngineActive else { return }
        if lastTick <= scheduledAt + 0.005 {
          markEnded()
        } else {
          scheduleSettleCheck()
        }
      }
    }
    settleWorkItem = work
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
  }

  private static func markActive() {
    let wasActive = active
    active = true
    lastTick = CACurrentMediaTime()
    settleWorkItem?.cancel()
    settleWorkItem = nil
    scheduleSettleCheck()
    if !wasActive {
      notifyObservers(true)
    }
  }

  private static func markEnded() {
    guard !vsyncEngineActive else { return }
    settleWorkItem?.cancel()
    settleWorkItem = nil
    guard active else { return }
    active = false
    notifyObservers(false)
  }

  private static func scheduleSettleCheck() {
    // Coalesce to a single pending timer per gesture instead of reallocating DispatchWorkItem at 160Hz+.
    guard settleWorkItem == nil else { return }
    let work = DispatchWorkItem {
      MainActor.assumeIsolated {
        settleWorkItem = nil
        guard active else { return }
        if CACurrentMediaTime() - lastTick >= 0.13 {
          markEnded()
        } else {
          scheduleSettleCheck()
        }
      }
    }
    settleWorkItem = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.14, execute: work)
  }

  private static func notifyObservers(_ scrolling: Bool) {
    for handler in observers.values {
      handler(scrolling)
    }
  }
}

// MARK: The slip

/// What is open is a slip of paper lifted off the mist, not a tinted bar.
struct SelectionSlip: View {
  var body: some View {
    RoundedRectangle(cornerRadius: 7).fill(Palette.slip)
      .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.line2, lineWidth: 0.5))
      .shadow(color: Palette.shadow.opacity(0.10), radius: 3, y: 1)
  }
}

private struct SlipMark {
  let id: AnyHashable
  let anchor: Anchor<CGRect>
}

private struct SlipKey: PreferenceKey {
  static var defaultValue: SlipMark? { nil }
  static func reduce(value: inout SlipMark?, nextValue: () -> SlipMark?) { value = nextValue() ?? value }
}

extension View {
  /// The selected one among rows or segments says where it is; the `SlipTrack` around them draws the slip there.
  func slipMark(_ id: (some Hashable)?) -> some View {
    anchorPreference(key: SlipKey.self, value: .bounds) { anchor in id.map { SlipMark(id: AnyHashable($0), anchor: anchor) } }
  }
}

/// Draws the one slip behind a run of rows or segments and moves it when another is selected. It does not slide as a
/// piece: the edge ahead arrives first and the other follows, so the slip stretches on the way and gathers at the
/// end, without a bounce. Too far to stretch across, it fades out here and in there.
struct SlipTrack: ViewModifier {
  var axis = Axis.vertical
  @State private var lead: CGFloat = 0
  @State private var trail: CGFloat = 0
  @State private var across: (at: CGFloat, size: CGFloat) = (0, 0)
  @State private var shown: AnyHashable?
  @State private var hops = 0

  private struct Target: Equatable {
    var id: AnyHashable?
    var frame: CGRect?
  }

  func body(content: Content) -> some View {
    content.backgroundPreferenceValue(SlipKey.self) { mark in
      GeometryReader { proxy in
        ZStack(alignment: .topLeading) {
          if shown != nil {
            SelectionSlip()
              .frame(width: axis == .vertical ? across.size : max(0, trail - lead), height: axis == .vertical ? max(0, trail - lead) : across.size)
              .offset(x: axis == .vertical ? across.at : lead, y: axis == .vertical ? lead : across.at)
              .id(hops)
              .transition(.opacity)
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .onChange(of: Target(id: mark?.id, frame: mark.map { proxy[$0.anchor] }), initial: true) { _, target in move(to: target) }
      }
    }
  }

  private func move(to target: Target) {
    guard let id = target.id, let frame = target.frame else {
      // Exit immediately so collapsing a group or filtering rows never leaves a lingering slip behind shifted siblings.
      shown = nil
      return
    }
    let (start, end) = axis == .vertical ? (frame.minY, frame.maxY) : (frame.minX, frame.maxX)
    across = axis == .vertical ? (frame.minX, frame.width) : (frame.minY, frame.height)
    if shown == nil || Motion.reduce {
      (lead, trail) = (start, end)
      withAnimation(Motion.hoverOut) { shown = id }
    } else if shown != id {
      shown = id
      if abs(start - lead) > 6 * max(trail - lead, 1) {
        (lead, trail) = (start, end)
        withAnimation(Motion.hoverOut) { hops += 1 }
      } else {
        let forward = start > lead
        withAnimation(forward ? Motion.behind : Motion.ahead) { lead = start }
        withAnimation(forward ? Motion.ahead : Motion.behind) { trail = end }
      }
    } else if abs(start - lead) > 0.25 || abs(end - trail) > 0.25 {
      // Track the row's animated frame directly so the slip stays locked to it as sibling groups expand or collapse.
      (lead, trail) = (start, end)
    }
  }
}

// MARK: Buttons

enum ButtonKind: String, CaseIterable, Identifiable {
  case primary = "主要", quiet = "安静", key = "方键", danger = "不可撤回"
  var id: Self { self }
}

/// A state a control can be held in for a specimen on the sample page.
enum ControlState: String, CaseIterable, Identifiable {
  case rest = "静止", hover = "悬停", pressed = "按下", focus = "焦点", disabled = "禁用"
  var id: Self { self }
}

/// The app's buttons. Primary stands a little off the page: under the pointer it rises, pressed it lies flat.
/// Quiet buttons and square keys have no ground of their own; under the pointer they gather haze and their words
/// take its colour. All of them give a little when pressed and spring back.
struct Pressable: ButtonStyle {
  let kind: ButtonKind
  var forced: ControlState?
  func makeBody(configuration: Configuration) -> some View { PressableLabel(configuration: configuration, kind: kind, forced: forced) }
}

struct PrimaryButton: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View { PressableLabel(configuration: configuration, kind: .primary) }
}

struct QuietButton: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View { PressableLabel(configuration: configuration, kind: .quiet) }
}

/// The one act that cannot be taken back, such as forgetting: built as the primary button, in rose.
struct DangerButton: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View { PressableLabel(configuration: configuration, kind: .danger) }
}

/// A square key holding one symbol.
struct KeyButton: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View { PressableLabel(configuration: configuration, kind: .key) }
}

private struct PressableLabel: View {
  let configuration: ButtonStyleConfiguration
  let kind: ButtonKind
  var forced: ControlState?
  @State private var over = false
  @Environment(\.isEnabled) private var enabled

  var body: some View {
    let isEnabled = forced == nil ? enabled : forced != .disabled
    let hovered = forced == nil ? over && isEnabled : forced == .hover
    let pressed = (configuration.isPressed && isEnabled) || forced == .pressed
    let focused = forced == .focus
    let filled = kind == .primary || kind == .danger
    let radius: CGFloat = kind == .key ? 8 : filled ? 7 : 6
    let lifted = filled && isEnabled
    configuration.label
      .font(.system(size: kind == .key ? 13 : Metrics.label, weight: .medium))
      .foregroundStyle(ink(hovered, enabled: isEnabled))
      .wivynIconActive(hovered)
      .wivynIconColor(ink(hovered, enabled: isEnabled))
      .padding(.horizontal, kind == .key ? 0 : filled ? 12 : 9)
      .frame(width: kind == .key ? Metrics.key : nil, height: kind == .key ? Metrics.key : filled ? 26 : 24)
      .background(fill(hovered: hovered, pressed: pressed, enabled: isEnabled), in: .rect(cornerRadius: radius))
      .modifier(Haze(
        radius: radius,
        pressed: pressed,
        forced: forced == .hover,
        active: !filled && isEnabled,
        onHoverChange: forced == nil ? { over = $0 } : nil
      ))
      .shadow(color: Palette.shadow.opacity(lifted ? (pressed ? 0 : hovered ? 0.30 : 0.18) : 0), radius: pressed ? 0 : hovered ? 5 : 1.5, y: pressed ? 0 : hovered ? 2.5 : 1)
      .overlay { RoundedRectangle(cornerRadius: radius + 3).strokeBorder(Palette.wisteria.opacity(focused ? 0.55 : 0), lineWidth: 2).padding(-3.5) }
      .contentShape(.rect)
      .scaleEffect(pressed ? Motion.scale(small: kind == .key) : 1)
      .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
      .animation(pressed ? Motion.pressIn : Motion.release, value: pressed)
      .animation(Motion.hoverOut, value: isEnabled)
  }

  private func fill(hovered: Bool, pressed: Bool, enabled: Bool) -> Color {
    switch kind {
    case .primary:
      if !enabled { return Palette.wisteria.opacity(0.36) }
      return pressed ? Palette.wisteriaPressed : hovered ? Palette.wisteriaHover : Palette.wisteria
    case .danger:
      if !enabled { return Palette.rose.opacity(0.36) }
      return pressed || hovered ? Palette.roseInk : Palette.rose
    case .quiet, .key: return .clear
    }
  }

  /// In the haze the words take its colour too.
  private func ink(_ hovered: Bool, enabled: Bool) -> Color {
    switch kind {
    case .primary, .danger: enabled ? Palette.paper : Palette.paper.opacity(0.76)
    case .quiet: !enabled ? Palette.ink4 : hovered ? Palette.wisteriaInk : Palette.ink2
    case .key: !enabled ? Palette.ink4 : hovered ? Palette.wisteriaInk : Palette.ink3
    }
  }
}

/// Only the squeeze, for controls that draw the rest themselves.
struct Squish: ButtonStyle {
  var small = false
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed ? Motion.scale(small: small) : 1)
      .animation(configuration.isPressed ? Motion.pressIn : Motion.release, value: configuration.isPressed)
  }
}
