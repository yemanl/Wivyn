import AppKit
import SwiftUI

/// 藤雾 (Wisteria Mist), light and dark (docs/design/README.md#tokens). Every colour in the app comes from here.
///
/// Values are OKLCH (lightness, chroma, hue) so that steps are even to the eye, with Radix's step roles: grounds,
/// interactive fills, hairlines, then text. Both themes stay in the wisteria family (hue 288–302); the owner rejected
/// pink (hue 325) and colourless dark greys.
/// - Light, 藤雾: a violet mist, never white. Grounds at L 0.93–0.98, softened by lightness rather than by warming the
///   hue, with violet-black ink.
/// - Dark, 漆夜 (lacquer night): a flat ink-violet near-black, like lacquer, with just enough chroma (≈0.024) to read
///   as violet and no glow or gradient; headings and emphasis sit in calm moonlit silver (`ink`), long-form reading
///   and input prose settle a step softer (`inkBody`) to prevent halation on deep lacquer, and secondary copy steps
///   evenly down in violet-grey; wisteria muted and kept to a few small marks. Layers separate by lightness steps of
///   ≈0.03, hairlines do the rest.
/// Every reading pair is at least 4.5:1; `ink4`, used only for timestamps and placeholders, is at least 3.4:1.
enum Palette {
  // Grounds, from farthest to nearest.
  static let canvas = Color(light: (0.938, 0.013, 302), dark: (0.140, 0.022, 298))
  static let paper = Color(light: (0.974, 0.007, 302), dark: (0.172, 0.024, 298))
  static let surface = Color(light: (0.986, 0.005, 302), dark: (0.205, 0.026, 298))
  /// Elevated selection capsule (`SelectionSlip` in `Choice` and sidebar): distinct from `well` (0.190) in dark mode.
  static let slip = Color(light: (0.986, 0.005, 302), dark: (0.258, 0.030, 298))

  // Interactive fills.
  static let well = Color(light: (0.954, 0.011, 302), dark: (0.190, 0.025, 298))
  static let hover = Color(light: (0.942, 0.015, 302), dark: (0.218, 0.027, 298))
  static let select = Color(light: (0.905, 0.030, 296), dark: (0.250, 0.036, 298))
  /// Code block selection: a step deeper than `select` so highlights read clearly on the `well` ground.
  static let codeSelect = Color(light: (0.855, 0.060, 296), dark: (0.305, 0.055, 298))

  // Hairlines.
  static let lineSoft = Color(light: (0.935, 0.014, 302), dark: (0.205, 0.022, 298))
  static let line = Color(light: (0.898, 0.020, 302), dark: (0.255, 0.026, 298))
  static let line2 = Color(light: (0.848, 0.028, 302), dark: (0.315, 0.030, 298))

  // Text: emphasis/titles, reading body, secondary, labels, timestamps and placeholders.
  static let ink = Color(light: (0.205, 0.032, 296), dark: (0.715, 0.012, 296))
  static let inkBody = Color(light: (0.220, 0.032, 296), dark: (0.660, 0.014, 298))
  static let ink2 = Color(light: (0.380, 0.034, 298), dark: (0.600, 0.018, 299))
  static let ink3 = Color(light: (0.495, 0.032, 300), dark: (0.558, 0.021, 300))
  static let ink4 = Color(light: (0.575, 0.028, 302), dark: (0.518, 0.023, 300))

  // Prose inline code & blockquote accents (whisper-light wisteria mist).
  static let codeFill = Color(light: (0.955, 0.017, 296), dark: (0.218, 0.030, 298))
  static let codeBorder = Color(light: (0.905, 0.028, 295), dark: (0.285, 0.038, 298))
  static let codeInk = Color(light: (0.370, 0.090, 293), dark: (0.668, 0.050, 294))
  static let quoteFill = Color(light: (0.960, 0.011, 298), dark: (0.192, 0.025, 298))
  static let quoteBar = Color(light: (0.720, 0.078, 295), dark: (0.480, 0.072, 296))

  // Wisteria, the accent. In the dark it is muted, used only for small marks.
  static let wisteria = Color(light: (0.505, 0.140, 292), dark: (0.660, 0.090, 295))
  static let wisteriaHover = Color(light: (0.460, 0.135, 292), dark: (0.710, 0.085, 295))
  static let wisteriaPressed = Color(light: (0.420, 0.125, 292), dark: (0.610, 0.088, 295))
  static let wisteriaSoft = Color(light: (0.915, 0.034, 296), dark: (0.232, 0.034, 298))
  static let wisteriaSoftHover = Color(light: (0.895, 0.042, 295), dark: (0.260, 0.040, 298))
  static let wisteriaInk = Color(light: (0.430, 0.125, 292), dark: (0.662, 0.060, 295))
  static let petal = Color(light: (0.690, 0.095, 296), dark: (0.640, 0.075, 296))
  /// The ink sealed in the title's ends: the one place the dark theme lets wisteria run deep, and the light it holds.
  static let mist = Color(light: (0.560, 0.150, 292), dark: (0.600, 0.180, 293))
  static let glow = Color(light: (0.760, 0.090, 296), dark: (0.880, 0.075, 300))
  /// A narrow silver reflection with a violet tail, carried only by the working sidebar vine.
  static let sidebarWorkLight = Color(light: (0.720, 0.125, 290), dark: (0.800, 0.110, 290))
  static let sidebarWorkSilver = Color(light: (0.950, 0.025, 285), dark: (0.975, 0.022, 285))

  /// Agent grains: deep violet by day, cold violet with silver highlights by night.
  static func agentBody(dark: Bool, layer: Int) -> NSColor {
    .oklch(dark ? (0.65 + Double(layer) * 0.080, 0.105, 294) : (0.365 + Double(layer) * 0.022, 0.14, 292))
  }
  static func agentRim(dark: Bool) -> NSColor {
    .oklch(dark ? (0.89, 0.065, 287) : (0.59, 0.135, 290))
  }
  static func agentSilver(dark: Bool) -> NSColor {
    .oklch(dark ? (0.995, 0.009, 285) : (0.935, 0.032, 286))
  }
  static let agentFlowLight = Color(light: (0.720, 0.125, 290), dark: (0.800, 0.110, 290))
  static let agentFlowSilver = Color(light: (0.950, 0.025, 285), dark: (0.975, 0.022, 285))

  // The thumb of a switch: white by day, calm silver at night.
  static let thumb = Color(light: (0.995, 0.003, 302), dark: (0.865, 0.010, 296))

  // States: waiting, done, failed.
  static let fog = Color(light: (0.550, 0.055, 275), dark: (0.680, 0.048, 275))
  static let moss = Color(light: (0.500, 0.070, 155), dark: (0.680, 0.064, 160))
  static let rose = Color(light: (0.540, 0.140, 10), dark: (0.675, 0.100, 10))
  static let roseSoft = Color(light: (0.935, 0.025, 10), dark: (0.270, 0.045, 5))
  static let roseInk = Color(light: (0.460, 0.120, 10), dark: (0.735, 0.072, 10))


  /// A project's seal: one of a few muted hues, picked by its name, so each project keeps a colour of its own.
  static func seal(_ name: String) -> Color {
    let hues: [Double] = [292, 262, 232, 196, 155, 68, 18]
    let hue = hues[Int(name.unicodeScalars.reduce(UInt32(0)) { ($0 &* 31) &+ $1.value } % UInt32(hues.count))]
    return Color(light: (0.60, 0.085, hue), dark: (0.64, 0.075, hue))
  }

  /// The inks of the wisteria plate (`Wisteria.swift`), at full strength; the page draws them faint and the light
  /// brings them up. Tones 2–7 are blossom from haze to heart, 8 and 9 leaves, `g` the specks the night photograph
  /// had: ivory in the dark, like the words there, and plain blossom by day.
  static func bloom(_ tone: Character, dark: Bool) -> NSColor {
    let step = Double(min(7, max(2, tone.wholeNumberValue ?? 4)) - 2) / 5
    let value: Color.OKLCH = switch (tone, dark) {
    case ("8", false): (0.640, 0.050, 155)
    case ("9", false): (0.540, 0.060, 155)
    case ("8", true): (0.400, 0.040, 160)
    case ("9", true): (0.500, 0.050, 160)
    case ("g", true): (0.840, 0.050, 85)
    case (_, false): (0.760 - 0.340 * step, 0.055 + 0.085 * step, 296 - 4 * step)
    case (_, true): (0.300 + 0.380 * step, 0.035 + 0.055 * step, 298 - 3 * step)
    }
    return .oklch(value)
  }

  /// Shadows and the veil behind a floating panel stay dark in both themes.
  static let shadow = Color(light: (0.270, 0.040, 296), dark: (0.040, 0.010, 298))
  /// Pure neutral scrim and specular highlight tokens for overlays, controls, and CoreAnimation layers.
  static let scrim = Color.black
  static let pureWhite = Color.white
  static let nsPureWhite = NSColor.white
  static let quoteBarSpecular = NSColor(srgbRed: 0.45, green: 0.35, blue: 0.72, alpha: 1)

  /// Linearly interpolates two `NSColor` values in sRGB space for CoreAnimation keyframes.
  static func blend(_ a: NSColor, _ b: NSColor, t: CGFloat) -> CGColor {
    let c1 = a.usingColorSpace(.sRGB) ?? a
    let c2 = b.usingColorSpace(.sRGB) ?? b
    let clamped = min(max(t, 0), 1)
    let r = c1.redComponent + (c2.redComponent - c1.redComponent) * clamped
    let g = c1.greenComponent + (c2.greenComponent - c1.greenComponent) * clamped
    let bl = c1.blueComponent + (c2.blueComponent - c1.blueComponent) * clamped
    let al = c1.alphaComponent + (c2.alphaComponent - c1.alphaComponent) * clamped
    return NSColor(srgbRed: r, green: g, blue: bl, alpha: al).cgColor
  }
}

/// Sizes. Small type, after Linear: one reading size for everyone (no dramatic scale), the chrome half a step under
/// it, labels and timestamps under that. System fonts throughout (SF with PingFang SC for Chinese).
/// Chinese wants air: the reading leading comes to about 1.7, and a hair of tracking keeps small CJK from clotting.
/// The column holds about 58 Chinese characters (or 100 Latin) a line, keeping prose airy and code/tables comfortable.
enum Metrics {
  static let body: CGFloat = 13
  static let bodyLeading: CGFloat = 5
  static let bodyTracking: CGFloat = 0.08
  static let ui: CGFloat = 12
  static let label: CGFloat = 11.5
  static let meta: CGFloat = 11
  static let hero: CGFloat = 16.5
  static let column: CGFloat = 760
  static let radius: CGFloat = 12
  static let smallRadius: CGFloat = 8
  static let gutter: CGFloat = 8
  /// A square key's side (`KeyButton`).
  static let key: CGFloat = 28
  /// How far down a page without a transcript the wisteria hangs; the words begin there.
  static let fold: CGFloat = 0.52
  static let sidebarRow: CGFloat = 28
  static let sidebarInset: CGFloat = 10
  static let sidebarSectionGap: CGFloat = 18
  static let sidebarAccessory: CGFloat = 20
  static let sidebarChevron: CGFloat = 8
  /// The authored vine fits the 28 pt row without clipping; its hairline is reinforced for the small mark.
  static let sidebarWorkWidth: CGFloat = 24
  static let sidebarWorkScale = 0.094
  static let sidebarWorkHairline = 0.82
  static let sidebarWorkBaseline: CGFloat = 1
  static let sidebarWorkSheenLength = 0.28
  static let sidebarWorkSheenBlur: CGFloat = 0.7
  /// The optical drawing overflows the existing title slot without displacing the words.
  static let agentMarkSide: CGFloat = 24
  static let agentOpticalSide: CGFloat = 36
  static let traceMark: CGFloat = 18
  static let traceHeader: CGFloat = 36
  static let traceRow: CGFloat = 32
  static let traceRadius: CGFloat = 10
  static let traceTileRadius: CGFloat = 5.5
  static let traceFlowHairline: CGFloat = 0.45
  static let traceFlowGrains = 30
  static let traceGleamWidth: CGFloat = 56
  static let traceFlowPeriod = 5.4
  static let traceFlowDelay = 0.4
}

/// Clean modern system sans-serif hierarchy for titles, section labels, and names.
enum Typeface {
  static func display(_ size: CGFloat) -> Font { .system(size: size, weight: .semibold) }
  static func label(_ size: CGFloat) -> Font { .system(size: size, weight: .semibold) }
  static func name(_ size: CGFloat, weight: Font.Weight = .medium) -> Font { .system(size: size, weight: weight) }
  static func ui(_ size: CGFloat, weight: Font.Weight = .regular, design: Font.Design = .default) -> Font {
    .system(size: size, weight: weight, design: design)
  }
  static func mono(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
    .system(size: size, weight: weight, design: .monospaced)
  }
  static func icon(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
    .system(size: size, weight: weight)
  }
  /// The original Songti display voice for the landing greeting under the wisteria.
  static func greeting(_ size: CGFloat) -> Font { .custom("STSongti-SC-Regular", size: size) }
  /// The original New York serif voice for the colophon line at the foot of the landing page.
  static func colophon(_ size: CGFloat) -> Font { .system(size: size, weight: .regular, design: .serif) }
  /// The italic voice, after the tagline under the wisteria: New York italic for the Latin, and for the Chinese, which
  /// has no italic, Kaiti, the hand that plays italic's part in Chinese setting. Kaiti's characters sit small on the
  /// body, so it is drawn a little larger to stand level with the Latin. Figures are old-style, as in a book.
  /// The conversation title and the sidebar's project names speak in it.
  static func italic(_ size: CGFloat) -> Font { Font(italicFont(size)) }

  static func italicFont(_ size: CGFloat) -> NSFont {
    let italic = serifItalic(size)
    let kaiti = NSFont(name: "STKaitiSC-Regular", size: size)?.fontDescriptor.withMatrix(AffineTransform(scale: 1.05))
    let descriptor = kaiti.map { italic.addingAttributes([.cascadeList: [$0]]) } ?? italic
    return NSFont(descriptor: descriptor, size: size) ?? .systemFont(ofSize: size)
  }

  /// Her own words in the italic voice, for running Chinese prose. The fonts are set run by run instead of through
  /// the cascade, because behind the serif in a cascade list CoreText gives Kaiti's full-width punctuation an em and
  /// a half, which opens a hole after every comma.
  static func voice(_ text: String, size: CGFloat) -> AttributedString {
    let latin = Font(NSFont(descriptor: serifItalic(size), size: size) ?? .systemFont(ofSize: size))
    let han = Font.custom("STKaitiSC-Regular", fixedSize: size * 1.05)
    var result = AttributedString()
    var run = "", runIsHan = false
    func flush() {
      guard !run.isEmpty else { return }
      var piece = AttributedString(run)
      piece.font = runIsHan ? han : latin
      result += piece
      run = ""
    }
    for character in text {
      let isHan = character.unicodeScalars.contains { scalar in hanRanges.contains { $0.contains(scalar.value) } }
      if isHan != runIsHan, !run.isEmpty { flush() }
      runIsHan = isHan
      run.append(character)
    }
    flush()
    return result
  }

  private static let hanRanges: [ClosedRange<UInt32>] = [0x2014...0x2026, 0x2E80...0x9FFF, 0xF900...0xFAFF, 0xFE30...0xFE4F, 0xFF00...0xFFEF]

  private static func serifItalic(_ size: CGFloat) -> NSFontDescriptor {
    let serif = NSFont.systemFont(ofSize: size).fontDescriptor.withDesign(.serif) ?? NSFont.systemFont(ofSize: size).fontDescriptor
    let figures: [NSFontDescriptor.FeatureKey: Int] = [.typeIdentifier: kNumberCaseType, .selectorIdentifier: kLowerCaseNumbersSelector]
    return serif.withSymbolicTraits(.italic).addingAttributes([.featureSettings: [figures]])
  }

  static let title = italic(12.5)
}

extension Color {
  typealias OKLCH = (l: Double, c: Double, h: Double)

  /// A colour that follows the system appearance.
  init(light: OKLCH, dark: OKLCH) {
    let light = NSColor.oklch(light), dark = NSColor.oklch(dark)
    self.init(nsColor: NSColor(name: nil) { appearance in
      appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light
    })
  }
}

extension NSColor {
  /// OKLCH to sRGB (Björn Ottosson's OKLab), clipped to the gamut.
  static func oklch(_ value: Color.OKLCH) -> NSColor {
    let a = value.c * cos(value.h * .pi / 180), b = value.c * sin(value.h * .pi / 180)
    let l = pow(value.l + 0.3963377774 * a + 0.2158037573 * b, 3)
    let m = pow(value.l - 0.1055613458 * a - 0.0638541728 * b, 3)
    let s = pow(value.l - 0.0894841775 * a - 1.2914855480 * b, 3)
    let linear = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ]
    let srgb = linear.map { channel in
      let c = min(1, max(0, channel))
      return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1 / 2.4) - 0.055
    }
    return NSColor(srgbRed: srgb[0], green: srgb[1], blue: srgb[2], alpha: 1)
  }
}
