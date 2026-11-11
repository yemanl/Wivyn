import SwiftUI
import WivynKit

/// What the open conversation is doing, as its title shows it.
enum TitleActivity { case idle, thinking, replying, failed }

extension Session {
  var titleActivity: TitleActivity {
    // Words still arriving are a reply whatever the turn says; the sample transcripts stream without one.
    if case .partial(let partial) = conversation.items.last, partial.live { return .replying }
    let turn = conversation.turns.last
    if turn?.status == .failed { return .failed }
    return turn?.status == .pending || (selection.map { working.contains($0) } ?? false) ? .thinking : .idle
  }
}

/// The open conversation's title: a lacquer capsule with wisteria ink sealed in its two ends and the words clear in
/// the middle. Thinking, the ink curls slowly and reaches a little further in; replying, it flows along the inside of
/// the rim from left to right; when the run ends it draws back into the ends and stills. A failed run drains it grey.
/// Nothing bounces: every change is a slow ease. Under Reduce Motion, or in a background window, each state is held
/// as a still picture.
struct ConversationTitle: View {
  let title: String
  let activity: TitleActivity
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.appearsActive) private var appearsActive
  @Environment(\.colorScheme) private var colorScheme
  @State private var stretch = Stretch()
  @State private var settled = true

  private static let height: CGFloat = 26
  /// Room for the ink at each end, clear of the words.
  private static let seal: CGFloat = 40

  var body: some View {
    let still = reduceMotion || !appearsActive
    TimelineView(.animation(paused: still || (stretch.activity.atRest && settled))) { timeline in
      capsule(still ? stretch.still : stretch.levels(at: timeline.date))
    }
    .onChange(of: activity, initial: true) { _, activity in
      guard activity != stretch.activity else { return }
      stretch = stretch.heading(for: activity, at: .now)
      settled = false
      let started = stretch.start
      // By then the ink has eased to a stop; the timeline stops drawing.
      Task {
        try? await Task.sleep(for: .seconds(5))
        if stretch.start == started { settled = true }
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(title)
    .accessibilityValue(activity.spoken)
  }

  private func capsule(_ levels: Levels) -> some View {
    let strength = colorScheme == .dark ? 1.0 : 0.7
    return Text(title)
      .font(.system(size: Metrics.ui, weight: .medium))
      .tracking(0.3)
      .foregroundStyle(Palette.ink)
      .lineLimit(1)
      .truncationMode(.tail)
      // As wide as the words, up to a limit, past which they are cut.
      .frame(maxWidth: 360)
      .fixedSize()
      .padding(.horizontal, Self.seal)
      .frame(height: Self.height)
      .background {
        // The ink's light, just showing past the rim at each end.
        HStack {
          Circle().fill(Palette.mist)
          Spacer(minLength: 0)
          Circle().fill(Palette.mist)
        }
        .blur(radius: 9)
        .opacity((0.22 + 0.2 * levels.stir) * (1 - levels.grey))
      }
      .background {
        Capsule().fill(Palette.paper)
          .visualEffect { content, proxy in
            content.colorEffect(ShaderLibrary.titleMist(
              .float2(proxy.size), .float(levels.phase), .float(levels.stir), .float(levels.flow), .float(levels.grey),
              .float(strength), .color(Palette.mist), .color(Palette.glow)))
          }
      }
      .overlay { Capsule().strokeBorder(rim(levels), lineWidth: 0.75) }
      .overlay {
        // A lacquer surface catches a little light along its top edge.
        Capsule().strokeBorder(LinearGradient(colors: [Palette.glow.opacity(0.14), .clear], startPoint: .top, endPoint: .center), lineWidth: 0.75)
      }
      .overlay {
        // Replying, a gleam travels the rim with the ink inside it.
        if levels.flow > 0.01 {
          let at = (levels.phase * 0.22).truncatingRemainder(dividingBy: 1.3) - 0.15
          Capsule().strokeBorder(
            LinearGradient(stops: [.init(color: .clear, location: at - 0.14), .init(color: Palette.glow, location: at), .init(color: .clear, location: at + 0.14)], startPoint: .leading, endPoint: .trailing),
            lineWidth: 0.75
          )
          .opacity(0.8 * levels.flow)
        }
      }
  }

  /// The line is deepest where the ink is, at the ends, and fades to a hairline over the words.
  private func rim(_ levels: Levels) -> LinearGradient {
    let end = Palette.wisteria.opacity((0.5 + 0.35 * levels.stir) * (1 - 0.6 * levels.grey))
    let shoulder = Palette.wisteria.opacity(0.22 + 0.15 * levels.stir)
    return LinearGradient(stops: [
      .init(color: end, location: 0), .init(color: shoulder, location: 0.16), .init(color: Palette.line2, location: 0.36),
      .init(color: Palette.line2, location: 0.64), .init(color: shoulder, location: 0.84), .init(color: end, location: 1),
    ], startPoint: .leading, endPoint: .trailing)
  }
}

private extension TitleActivity {
  var atRest: Bool { self == .idle || self == .failed }
  var spoken: String {
    switch self {
    case .idle: ""
    case .thinking: "正在思考"
    case .replying: "正在回复"
    case .failed: "这一轮出错了"
    }
  }
  /// How fast the ink's clock runs.
  var speed: Double {
    switch self {
    case .thinking: 1
    case .replying: 1.3
    case .idle, .failed: 0
    }
  }
}

/// Where the ink stands: its own clock, how far it is stirred, how much of it streams along the rim, how grey it is.
private struct Levels {
  var phase = 0.0, stir = 0.0, flow = 0.0, grey = 0.0
}

/// The motion since the activity last changed: where every level stood then, and what it eases toward.
private struct Stretch {
  var start = Date.distantPast
  var activity = TitleActivity.idle
  var from = Levels()
  var fromSpeed = 0.0
  /// How long the clock takes to come up to speed or run down, in seconds.
  private static let spin = 1.2

  func heading(for next: TitleActivity, at date: Date) -> Stretch {
    Stretch(start: date, activity: next, from: levels(at: date), fromSpeed: speed(at: date))
  }

  private var target: Levels {
    switch activity {
    case .idle: Levels()
    case .thinking: Levels(stir: 1)
    case .replying: Levels(stir: 0.45, flow: 1)
    case .failed: Levels(grey: 1)
    }
  }

  /// Each state as one still picture: under Reduce Motion, and in a window in the background.
  var still: Levels {
    var levels = target
    levels.phase = from.phase
    return levels
  }

  private func speed(at date: Date) -> Double {
    let elapsed = max(0, date.timeIntervalSince(start))
    return activity.speed + (fromSpeed - activity.speed) * exp(-elapsed / Stretch.spin)
  }

  func levels(at date: Date) -> Levels {
    let elapsed = max(0, date.timeIntervalSince(start))
    let target = target
    let ease = { (target: Double, from: Double, seconds: Double) in target + (from - target) * exp(-elapsed / seconds) }
    // The clock is the integral of its easing speed, so it slows to a stop instead of halting.
    let speed = activity.speed
    let phase = from.phase + speed * elapsed + (fromSpeed - speed) * Stretch.spin * (1 - exp(-elapsed / Stretch.spin))
    // Drawing back into the ends is slower than reaching out.
    return Levels(
      phase: phase,
      stir: ease(target.stir, from.stir, target.stir > from.stir ? 0.8 : 1.2),
      flow: ease(target.flow, from.flow, target.flow > from.flow ? 0.6 : 1.0),
      grey: ease(target.grey, from.grey, 0.6)
    )
  }
}
