import AppKit
import SwiftUI

/// 藤雾 (Wisteria Mist), light and dark (docs/design/README.md#tokens). Every colour in the app comes from here.
///
/// Values are OKLCH (lightness, chroma, hue) so that steps are even to the eye, with Radix's step roles: grounds,
/// interactive fills, hairlines, then text. Both themes stay in the wisteria family (hue 288–302); the owner rejected
/// pink (hue 325) and colourless dark greys.
/// - Light, 藤雾: a violet mist, never white. Grounds at L 0.93–0.98, softened by lightness rather than by warming the
///   hue, with violet-black ink.
/// - Dark, 紫夜 (violet night): a deep indigo-violet ground with real chroma (≈0.035), so the purple is felt
///   everywhere without any saturated field; moon-white text with a lavender cast; a light, cool wisteria accent; and
///   a faint moonlight on the page (`Moonlight`). Nearer surfaces are lighter.
/// Every reading pair is at least 4.5:1; `ink4`, used only for timestamps and placeholders, is at least 3.4:1.
enum Palette {
  // Grounds, from farthest to nearest.
  static let canvas = Color(light: (0.928, 0.016, 302), dark: (0.170, 0.032, 288))
  static let paper = Color(light: (0.962, 0.010, 302), dark: (0.200, 0.036, 288))
  static let surface = Color(light: (0.976, 0.008, 302), dark: (0.240, 0.040, 288))

  // Interactive fills.
  static let well = Color(light: (0.945, 0.014, 302), dark: (0.220, 0.038, 288))
  static let hover = Color(light: (0.935, 0.018, 302), dark: (0.255, 0.042, 288))
  static let select = Color(light: (0.905, 0.030, 296), dark: (0.300, 0.055, 288))

  // Hairlines.
  static let lineSoft = Color(light: (0.930, 0.016, 302), dark: (0.240, 0.036, 288))
  static let line = Color(light: (0.895, 0.022, 302), dark: (0.290, 0.040, 288))
  static let line2 = Color(light: (0.850, 0.030, 302), dark: (0.350, 0.045, 288))

  // Text: reading, secondary, labels, timestamps and placeholders.
  static let ink = Color(light: (0.270, 0.040, 296), dark: (0.925, 0.018, 296))
  static let ink2 = Color(light: (0.430, 0.038, 298), dark: (0.790, 0.030, 294))
  static let ink3 = Color(light: (0.520, 0.034, 300), dark: (0.680, 0.036, 292))
  static let ink4 = Color(light: (0.585, 0.030, 302), dark: (0.575, 0.040, 290))

  // Wisteria, the accent. In the dark it is light and cool, like the flower under the moon.
  static let wisteria = Color(light: (0.505, 0.140, 292), dark: (0.700, 0.120, 292))
  static let wisteriaHover = Color(light: (0.460, 0.135, 292), dark: (0.750, 0.110, 292))
  static let wisteriaPressed = Color(light: (0.420, 0.125, 292), dark: (0.650, 0.115, 292))
  static let wisteriaSoft = Color(light: (0.915, 0.034, 296), dark: (0.290, 0.060, 290))
  static let wisteriaSoftHover = Color(light: (0.895, 0.042, 295), dark: (0.320, 0.068, 290))
  static let wisteriaInk = Color(light: (0.430, 0.125, 292), dark: (0.820, 0.080, 294))
  static let petal = Color(light: (0.690, 0.095, 296), dark: (0.740, 0.090, 296))

  // States: waiting, done, failed.
  static let fog = Color(light: (0.550, 0.055, 275), dark: (0.740, 0.050, 275))
  static let moss = Color(light: (0.500, 0.070, 155), dark: (0.740, 0.070, 160))
  static let rose = Color(light: (0.540, 0.140, 10), dark: (0.710, 0.110, 10))
  static let roseSoft = Color(light: (0.935, 0.025, 10), dark: (0.270, 0.045, 5))
  static let roseInk = Color(light: (0.460, 0.120, 10), dark: (0.810, 0.080, 10))

  /// The light at the top of the page in the dark theme; nothing in light.
  static let moonlight = Color(light: (0.962, 0.0, 302), dark: (0.520, 0.110, 290))

  /// Shadows and the veil behind a floating panel stay dark in both themes.
  static let shadow = Color(light: (0.270, 0.040, 296), dark: (0.060, 0.020, 288))
}

/// Sizes. One reading size for everyone (no dramatic scale); labels are small but legible.
enum Metrics {
  static let body: CGFloat = 15
  static let bodyLeading: CGFloat = 7
  static let label: CGFloat = 12.5
  static let meta: CGFloat = 11.5
  static let column: CGFloat = 700
  static let radius: CGFloat = 12
  static let smallRadius: CGFloat = 8
  static let gutter: CGFloat = 8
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
