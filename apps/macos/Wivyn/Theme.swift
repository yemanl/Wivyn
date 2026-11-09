import AppKit
import SwiftUI

/// 藤雾 (Wisteria Mist), light and dark (docs/design/README.md#tokens). Every colour in the app comes from here.
///
/// Values are OKLCH (lightness, chroma, hue) so that steps are even to the eye. The roles follow Radix's 12-step
/// scale: grounds, interactive fills, hairlines, then text. Like Linear's generator, both themes come from the same two
/// hues, so they are one palette in two lights:
/// - neutrals at hue 310, a little warmer than the accent so the greys read as mauve rather than steel;
/// - the wisteria accent at hue 292.
/// Light raises paper above a canvas; dark keeps the same order, with nearer surfaces lighter, a plum ground instead of
/// black and warm ivory text instead of white. Every reading pair is at least 4.5:1; `ink4`, used only for timestamps
/// and placeholders, is at least 3.5:1.
enum Palette {
  // Grounds, from farthest to nearest.
  static let canvas = Color(light: (0.962, 0.011, 310), dark: (0.185, 0.017, 310))
  static let paper = Color(light: (0.988, 0.004, 310), dark: (0.215, 0.018, 310))
  static let surface = Color(light: (0.997, 0.003, 310), dark: (0.255, 0.020, 310))

  // Interactive fills.
  static let well = Color(light: (0.952, 0.013, 310), dark: (0.235, 0.019, 310))
  static let hover = Color(light: (0.938, 0.016, 310), dark: (0.265, 0.022, 310))
  static let select = Color(light: (0.918, 0.026, 310), dark: (0.310, 0.034, 310))

  // Hairlines.
  static let lineSoft = Color(light: (0.935, 0.014, 310), dark: (0.255, 0.018, 310))
  static let line = Color(light: (0.902, 0.020, 310), dark: (0.295, 0.022, 310))
  static let line2 = Color(light: (0.862, 0.030, 310), dark: (0.355, 0.027, 310))

  // Text: reading, secondary, labels, timestamps and placeholders.
  static let ink = Color(light: (0.245, 0.045, 296), dark: (0.935, 0.016, 75))
  static let ink2 = Color(light: (0.430, 0.040, 298), dark: (0.810, 0.018, 330))
  static let ink3 = Color(light: (0.530, 0.036, 298), dark: (0.710, 0.022, 320))
  static let ink4 = Color(light: (0.600, 0.030, 300), dark: (0.610, 0.024, 315))

  // Wisteria, the accent. Lighter in the dark so it keeps its weight.
  static let wisteria = Color(light: (0.510, 0.150, 292), dark: (0.600, 0.150, 292))
  static let wisteriaHover = Color(light: (0.465, 0.145, 292), dark: (0.650, 0.145, 292))
  static let wisteriaPressed = Color(light: (0.420, 0.135, 292), dark: (0.560, 0.140, 292))
  static let wisteriaSoft = Color(light: (0.945, 0.024, 300), dark: (0.295, 0.055, 298))
  static let wisteriaSoftHover = Color(light: (0.925, 0.032, 298), dark: (0.330, 0.065, 296))
  static let wisteriaInk = Color(light: (0.430, 0.135, 292), dark: (0.800, 0.095, 294))
  static let petal = Color(light: (0.700, 0.100, 294), dark: (0.720, 0.110, 294))

  // States: waiting, done, failed.
  static let fog = Color(light: (0.550, 0.060, 275), dark: (0.720, 0.050, 275))
  static let moss = Color(light: (0.500, 0.075, 155), dark: (0.740, 0.085, 155))
  static let rose = Color(light: (0.540, 0.145, 10), dark: (0.700, 0.130, 10))
  static let roseSoft = Color(light: (0.955, 0.018, 10), dark: (0.270, 0.045, 10))
  static let roseInk = Color(light: (0.460, 0.120, 10), dark: (0.800, 0.090, 10))

  /// Shadows and the veil behind a floating panel stay dark in both themes.
  static let shadow = Color(light: (0.245, 0.045, 296), dark: (0.08, 0.01, 310))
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
