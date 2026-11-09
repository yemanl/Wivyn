import SwiftUI

/// 藤雾 (Wisteria Mist), the owner's palette (docs/design/README.md#tokens). Every colour in the app comes from here.
enum Palette {
  static let canvas = Color(hex: 0xF3F1F8)
  static let paper = Color(hex: 0xFBFAFD)
  static let surface = Color(hex: 0xFFFFFF)
  static let well = Color(hex: 0xF6F4FA)
  static let hover = Color(hex: 0xF1EEF7)
  static let select = Color(hex: 0xE4DFEE)

  static let ink = Color(hex: 0x221B33)
  static let ink2 = Color(hex: 0x5F5873)
  static let ink3 = Color(hex: 0x6A6380)
  static let ink4 = Color(hex: 0xA39DB5)

  static let line = Color(hex: 0xE4DFEE)
  static let line2 = Color(hex: 0xDCD5EC)
  static let lineSoft = Color(hex: 0xF0EDF5)

  static let wisteria = Color(hex: 0x6852B4)
  static let wisteriaPressed = Color(hex: 0x4B3B8E)
  static let wisteriaSoft = Color(hex: 0xEEEAF8)
  static let wisteriaInk = Color(hex: 0x4B3B8E)
  static let petal = Color(hex: 0x9E8ED5)

  static let fog = Color(hex: 0x6A7299)
  static let moss = Color(hex: 0x3F6B4D)
  static let rose = Color(hex: 0xB5475F)
  static let roseSoft = Color(hex: 0xF8ECEF)
  static let roseInk = Color(hex: 0x8C3A4E)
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
  init(hex: UInt32) {
    self.init(.sRGB, red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
  }
}
