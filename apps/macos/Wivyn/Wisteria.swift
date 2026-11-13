import AppKit
import QuartzCore
import SwiftUI

/// The wisteria that hangs over a page with nothing to read on it: a photograph set in monospace characters
/// (`Wisteria.json`, 372 × 125 cells with a tone each), drawn as a faint ink draft that a slow light turns deep.
/// It carries the app's states without a word: it grows down while the core starts, sways and sheds while it lives,
/// and stands grey and still when the core is lost. Decoration only: every state is also said in words by the page.
///
/// The characters are set once into a bitmap and cut into rows, one layer each; a frame only moves them, so the wind
/// costs almost nothing.
/// It rests while the window is not the active one, and under reduced motion it is a still picture.
struct WisteriaPage<Content: View>: View {
  /// No mood, no wisteria: a page with a transcript is for reading.
  let mood: WisteriaMood?
  @ViewBuilder var content: Content

  @Environment(\.colorScheme) private var scheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.controlActiveState) private var activeState
  @State private var light = Light()

  var body: some View {
    ZStack {
      if let mood {
        Vine(mood: mood, dark: scheme == .dark, still: reduceMotion, resting: reduceMotion || mood == .withered || activeState == .inactive, light: light)
          .transition(.opacity)
          .accessibilityHidden(true)
          .allowsHitTesting(false)
      }
      content
    }
    // The light is kept outside the view's state, so a moving pointer costs no view update.
    .onContinuousHover { phase in
      guard mood != nil else { return }
      if case .active(let point) = phase { light.pointer = point } else { light.pointer = nil }
    }
    .animation(Motion.enter, value: mood == nil)
  }
}

private struct Vine: NSViewRepresentable {
  let mood: WisteriaMood
  let dark: Bool
  let still: Bool
  let resting: Bool
  let light: Light

  func makeNSView(context: Context) -> VineView { VineView(light: light) }

  func updateNSView(_ view: VineView, context: Context) {
    // Coming back from a lost core, it grows again.
    if view.mood == .withered, mood == .growing { view.planted = CACurrentMediaTime() }
    view.mood = mood
    view.dark = dark
    view.still = still
    view.resting = resting
    view.needsLayout = true
  }
}

/// The plate's rows as layers. A frame only moves them, which the compositor does; nothing is drawn again until the
/// page's height, the theme or the mood changes.
private final class VineView: NSView {
  var mood = WisteriaMood.growing
  var dark = false
  var still = false
  var resting = false { didSet { link?.isPaused = resting } }
  var planted = CACurrentMediaTime()

  private let light: Light
  private var plate: Plate?
  private var key: PlateKey?
  private var link: CADisplayLink?
  private let draft = CALayer(), lit = CALayer(), stage = CALayer()
  private let pool = CAGradientLayer(), edges = CAGradientLayer()
  private var petals: [CATextLayer] = []

  init(light: Light) {
    self.light = light
    super.init(frame: .zero)
    wantsLayer = true
    pool.type = .radial
    pool.colors = [CGColor(gray: 0, alpha: 1), CGColor(gray: 0, alpha: 0.55), CGColor(gray: 0, alpha: 0)]
    pool.startPoint = CGPoint(x: 0.5, y: 0.5)
    pool.endPoint = CGPoint(x: 1, y: 1)
    lit.mask = pool
    // The photograph has edges; the vine should not.
    edges.colors = [CGColor(gray: 0, alpha: 0), CGColor(gray: 0, alpha: 1), CGColor(gray: 0, alpha: 1), CGColor(gray: 0, alpha: 0)]
    edges.locations = [0, 0.14, 0.86, 1]
    edges.startPoint = CGPoint(x: 0, y: 0.5)
    edges.endPoint = CGPoint(x: 1, y: 0.5)
    stage.mask = edges
    stage.addSublayer(draft)
    stage.addSublayer(lit)
    layer?.addSublayer(stage)
  }

  required init?(coder: NSCoder) { fatalError() }

  override var isFlipped: Bool { true }

  override func viewDidMoveToWindow() {
    link?.invalidate()
    link = nil
    guard window != nil else { return }
    let link = displayLink(target: self, selector: #selector(tick))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 20, maximum: 30, preferred: 30)
    link.isPaused = resting
    link.add(to: .main, forMode: .common)
    self.link = link
  }

  override func layout() {
    super.layout()
    guard bounds.height > 0 else { return }
    let scale = window?.backingScaleFactor ?? 2
    // The type follows the page's height, so the long raceme always ends where the words begin (`Below`).
    let fontSize = min(8, max(4, (bounds.height * Metrics.fold / CGFloat(Plate.tip - Plate.skip) / 1.03 * 2).rounded() / 2))
    let wanted = PlateKey(fontSize: fontSize, dark: dark, withered: mood == .withered, scale: scale)
    if wanted != key, let plate = Plate(wanted) {
      key = wanted
      self.plate = plate
      // The new inks come up through the old ones, so withering and reviving are seen.
      for (rows, strength) in [(draft, Float(dark ? 0.68 : 0.5)), (lit, Float(1))] {
        rows.opacity = strength
        if rows.sublayers?.count != plate.rows.count {
          rows.sublayers = plate.rows.map { _ in
            let row = CALayer()
            row.anchorPoint = .zero
            row.contentsScale = scale
            return row
          }
        }
        for (row, image) in zip(rows.sublayers ?? [], plate.rows) {
          row.contents = image
          row.bounds = CGRect(x: 0, y: 0, width: plate.size.width, height: plate.rowHeight)
        }
      }
      petals.forEach { $0.removeFromSuperlayer() }
      petals = (0..<7).map { index in
        let petal = CATextLayer()
        petal.string = ["·", ".", ","][index % 3]
        petal.font = NSFont.monospacedSystemFont(ofSize: 10, weight: .semibold)
        petal.fontSize = plate.rowHeight * 1.5
        petal.foregroundColor = Palette.bloom("5", dark: dark).cgColor
        petal.contentsScale = scale
        petal.bounds = CGRect(x: 0, y: 0, width: plate.rowHeight * 2, height: plate.rowHeight * 2.4)
        petal.opacity = 0
        layer?.addSublayer(petal)
        return petal
      }
    }
    tick()
  }

  @objc private func tick() {
    guard let plate, let layer else { return }
    let size = bounds.size, time = CACurrentMediaTime() - planted
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    // A view's own layer may count from the top or from the bottom; rows are placed for either.
    func top(_ y: CGFloat, _ height: CGFloat) -> CGFloat { layer.isGeometryFlipped ? y : size.height - y - height }

    stage.frame = layer.bounds
    draft.frame = stage.bounds
    lit.frame = stage.bounds
    let left = (size.width - plate.size.width) / 2
    edges.frame = CGRect(x: left, y: 0, width: plate.size.width, height: size.height)
    // It grows down from the top in under two seconds, then the wind takes over. Resting, it stands fully grown: a
    // stopped clock must not leave it half way down.
    let grown = resting ? 1 : 1 - pow(1 - min(1, time / 1.8), 3)
    // Mostly a stir, now and then a breeze.
    let gust = still || mood == .withered ? 0 : 0.25 + 0.75 * pow(0.5 + 0.5 * sin(time * 0.21), 3)

    for line in 0..<plate.rows.count {
      // Below the long raceme's tip the page belongs to the words.
      let alpha = line < Plate.skip ? 0 : (1 - smooth(Double(Plate.tip) - 22, Double(Plate.tip) + 6, Double(line))) * smooth(0, 1, (grown * Double(Plate.lines + 24) - Double(line)) / 24)
      // Hung from the top: the lower a row, the further it swings, and the swing travels down the vine.
      let sway = 7 * gust * pow(Double(line) / Double(Plate.lines), 1.3) * sin(time * 1.1 - Double(line) * 0.055)
      let origin = CGPoint(x: left + sway, y: top(CGFloat(line - Plate.skip) * plate.rowHeight, plate.rowHeight))
      for rows in [draft, lit] {
        guard let row = rows.sublayers?[line] else { continue }
        row.position = origin
        row.opacity = Float(alpha)
      }
    }

    // The light: the pointer's, or its own slow wander when the pointer is elsewhere.
    let rest = CGPoint(x: size.width * (0.34 + 0.12 * sin(time * 0.07)), y: size.height * (0.20 + 0.05 * cos(time * 0.05)))
    let target = light.pointer ?? rest
    let position = light.position.map { CGPoint(x: $0.x + (target.x - $0.x) * 0.07, y: $0.y + (target.y - $0.y) * 0.07) } ?? target
    light.position = still ? rest : position
    pool.frame = CGRect(x: position.x - 250, y: top(position.y - 250, 500), width: 500, height: 500)

    // A few petals let go and drift down. Each is placed from the time alone, so nothing is kept between frames.
    for (index, petal) in petals.enumerated() {
      let period = 13 + 8 * noise(index, 1)
      let cycle = (time + 40 * noise(index, 2)) / period
      let round = Int(cycle.rounded(.down)), along = cycle - cycle.rounded(.down)
      let fallen = along * period
      let x = size.width * (0.08 + 0.84 * noise(index, round &* 7 &+ 3)) + 16 * sin(fallen * 0.7 + Double(index)) + 10 * gust
      let y = size.height * (0.12 + 0.34 * noise(index, round &* 13 &+ 5)) + fallen * (15 + 9 * noise(index, 4))
      let alpha = smooth(0, 0.08, along) * (1 - smooth(0.7, 1, along)) * (1 - smooth(size.height * 0.6, size.height * 0.92, y)) * grown
      petal.position = CGPoint(x: x, y: top(y, 0))
      petal.opacity = still || mood == .withered ? 0 : Float(alpha * 0.9)
    }
  }

  private func smooth(_ from: Double, _ to: Double, _ value: Double) -> Double {
    let t = min(1, max(0, (value - from) / (to - from)))
    return t * t * (3 - 2 * t)
  }

  /// A fixed number in 0..<1 for a pair of integers.
  private func noise(_ a: Int, _ b: Int) -> Double {
    let value = sin(Double(a) * 127.1 + Double(b) * 311.7) * 43758.5453
    return value - value.rounded(.down)
  }
}

/// Where the light is and where the pointer last was, outside the view's state: see `WisteriaPage`.
private final class Light {
  var pointer: CGPoint?
  var position: CGPoint?
}

private struct PlateKey: Equatable {
  let fontSize: CGFloat
  let dark: Bool
  let withered: Bool
  let scale: CGFloat
}

/// The art set in type, once, at full strength, and cut into its rows.
private struct Plate {
  static let columns = 372
  static let lines = 125
  /// The rows above this one are haze and stay off the page; the long raceme in the middle ends at `tip`.
  static let skip = 10
  static let tip = 104

  let rows: [CGImage]
  let size: CGSize
  let rowHeight: CGFloat

  private struct Art: Decodable {
    let glyphs: [String]
    let tones: [String]
    static let shared: Art? = Bundle.main.url(forResource: "Wisteria", withExtension: "json")
      .flatMap { try? Data(contentsOf: $0) }
      .flatMap { try? JSONDecoder().decode(Art.self, from: $0) }
  }

  init?(_ key: PlateKey) {
    guard let art = Art.shared else { return nil }
    let fontSize = key.fontSize, scale = key.scale
    let font = NSFont.monospacedSystemFont(ofSize: fontSize, weight: .medium) as CTFont
    var cache: [Character: CGGlyph] = [:]
    func glyph(_ character: Character) -> CGGlyph {
      if let known = cache[character] { return known }
      var units = Array(String(character).utf16), glyphs = [CGGlyph](repeating: 0, count: 1)
      CTFontGetGlyphsForCharacters(font, &units, &glyphs, 1)
      cache[character] = glyphs[0]
      return glyphs[0]
    }
    var probe = glyph("M"), advance = CGSize.zero
    CTFontGetAdvancesForGlyphs(font, .horizontal, &probe, &advance, 1)
    let cell = advance.width
    // The art was drawn on cells 0.6 wide and 1 tall. A row is a whole number of pixels, so the cuts are clean.
    let rowPixels = (cell / 0.6 * scale).rounded()
    let row = rowPixels / scale
    let width = Int((cell * CGFloat(Self.columns) * scale).rounded(.up)), height = Int(rowPixels) * Self.lines
    guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    context.scaleBy(x: scale, y: scale)

    var runs: [Character: (glyphs: [CGGlyph], points: [CGPoint])] = [:]
    for (line, (glyphs, tones)) in zip(art.glyphs, art.tones).enumerated() {
      let baseline = CGFloat(Self.lines - line) * row - row * 0.78
      for (column, (character, tone)) in zip(glyphs, tones).enumerated() where tone != "0" {
        runs[tone, default: ([], [])].glyphs.append(glyph(character))
        runs[tone]?.points.append(CGPoint(x: CGFloat(column) * cell, y: baseline))
      }
    }
    for (tone, run) in runs {
      // Withered, the same plate in grey: the colour has gone out of it.
      let ink = Palette.bloom(tone, dark: key.dark)
      context.setFillColor((key.withered ? ink.usingColorSpace(.genericGray)?.withAlphaComponent(0.6) ?? ink : ink).cgColor)
      CTFontDrawGlyphs(font, run.glyphs, run.points, run.glyphs.count, context)
    }
    guard let image = context.makeImage() else { return nil }
    rows = (0..<Self.lines).compactMap { image.cropping(to: CGRect(x: 0, y: CGFloat($0) * rowPixels, width: CGFloat(width), height: rowPixels)) }
    size = CGSize(width: CGFloat(width) / scale, height: row * CGFloat(Self.lines))
    rowHeight = row
  }
}

enum WisteriaMood { case growing, alive, withered }

/// Sets words under the wisteria: their top stands at the fold, where the long raceme ends, and they move up only when
/// the page is too short to hold them there.
struct Below<Content: View>: View {
  @ViewBuilder var content: Content

  var body: some View {
    GeometryReader { proxy in
      VStack(spacing: 0) {
        Spacer(minLength: 0).frame(maxHeight: proxy.size.height * Metrics.fold)
        content
        Spacer(minLength: 44)
      }
      .frame(maxWidth: .infinity)
    }
  }
}
