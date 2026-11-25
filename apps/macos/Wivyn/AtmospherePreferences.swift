import AppKit
import Foundation
import Observation
import QuartzCore
import SwiftUI
import WivynKit

/// Qualitative optical expression derived from Wivyn's real mind state (`MindDay.Tone`, `MindState`, and hour).
/// Never exposes raw numeric mood figures; translates her lived tone into restrained warmth and motion cadence.
struct MoodOpticsProfile: Equatable {
  /// 0 = cool reflective wisteria, 0.5 = canonical wisteria mist, 1 = warm moonlit ivory-violet.
  var warmth: Double = 0.52
  /// Motion pacing multiplier for title ink flow and optical particle cadence.
  var cadence: Double = 0.96

  static let neutral = MoodOpticsProfile(warmth: 0.50, cadence: 1.0)

  static func resolve(tone: MindDay.Tone?, state: MindState, date: Date = .now) -> MoodOpticsProfile {
    var warmth: Double
    var cadence: Double
    switch tone {
    case .bright:
      warmth = 0.84
      cadence = 1.08
    case .low:
      warmth = 0.24
      cadence = 0.78
    case .even, nil:
      warmth = 0.52
      cadence = 0.96
    }

    if state == .sleeping {
      warmth = min(1, warmth + 0.10)
      cadence *= 0.62
    } else if state == .exploring {
      cadence *= 1.12
    }

    // Late-night hours settle the cadence slightly and add a touch of lamp-lit warmth.
    let hour = Calendar.current.component(.hour, from: date)
    if hour >= 22 || hour < 5 {
      warmth = min(1, warmth + 0.07)
      cadence *= 0.90
    }
    return MoodOpticsProfile(warmth: warmth, cadence: cadence)
  }

  func titleMistColor(dark: Bool) -> Color {
    // Stay strictly inside the wisteria hue corridor (284°–302°): reflective iris to soft orchid.
    let hue = 293.0 + (warmth - 0.5) * 18.0
    return Color(nsColor: .oklch((
      dark ? 0.60 + (warmth - 0.5) * 0.06 : 0.56 + (warmth - 0.5) * 0.04,
      dark ? 0.165 : 0.145,
      hue
    )))
  }

  func titleGlowColor(dark: Bool) -> Color {
    // Pearlescent moonlight shimmer (low chroma <= 0.045, strictly inside wisteria/violet-pearl family).
    let pearlLift = max(0, (warmth - 0.5) * 2.0)
    let hue = 292.0 + pearlLift * 10.0
    let chroma = dark ? (0.060 - pearlLift * 0.038) : (0.085 - pearlLift * 0.040)
    return Color(nsColor: .oklch((dark ? 0.90 + pearlLift * 0.04 : 0.78 + pearlLift * 0.05, chroma, hue)))
  }
}

/// Persisted owner preferences for Wivyn Desktop's warmth, circadian light, acoustics, haptics, and editorial touches.
@MainActor @Observable
final class AtmospherePreferences {
  static let shared = AtmospherePreferences()

  private enum Keys {
    static let circadian = "atmosphere.circadianLight"
    static let moodOptics = "atmosphere.moodOptics"
    static let editorial = "atmosphere.editorial"
    static let soundEnabled = "atmosphere.soundEnabled"
    static let soundProfile = "atmosphere.soundProfile"
    static let soundVolume = "atmosphere.soundVolume"
    static let hapticsEnabled = "atmosphere.hapticsEnabled"
  }

  var circadianLightEnabled: Bool {
    didSet { persist(circadianLightEnabled, forKey: Keys.circadian) }
  }

  var moodOpticsEnabled: Bool {
    didSet { persist(moodOpticsEnabled, forKey: Keys.moodOptics) }
  }

  var editorialEnabled: Bool {
    didSet { persist(editorialEnabled, forKey: Keys.editorial) }
  }

  var soundEnabled: Bool {
    didSet {
      persist(soundEnabled, forKey: Keys.soundEnabled)
      WivynSoundEngine.shared.soundEnabled = soundEnabled
    }
  }

  var soundProfile: WivynSoundEngine.Profile {
    didSet {
      persist(soundProfile.rawValue, forKey: Keys.soundProfile)
      WivynSoundEngine.shared.profile = soundProfile
    }
  }

  var soundVolume: Double {
    didSet {
      persist(soundVolume, forKey: Keys.soundVolume)
      WivynSoundEngine.shared.volume = soundVolume
    }
  }

  var hapticsEnabled: Bool {
    didSet {
      persist(hapticsEnabled, forKey: Keys.hapticsEnabled)
      WivynSoundEngine.shared.hapticEnabled = hapticsEnabled
    }
  }

  private init() {
    let defaults = UserDefaults.standard
    let isolated = Session.isolatedTest
    self.circadianLightEnabled = isolated ? true : (defaults.object(forKey: Keys.circadian) as? Bool ?? true)
    self.moodOpticsEnabled = isolated ? true : (defaults.object(forKey: Keys.moodOptics) as? Bool ?? true)
    self.editorialEnabled = isolated ? true : (defaults.object(forKey: Keys.editorial) as? Bool ?? true)
    self.soundEnabled = isolated ? false : (defaults.object(forKey: Keys.soundEnabled) as? Bool ?? true)
    self.soundProfile = isolated
      ? .hapticOnly
      : (defaults.string(forKey: Keys.soundProfile).flatMap(WivynSoundEngine.Profile.init(rawValue:)) ?? .paperWood)
    self.soundVolume = isolated ? 0.5 : (defaults.object(forKey: Keys.soundVolume) as? Double ?? 0.70)
    self.hapticsEnabled = isolated ? false : (defaults.object(forKey: Keys.hapticsEnabled) as? Bool ?? true)

    let engine = WivynSoundEngine.shared
    engine.soundEnabled = self.soundEnabled
    engine.profile = self.soundProfile
    engine.volume = self.soundVolume
    engine.hapticEnabled = self.hapticsEnabled
  }

  private func persist(_ value: Any, forKey key: String) {
    guard !Session.isolatedTest else { return }
    UserDefaults.standard.set(value, forKey: key)
  }
}

/// Shared circadian color accents for specular bevels, status beacons, and quiet time indicators.
/// Strictly disciplined within Wivyn's wisteria-to-pearl-moonlight family (zero muddy yellow).
enum CircadianOptics {
  static func currentHour(from date: Date = .now) -> Double {
    let comps = Calendar.current.dateComponents([.hour, .minute], from: date)
    return Double(comps.hour ?? 12) + Double(comps.minute ?? 0) / 60.0
  }

  static func rimTint(for hour: Double, dark: Bool) -> Color {
    switch hour {
    case 5..<10.5:
      // Dawn pearl-lavender
      Color(light: (0.74, 0.065, 294), dark: (0.80, 0.060, 294))
    case 10.5..<16.5:
      // Clear daylight wisteria
      Color(light: (0.72, 0.070, 290), dark: (0.78, 0.075, 292))
    case 16.5..<20.5:
      // Dusk rose-wisteria
      Color(light: (0.70, 0.075, 304), dark: (0.78, 0.080, 304))
    default:
      // Quiet midnight moonlit silver-violet
      Color(light: (0.72, 0.055, 286), dark: (0.86, 0.045, 288))
    }
  }

  /// Unified moonlit wisteria-pearl dot color for presence whispers and wake beacons.
  static let pearlBeacon = Color(light: (0.56, 0.145, 294), dark: (0.84, 0.085, 294))
}

/// Quiet moonlit wisteria-pearl beacon beside 「心智」 in the sidebar when an unseen waking presence line awaits.
/// Driven directly on Core Animation's Render Server (`CABasicAnimation`) for 0% main-thread CPU at 120fps.
struct SidebarWakeBeacon: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.appearsActive) private var appearsActive
  @Environment(\.colorScheme) private var colorScheme

  var body: some View {
    SidebarWakeBeaconLayerView(
      dark: colorScheme == .dark,
      animating: !reduceMotion && appearsActive
    )
    .frame(width: 16, height: 16)
    .accessibilityLabel("刚睡醒，留了句话给你")
  }
}

private struct SidebarWakeBeaconLayerView: NSViewRepresentable {
  let dark: Bool
  let animating: Bool

  func makeNSView(context: Context) -> BeaconHostView { BeaconHostView() }

  func updateNSView(_ view: BeaconHostView, context: Context) {
    view.configure(dark: dark, animating: animating)
  }

  static func dismantleNSView(_ view: BeaconHostView, coordinator: ()) {
    view.stop()
  }

  @MainActor
  final class BeaconHostView: NSView {
    private static let animKey = "wivyn.wakeBeacon.breath"
    private let haloLayer = CAGradientLayer()
    private let coreLayer = CALayer()
    private let glintLayer = CALayer()
    private var isDark = false
    private var isAnimating = false

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override init(frame frameRect: NSRect) {
      super.init(frame: frameRect)
      wantsLayer = true
      layer?.backgroundColor = nil

      haloLayer.type = .radial
      haloLayer.startPoint = CGPoint(x: 0.5, y: 0.5)
      haloLayer.endPoint = CGPoint(x: 1, y: 1)
      haloLayer.locations = [0, 0.42, 0.78, 1]
      haloLayer.frame = CGRect(x: 0, y: 0, width: 16, height: 16)

      coreLayer.frame = CGRect(x: 5.5, y: 5.5, width: 5, height: 5)
      coreLayer.cornerRadius = 2.5

      glintLayer.frame = CGRect(x: 6.9, y: 6.9, width: 2.2, height: 2.2)
      glintLayer.cornerRadius = 1.1

      layer?.addSublayer(haloLayer)
      layer?.addSublayer(coreLayer)
      layer?.addSublayer(glintLayer)
      applyAppearance()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidChangeEffectiveAppearance() {
      super.viewDidChangeEffectiveAppearance()
      applyAppearance()
    }

    func configure(dark: Bool, animating: Bool) {
      let darkChanged = isDark != dark
      let animChanged = isAnimating != animating
      isDark = dark
      isAnimating = animating
      if darkChanged { applyAppearance() }
      if darkChanged || animChanged { syncAnimation() }
    }

    func stop() {
      haloLayer.removeAnimation(forKey: Self.animKey)
      coreLayer.removeAnimation(forKey: Self.animKey)
      glintLayer.removeAnimation(forKey: Self.animKey)
    }

    private func applyAppearance() {
      effectiveAppearance.performAsCurrentDrawingAppearance {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let pearl = NSColor(CircadianOptics.pearlBeacon)
        let haloPeak: CGFloat = isDark ? 0.36 : 0.24
        haloLayer.colors = [
          pearl.withAlphaComponent(haloPeak).cgColor,
          pearl.withAlphaComponent(haloPeak * 0.72).cgColor,
          pearl.withAlphaComponent(haloPeak * 0.18).cgColor,
          pearl.withAlphaComponent(0).cgColor,
        ]
        coreLayer.backgroundColor = pearl.cgColor
        glintLayer.backgroundColor = NSColor(Palette.pureWhite).cgColor
        glintLayer.isHidden = !isDark
        CATransaction.commit()
      }
    }

    private func syncAnimation() {
      stop()
      guard isAnimating else {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        haloLayer.opacity = 0.85
        coreLayer.opacity = 0.96
        glintLayer.opacity = 0.55
        CATransaction.commit()
        return
      }

      let halfPeriod = (Double.pi / 1.7) * max(Motion.slow, 0.01)
      let timing = CAMediaTimingFunction(name: .easeInEaseOut)

      func addPulse(to target: CALayer, from: Float, to: Float) {
        let anim = CABasicAnimation(keyPath: "opacity")
        anim.fromValue = from
        anim.toValue = to
        anim.duration = halfPeriod
        anim.autoreverses = true
        anim.repeatCount = .infinity
        anim.timingFunction = timing
        anim.isRemovedOnCompletion = false
        target.opacity = to
        target.add(anim, forKey: Self.animKey)
      }

      addPulse(to: haloLayer, from: 0.12, to: 1.0)
      addPulse(to: coreLayer, from: 0.78, to: 1.0)
      if isDark {
        addPulse(to: glintLayer, from: 0.08, to: 0.65)
      }
    }
  }
}

/// Real 820-grain optical particle renderer with smooth OKLCH mood modulation inside the wisteria-pearl spectrum.
struct MoodParticleCanvas: View {
  let frame: AgentParticleGeometry.Frame
  let dark: Bool
  let valence: Double
  let arousal: Double
  var side: CGFloat = 24

  var body: some View {
    Canvas { context, size in
      context.withCGContext { ctx in
        let pearlMix = max(0, min(1, (valence - 0.35) / 0.65))
        let hueShift = (valence - 0.5) * 16.0
        let silverColor = NSColor.oklch((
          dark ? 0.985 : 0.945,
          dark ? 0.012 + pearlMix * 0.016 : 0.025 + pearlMix * 0.018,
          290.0 + pearlMix * 10.0
        ))
        let rimColor = NSColor.oklch((
          dark ? 0.88 : 0.58,
          0.075 + arousal * 0.045,
          292.0 + hueShift
        ))

        ctx.saveGState()
        ctx.translateBy(x: size.width / 2, y: size.height / 2)
        ctx.scaleBy(x: side / Metrics.agentOpticalSide, y: side / Metrics.agentOpticalSide)

        for batch in frame.batches {
          let body = NSColor.oklch((
            dark ? 0.64 + Double(batch.layer) * 0.075 : 0.37 + Double(batch.layer) * 0.025,
            dark ? 0.105 : 0.135,
            293.0 + hueShift
          ))
          let s = batch.silver * (dark ? 1.0 : 0.76)
          let fill: CGColor = s < 0.74
            ? AgentOptics.blend(body, rimColor, s / 0.74)
            : AgentOptics.blend(rimColor, silverColor, (s - 0.74) / 0.26)
          ctx.setFillColor(fill)
          ctx.setAlpha(batch.alpha)
          ctx.addPath(batch.path)
          ctx.fillPath()
        }

        if let corona = CGGradient(
          colorsSpace: CGColorSpace(name: CGColorSpace.sRGB),
          colors: [
            silverColor.withAlphaComponent(0.84).cgColor,
            silverColor.withAlphaComponent(0.14).cgColor,
            silverColor.withAlphaComponent(0).cgColor,
          ] as CFArray,
          locations: [0, 0.32, 1]
        ) {
          for glint in frame.glints {
            ctx.setAlpha(glint.strength)
            ctx.drawRadialGradient(
              corona,
              startCenter: glint.position,
              startRadius: 0,
              endCenter: glint.position,
              endRadius: glint.radius,
              options: []
            )
          }
        }
        ctx.restoreGState()
      }
    }
    .frame(width: side, height: side)
    .accessibilityHidden(true)
  }
}
