import KubaiIcons
import SwiftUI

// MARK: - Parent Hover Propagation

private struct WivynIconActiveKey: EnvironmentKey {
  static let defaultValue: Bool? = nil
}

private struct WivynIconColorKey: EnvironmentKey {
  static let defaultValue: Color? = nil
}

extension EnvironmentValues {
  /// Propagated by interactive containers (`KeyButton`, `QuietButton`, sidebar rows, dock rows) so hovering
  /// the full hit area drives the inner `WivynIcon`'s Kubai vector motion without needing to hover the glyph alone.
  var wivynIconActive: Bool? {
    get { self[WivynIconActiveKey.self] }
    set { self[WivynIconActiveKey.self] = newValue }
  }

  /// Optional tint propagated by button styles (`KeyButton`, `QuietButton`, `PrimaryButton`) so icons without an
  /// explicit `color:` automatically shift ink on hover/disabled states.
  var wivynIconColor: Color? {
    get { self[WivynIconColorKey.self] }
    set { self[WivynIconColorKey.self] = newValue }
  }
}

extension View {
  func wivynIconActive(_ active: Bool?) -> some View {
    environment(\.wivynIconActive, active)
  }

  func wivynIconColor(_ color: Color?) -> some View {
    environment(\.wivynIconColor, color)
  }
}

// MARK: - Primary Line Icon (Gallery Chrome)

/// Unified thin wrapper over `KubaiLineIcon`, calibrated to Wivyn's 藤雾 / 漆夜 gallery palette and 0.5pt architectural lines.
///
/// - Uses `.outline` by default and `.lineDuo` when emphasized (`emphasized: true`), mixing the light tone against
///   `background` (default `Palette.surface`) so both light and dark themes stay monochrome and restrained.
/// - Optically scales `strokeWidth` in the 24pt icon viewBox so small chrome (10–14pt) remains crisp on Retina
///   while larger icons (16–24pt) stay refined and airy.
/// - Automatically picks up parent hover state via `\.wivynIconActive`, or accepts explicit `active:` / `trigger:`.
struct WivynIcon: View {
  let name: KubaiLineName
  var size: CGFloat = 14
  var color: Color? = nil
  var emphasized = false
  var variant: KubaiLineVariant? = nil
  var strokeWidth: Double? = nil
  var background: Color = Palette.surface
  var active: Bool? = nil
  var trigger: AnyHashable? = nil
  var label: String? = nil

  @Environment(\.wivynIconActive) private var envActive
  @Environment(\.wivynIconColor) private var envColor
  @State private var hoverPulse = 0

  init(
    _ name: KubaiLineName,
    size: CGFloat = 14,
    color: Color? = nil,
    emphasized: Bool = false,
    variant: KubaiLineVariant? = nil,
    strokeWidth: Double? = nil,
    background: Color = Palette.surface,
    active: Bool? = nil,
    label: String? = nil
  ) {
    self.name = name
    self.size = size
    self.color = color
    self.emphasized = emphasized
    self.variant = variant
    self.strokeWidth = strokeWidth
    self.background = background
    self.active = active
    self.trigger = nil
    self.label = label
  }

  init<T: Hashable>(
    _ name: KubaiLineName,
    size: CGFloat = 14,
    color: Color? = nil,
    emphasized: Bool = false,
    variant: KubaiLineVariant? = nil,
    strokeWidth: Double? = nil,
    background: Color = Palette.surface,
    active: Bool? = nil,
    trigger: T,
    label: String? = nil
  ) {
    self.name = name
    self.size = size
    self.color = color
    self.emphasized = emphasized
    self.variant = variant
    self.strokeWidth = strokeWidth
    self.background = background
    self.active = active
    self.trigger = AnyHashable(trigger)
    self.label = label
  }

  private var resolvedColor: Color {
    color ?? envColor ?? Palette.ink3
  }

  private var resolvedVariant: KubaiLineVariant {
    if let variant { return variant }
    // Keep small chrome icons (<= 15pt, e.g. sunMoon, shieldCheck) on crisp .outline
    // so secondary strokes never wash out in light or dark mode.
    return (emphasized && size >= 16) ? .lineDuo : .outline
  }

  private var resolvedStroke: Double {
    if let strokeWidth { return strokeWidth }
    let base: Double = if size >= 20 { 1.5 } else if size >= 15 { 1.6 } else if size >= 12 { 1.75 } else { 1.9 }
    return (emphasized && size < 16) ? base + 0.15 : base
  }

  private var effectiveActive: Bool? {
    active ?? envActive
  }

  var body: some View {
    if let trigger {
      KubaiLineIcon(
        name,
        trigger: CombinedTrigger(value: trigger, hoverPulse: hoverPulse),
        size: size,
        strokeWidth: resolvedStroke,
        variant: resolvedVariant,
        color: resolvedColor,
        background: background,
        badge: .primary,
        label: label
      )
      .onChange(of: effectiveActive) { _, isOn in
        if isOn == true { hoverPulse &+= 1 }
      }
      .onHover { isOver in
        if effectiveActive == nil && isOver { hoverPulse &+= 1 }
      }
    } else {
      KubaiLineIcon(
        name,
        isActive: effectiveActive,
        size: size,
        strokeWidth: resolvedStroke,
        variant: resolvedVariant,
        color: resolvedColor,
        background: background,
        badge: .primary,
        label: label
      )
    }
  }
}

private struct CombinedTrigger: Hashable {
  let value: AnyHashable
  let hoverPulse: Int
}

// MARK: - Duotone Icon (Large / Empty-State Emphasis, 18–28pt)

/// Restrained two-tone icon for empty states and selected larger accents (18–28pt), strictly bound to `Palette.*`.
struct WivynDuotoneIcon: View {
  let name: KubaiDuotoneName
  var size: CGFloat = 24
  var color: Color = Palette.wisteria
  var light: Color? = nil
  var active: Bool? = nil
  var label: String? = nil

  @Environment(\.wivynIconActive) private var envActive

  init(
    _ name: KubaiDuotoneName,
    size: CGFloat = 24,
    color: Color = Palette.wisteria,
    light: Color? = nil,
    active: Bool? = nil,
    label: String? = nil
  ) {
    self.name = name
    self.size = size
    self.color = color
    self.light = light
    self.active = active
    self.label = label
  }

  var body: some View {
    KubaiDuotoneIcon(
      name,
      isActive: active ?? envActive,
      size: size,
      color: color,
      light: light ?? Palette.wisteriaSoft,
      badge: .primary,
      label: label
    )
  }
}

// MARK: - Inline Icon + Text Label

/// Native inline replacement for `Label(title, systemImage:)` that preserves baseline alignment and hover motion.
struct WivynIconLabel: View {
  let title: String
  let icon: KubaiLineName
  var size: CGFloat = 13
  var color: Color = Palette.ink2
  var textColor: Color? = nil
  var emphasized = false
  var spacing: CGFloat = 5
  var active: Bool? = nil

  var body: some View {
    HStack(spacing: spacing) {
      WivynIcon(icon, size: size, color: color, emphasized: emphasized, active: active)
      Text(title)
        .foregroundStyle(textColor ?? color)
    }
  }
}
