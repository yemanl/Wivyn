import AppKit
import SwiftUI

/// 藤雾 (Wisteria Mist), light and dark (docs/design/README.md#tokens). Every colour in the app comes from here.
///
/// Values are OKLCH (lightness, chroma, hue) so that steps are even to the eye, with Radix's step roles: grounds,
/// interactive fills, hairlines, then text. The two themes are two moods of the same wisteria:
/// - Light is 藤花暮色, wisteria at dusk: nothing is white; grounds sit around L 0.93–0.98 in a warm lilac
///   (hue 325) with violet-brown ink, so the page glows softly instead of glaring.
/// - Dark is 月下藤, wisteria under the moon: a deep blue-violet ink (hue 285) with barely any colour, moon-white
///   text, and a quiet, desaturated accent. Lightness, not colour, makes the hierarchy; nearer surfaces are lighter.
/// The accent stays at hue 292 in both. Every reading pair is at least 4.5:1; `ink4`, used only for timestamps and
/// placeholders, is at least 3.4:1.
enum Palette {
  // Grounds, from farthest to nearest.
  static let canvas = Color(light: (0.928, 0.015, 325), dark: (0.165, 0.013, 285))
  static let paper = Color(light: (0.962, 0.009, 325), dark: (0.195, 0.014, 285))
  static let surface = Color(light: (0.976, 0.007, 325), dark: (0.230, 0.016, 285))

  // Interactive fills.
  static let well = Color(light: (0.945, 0.014, 325), dark: (0.212, 0.015, 285))
  static let hover = Color(light: (0.935, 0.017, 325), dark: (0.245, 0.017, 285))
  static let select = Color(light: (0.905, 0.026, 318), dark: (0.285, 0.023, 285))

  // Hairlines.
  static let lineSoft = Color(light: (0.930, 0.014, 325), dark: (0.230, 0.014, 285))
  static let line = Color(light: (0.895, 0.020, 325), dark: (0.270, 0.016, 285))
  static let line2 = Color(light: (0.850, 0.028, 325), dark: (0.330, 0.019, 285))

  // Text: reading, secondary, labels, timestamps and placeholders.
  static let ink = Color(light: (0.270, 0.035, 318), dark: (0.915, 0.010, 290))
  static let ink2 = Color(light: (0.430, 0.035, 320), dark: (0.775, 0.014, 288))
  static let ink3 = Color(light: (0.520, 0.032, 322), dark: (0.660, 0.016, 287))
  static let ink4 = Color(light: (0.585, 0.028, 325), dark: (0.555, 0.016, 286))

  // Wisteria, the accent. Restrained in the dark: lighter and less saturated, so it glows rather than shouts.
  static let wisteria = Color(light: (0.505, 0.140, 292), dark: (0.640, 0.115, 292))
  static let wisteriaHover = Color(light: (0.460, 0.135, 292), dark: (0.690, 0.110, 292))
  static let wisteriaPressed = Color(light: (0.420, 0.125, 292), dark: (0.600, 0.110, 292))
  static let wisteriaSoft = Color(light: (0.918, 0.030, 310), dark: (0.260, 0.024, 288))
  static let wisteriaSoftHover = Color(light: (0.900, 0.036, 308), dark: (0.290, 0.028, 288))
  static let wisteriaInk = Color(light: (0.430, 0.125, 292), dark: (0.790, 0.075, 294))
  static let petal = Color(light: (0.690, 0.095, 300), dark: (0.700, 0.080, 296))

  // States: waiting, done, failed.
  static let fog = Color(light: (0.550, 0.055, 275), dark: (0.720, 0.045, 275))
  static let moss = Color(light: (0.500, 0.070, 155), dark: (0.730, 0.070, 160))
  static let rose = Color(light: (0.540, 0.140, 10), dark: (0.700, 0.110, 10))
  static let roseSoft = Color(light: (0.935, 0.025, 10), dark: (0.250, 0.035, 10))
  static let roseInk = Color(light: (0.460, 0.120, 10), dark: (0.800, 0.080, 10))

  /// Shadows and the veil behind a floating panel stay dark in both themes.
  static let shadow = Color(light: (0.270, 0.035, 318), dark: (0.050, 0.010, 285))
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
