import AppKit
import Foundation
import Observation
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
    let hue = 292.0 + (warmth - 0.5) * 40.0
    return Color(nsColor: .oklch((
      dark ? 0.60 + (warmth - 0.5) * 0.09 : 0.56 + (warmth - 0.5) * 0.05,
      dark ? 0.175 - max(0, warmth - 0.5) * 0.035 : 0.145,
      hue
    )))
  }

  func titleGlowColor(dark: Bool) -> Color {
    let warmMix = max(0, (warmth - 0.56) / 0.44)
    let hue = warmMix > 0.05 ? 76.0 : (dark ? 300.0 : 296.0)
    let chroma = warmMix > 0.05 ? (0.04 + warmMix * 0.095) : (dark ? 0.075 : 0.090)
    return Color(nsColor: .oklch((dark ? 0.89 + warmMix * 0.03 : 0.77 + warmMix * 0.04, chroma, hue)))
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

/// Non-observable pointer holder so StartPage hover parallax costs zero SwiftUI view redraws.
@MainActor final class CircadianPointerAnchor {
  var point = CGPoint(x: -1, y: -1)
}

/// Shared circadian color accents for borders, status dots, and quiet time indicators.
enum CircadianOptics {
  static func currentHour(from date: Date = .now) -> Double {
    let comps = Calendar.current.dateComponents([.hour, .minute], from: date)
    return Double(comps.hour ?? 12) + Double(comps.minute ?? 0) / 60.0
  }

  static func rimTint(for hour: Double, dark: Bool) -> Color {
    switch hour {
    case 5..<10.5:
      Color(light: (0.76, 0.08, 78), dark: (0.80, 0.07, 82))
    case 10.5..<16.5:
      Palette.wisteria.opacity(dark ? 0.45 : 0.35)
    case 16.5..<20.5:
      Color(light: (0.68, 0.11, 32), dark: (0.78, 0.10, 34))
    default:
      Color(light: (0.60, 0.09, 290), dark: (0.88, 0.09, 76))
    }
  }
}

/// Quiet warm door-crack light beside 「心智」 in the sidebar when an unseen waking presence line awaits.
struct SidebarWakeBeacon: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private let tint = Color(light: (0.68, 0.10, 74), dark: (0.91, 0.09, 78))

  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 24.0, paused: reduceMotion)) { timeline in
      let t = timeline.date.timeIntervalSinceReferenceDate
      let breath = reduceMotion ? 0.85 : (0.52 + 0.48 * sin(t * 1.8))
      ZStack {
        Circle()
          .fill(tint.opacity(0.34 * breath))
          .frame(width: 14, height: 14)
          .blur(radius: 3)
        Circle()
          .fill(tint.opacity(0.68 + 0.32 * breath))
          .frame(width: 5, height: 5)
      }
      .frame(width: 16, height: 16)
    }
    .accessibilityLabel("刚睡醒，留了句话给你")
  }
}

/// Real 820-grain optical particle renderer with smooth OKLCH mood color-temperature modulation (used by MindPage sleep core).
struct MoodParticleCanvas: View {
  let frame: AgentParticleGeometry.Frame
  let dark: Bool
  let valence: Double
  let arousal: Double
  var side: CGFloat = 24

  var body: some View {
    Canvas { context, size in
      context.withCGContext { ctx in
        let warmMix = max(0, min(1, (valence - 0.35) / 0.65))
        let hueShift = (valence - 0.5) * 28.0
        let silverColor = NSColor.oklch((
          dark ? 0.985 : 0.94,
          dark ? 0.012 + warmMix * 0.055 : 0.030 + warmMix * 0.045,
          warmMix > 0.35 ? 78.0 : 286.0
        ))
        let rimColor = NSColor.oklch((
          dark ? 0.88 : 0.58,
          0.075 + arousal * 0.05,
          290.0 + hueShift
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
