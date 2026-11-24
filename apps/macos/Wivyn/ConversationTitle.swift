import SwiftUI
import WivynKit

/// What the open conversation is doing, as its title shows it.
enum TitleActivity { case idle, thinking, replying, failed }

extension Session {
  var titleActivity: TitleActivity {
    // Words still arriving are a reply whatever the turn says; the sample transcripts stream without one.
    switch conversation.items.last {
    case .partial(let partial) where partial.live: return .replying
    case .message(let message) where message.role == .wivyn && message.live: return .replying
    default: break
    }
    // Waiting on `ask_owner` is waiting on the owner, not active thinking.
    if waitingAsk != nil { return .idle }
    let turn = conversation.turns.last
    if turn?.status == .failed { return .failed }
    return turn?.status == .pending || (selection.map { isConversationWorking($0) } ?? false) ? .thinking : .idle
  }
}

/// The open conversation's title: a lacquer shuttle whose two ends draw out into points, like the start and finish of
/// a brush stroke, with wisteria ink sealed in them and the words clear in the middle, set in New York italic with Kaiti
/// for Chinese. Thinking, the ink curls and the points stretch and sway a little, out of step; replying, the ink flows along
/// the inside of the rim from left to right and the right point reaches ahead; when the run ends both draw back and
/// still. A failed run drains it grey. Nothing bounces: every change is a slow ease. Under Reduce Motion, or in a
/// background window, each state is held as a still picture.
struct ConversationTitle: View {
  let title: String
  let activity: TitleActivity
  @Environment(Session.self) private var session
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.appearsActive) private var appearsActive
  @Environment(\.colorScheme) private var colorScheme
  @State private var stretch = Stretch()
  @State private var settled = true

  private static let height: CGFloat = 21
  /// Room for the ink at each end, clear of the words.
  private static let seal: CGFloat = 40

  var body: some View {
    let still = reduceMotion || !appearsActive
    TimelineView(.animation(minimumInterval: 1.0 / 60.0, paused: still || (stretch.activity.atRest && settled))) { timeline in
      plate(still ? stretch.still : stretch.levels(at: timeline.date))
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

  private func plate(_ levels: Levels) -> some View {
    let dark = colorScheme == .dark
    let strength = dark ? 1.0 : 0.7
    let optics = session.moodOptics
    let useMood = AtmospherePreferences.shared.moodOpticsEnabled
    let mistTone = useMood ? optics.titleMistColor(dark: dark) : Palette.mist
    let glowTone = useMood ? optics.titleGlowColor(dark: dark) : Palette.glow
    let shapedPhase = levels.phase * (useMood ? optics.cadence : 1.0)
    let pacedLevels = Levels(phase: shapedPhase, stir: levels.stir, flow: levels.flow, grey: levels.grey)
    let shape = TitleShape(pacedLevels)
    return Text(title)
      .font(Typeface.title)
      .tracking(0.5)
      .foregroundStyle(Palette.ink)
      .lineLimit(1)
      .truncationMode(.tail)
      // As wide as the words, up to a limit, past which they are cut.
      .frame(maxWidth: 360)
      .fixedSize()
      .padding(.horizontal, Self.seal)
      .frame(height: Self.height)
      .background {
        // The ink's light, just showing past each point.
        HStack {
          Ellipse().fill(mistTone).frame(width: 22, height: 13)
          Spacer(minLength: 0)
          Ellipse().fill(mistTone).frame(width: 22, height: 13)
        }
        .blur(radius: 8)
        .opacity((0.2 + 0.22 * pacedLevels.stir) * (1 - pacedLevels.grey))
      }
      .background {
        shape.fill(Palette.paper)
          .visualEffect { content, proxy in
            content.colorEffect(ShaderLibrary.titleMist(
              .float2(proxy.size), .float(pacedLevels.phase), .float(pacedLevels.stir), .float(pacedLevels.flow), .float(pacedLevels.grey),
              .float(strength), .color(mistTone), .color(glowTone)))
          }
      }
      .overlay { shape.strokeBorder(rim(pacedLevels, accent: mistTone), lineWidth: 0.75) }
      .overlay {
        // Lacquer catches a little light along its top edge.
        shape.strokeBorder(LinearGradient(colors: [glowTone.opacity(0.18), .clear], startPoint: .top, endPoint: .center), lineWidth: 0.75)
      }
      .overlay {
        // Replying, a gleam travels the rim with the ink inside it.
        if pacedLevels.flow > 0.01 {
          let at = (pacedLevels.phase * 0.22).truncatingRemainder(dividingBy: 1.3) - 0.15
          shape.strokeBorder(
            LinearGradient(stops: [.init(color: .clear, location: at - 0.14), .init(color: glowTone, location: at), .init(color: .clear, location: at + 0.14)], startPoint: .leading, endPoint: .trailing),
            lineWidth: 0.75
          )
          .opacity(0.8 * pacedLevels.flow)
        }
      }
  }

  /// The line is deepest where the ink is, at the ends, and fades to a hairline over the words.
  private func rim(_ levels: Levels, accent: Color) -> LinearGradient {
    let end = accent.opacity((0.5 + 0.35 * levels.stir) * (1 - 0.6 * levels.grey))
    let shoulder = accent.opacity(0.22 + 0.15 * levels.stir)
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

/// Flat along the words, and at each end drawn out into a fine point the way a brush stroke ends: full at the shoulder,
/// then hollowing to the tip. The upper flank comes in sooner than the lower, so each point flicks a little, and the
/// two points can reach out and lift, each on its own, which is what makes the outline move.
private struct TitleShape: InsettableShape {
  var reach: (left: CGFloat, right: CGFloat)
  var lift: (left: CGFloat, right: CGFloat)
  var inset: CGFloat = 0
  /// How long each end takes to come to its point at rest.
  static let taper: CGFloat = 27
  /// The room each point keeps to reach into.
  static let margin: CGFloat = 5

  init(_ levels: Levels) {
    let t = levels.phase
    // Out of step, so the two ends never move as one; a reply draws the right point ahead.
    reach = (CGFloat(2.6 * levels.stir * (0.5 + 0.5 * sin(t * 0.9))), CGFloat(2.6 * levels.stir * (0.5 + 0.5 * sin(t * 0.9 + 1.4)) + 3 * levels.flow))
    // At rest the left point sits a hair high and the right a hair low, so the line has a flow to it.
    lift = (CGFloat(0.8 + 1.4 * levels.stir * sin(t * 0.7)), CGFloat(-0.8 - 1.4 * levels.stir * sin(t * 0.7 + 1.1)))
  }

  func inset(by amount: CGFloat) -> TitleShape {
    var shape = self
    shape.inset += amount
    return shape
  }

  func path(in rect: CGRect) -> Path {
    let half = rect.height / 2
    let shoulder = TitleShape.margin + TitleShape.taper
    // The half-height at `s` along the taper, 0 at the tip and 1 at the shoulder, where it meets the flat sides level.
    func flank(_ s: CGFloat, hollow: CGFloat) -> CGFloat {
      let smooth = s * s * (3 - 2 * s)
      return max(0, half * pow(smooth, hollow) - inset)
    }
    func end(_ side: CGFloat) -> (top: [CGPoint], bottom: [CGPoint]) {
      let reach = side < 0 ? self.reach.left : self.reach.right, lift = side < 0 ? self.lift.left : self.lift.right
      let tipX = side < 0 ? rect.minX + TitleShape.margin - reach : rect.maxX - TitleShape.margin + reach
      let shoulderX = side < 0 ? rect.minX + shoulder : rect.maxX - shoulder
      var top: [CGPoint] = [], bottom: [CGPoint] = []
      for step in 0...28 {
        let s = CGFloat(step) / 28
        let x = tipX + (shoulderX - tipX) * s
        // The point lifts; the lift fades out toward the shoulder so the sides stay level.
        let centre = rect.midY - lift * (1 - s) * (1 - s)
        top.append(CGPoint(x: x, y: centre - flank(s, hollow: 0.42)))
        bottom.append(CGPoint(x: x, y: centre + flank(s, hollow: 0.56)))
      }
      return (top, bottom)
    }
    let left = end(-1), right = end(1)
    // One outline: `addLines` would start a new subpath for each run, so the points are joined one by one.
    let outline = left.top + right.top.reversed() + right.bottom + left.bottom.reversed()
    var path = Path()
    path.move(to: outline[0])
    for point in outline.dropFirst() { path.addLine(to: point) }
    path.closeSubpath()
    return path
  }
}
