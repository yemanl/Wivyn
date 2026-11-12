import Foundation
import CoreGraphics

/// Persistent grains move between five volumes on an independent 18.8-second loop.
enum AgentParticleGeometry {
  typealias V = SIMD3<Double>
  static let duration = 18.8
  static let tau = Double.pi * 2
  static let poseNames = ["凝星", "回澜", "双汐", "绽尘", "悬星"]
  static let poseTimes = [0.0, 3.6, 6.8, 10.5, 14.6]
  private static let keys: [(time: Double, pose: Int)] = [
    (0, 0), (3.6, 1), (6.8, 2), (10.5, 3), (14.6, 4), (18.8, 0),
  ]
  struct Event { let time: Double; var strength = 1.0 }
  struct Grain {
    let u: Double
    let v: Double
    let w: Double
    let seed: Double
    let size: Double
    let group: Int
    let bright: Bool
    let fringe: Bool
  }
  struct Dot {
    let position: CGPoint
    let radius: Double
    let alpha: Double
    let silver: Double
    let layer: Int
  }
  struct Glint { let position: CGPoint; let strength: Double; let radius: Double }
  struct Field {
    let glints: [Glint]
    let dots: [Dot]
    let core: CGPoint
    let energy: Double
    let opening: Double
    let reflection: Double
  }
  struct Batch { let path: CGPath; let alpha: Double; let silver: Double; let layer: Int }
  struct Frame { let batches: [Batch]; let glints: [Glint]; let core: CGPoint; let energy: Double; let reflection: Double }

  static func wrap(_ x: Double, duration: Double = duration) -> Double {
    let t = x.truncatingRemainder(dividingBy: duration)
    return t < 0 ? t + duration : t
  }
  static func smooth(_ x: Double) -> Double {
    let t = min(1, max(0, x))
    return t * t * t * (10 + t * (-15 + 6 * t))
  }
  static func pulse(_ age: Double) -> Double {
    guard age > 0 && age < 1.8 else { return 0 }
    return smooth(age / 0.36) * (1 - smooth((age - 0.48) / 1.32))
  }
  static func energy(_ time: Double, layer: Int, events: [Event]) -> Double {
    tanh(events.reduce(0.0) { $0 + $1.strength * pulse(time - $1.time - Double(layer) * 0.065) })
  }
  private struct Cue { let from: Int; let to: Int; let local: Double; let span: Double }
  private static func cue(at time: Double) -> Cue {
    let t = wrap(time)
    let next = keys.firstIndex { $0.time > t } ?? (keys.count - 1)
    let a = keys[max(0, next - 1)], b = keys[next]
    return Cue(from: a.pose, to: b.pose, local: t - a.time, span: b.time - a.time)
  }
  static func pose(at time: Double) -> Int { cue(at: time).from }
  static func nextPose(at time: Double) -> Int { cue(at: time).to }
  private struct RNG {
    var state: UInt64 = 0x574956594e_0005
    mutating func unit() -> Double {
      state &+= 0x9e3779b97f4a7c15
      var z = state
      z = (z ^ (z >> 30)) &* 0xbf58476d1ce4e5b9
      z = (z ^ (z >> 27)) &* 0x94d049bb133111eb
      return Double(z ^ (z >> 31)) / Double(UInt64.max)
    }
  }
  /// Enlargement shows exactly the same population as the title-sized mark.
  static let grains: [Grain] = {
    var rng = RNG()
    return (0..<820).map { index in
      Grain(u: rng.unit(), v: rng.unit(), w: rng.unit(), seed: tau * rng.unit(),
        size: rng.unit(), group: index % 5, bright: index % 11 == 0, fringe: index % 7 == 0)
    }
  }()
  private static func rotate(_ p: V, yaw: Double = 0, pitch: Double = 0, roll: Double = 0) -> V {
    let y = V(p.x * cos(yaw) + p.z * sin(yaw), p.y, -p.x * sin(yaw) + p.z * cos(yaw))
    let x = V(y.x, y.y * cos(pitch) - y.z * sin(pitch), y.y * sin(pitch) + y.z * cos(pitch))
    return V(x.x * cos(roll) - x.y * sin(roll), x.x * sin(roll) + x.y * cos(roll), x.z)
  }
  private static func sphere(_ g: Grain, phase: Double) -> V {
    let z = 2 * g.v - 1
    let r = pow(g.w, 0.66)
    let a = tau * g.u + phase + 0.24 * sin(phase * 3 + g.seed)
    let belt = sqrt(max(0, 1 - z * z))
    return V(cos(a) * belt, sin(a) * belt, z) * r
  }
  private static func volume(_ pose: Int, _ g: Grain, phase: Double) -> V {
    let q = sphere(g, phase: phase)
    let drift = V(sin(phase * 3 + g.seed), cos(phase * 2 + g.seed * 1.7), sin(phase * 2 - g.seed))
    switch pose {
    case 0:
      let r = g.fringe ? 1.27 : 1.0
      return V(q.x * 7.8, q.y * 8.7, q.z * 6.3) * r
        + V(0.9 * sin(phase), -0.6 * cos(phase * 2), 0) + drift * 0.45
    case 1:
      // An open tide of dust with a broad, inhabited cross-section.
      let angle = -2.7 + 5.15 * g.u + 0.22 * sin(phase * 2 + g.seed)
      let r = 5.3 + 5.2 * pow(g.w, 0.72)
      let a = angle + 0.30 * sin(phase)
      let p = V(cos(a) * r + 1.5, sin(a) * r * 0.92, (2 * g.v - 1) * 4.4)
      return rotate(p, yaw: 0.3 * sin(phase), pitch: -0.30, roll: -0.48) + drift * 0.7
    case 2:
      // Two unequal cloudlets leave an interval as they drift past one another.
      let side = g.group < 3 ? -1.0 : 1.0
      let centre = V(side * 6.5, -side * 3.2, side * 1.6)
      let local = V(q.x * 4.0, q.y * 4.7, q.z * 4.0) * (side < 0 ? 1.0 : 0.78)
      return centre + rotate(local, yaw: side * phase, roll: side * 0.35) + drift * 0.5
    case 3:
      // A broken, asymmetric corolla retains spaces between its populations.
      let a = Double(g.group) * tau / 5 + (g.u - 0.5) * 0.88 + 0.18 * sin(phase * 2 + g.seed)
      let r = 2.1 + 10.3 * pow(g.w, 0.53)
      let unequal = 0.84 + 0.16 * cos(Double(g.group) * 2.3)
      let p = V(cos(a) * r * unequal, sin(a) * r, (2 * g.v - 1) * (1.8 + 2.5 * g.w))
      return rotate(p, yaw: 0.36, pitch: 0.35 * sin(phase), roll: phase * 0.18 + 0.18 * sin(phase))
    default:
      // Five suspended islands slowly exchange their outskirts.
      let centres = [V(-7.6, -5.1, -1.5), V(4.4, -8.2, 1.1), V(8.0, 2.1, -1.0),
        V(-3.3, 8.0, 0.6), V(-0.7, 0.3, 2.0)]
      let local = V(q.x * 2.9, q.y * 3.1, q.z * 3.3)
      let orbit = V(sin(phase * 2 + Double(g.group)), cos(phase * 2 + Double(g.group)), 0) * 0.7
      return centres[g.group] + local + orbit + drift * 0.45
    }
  }
  static func field(at time: Double, events: [Event], detail: Bool = false, reduced: Bool = false) -> Field {
    let t = reduced ? 0 : wrap(time)
    let phase = tau * t / duration
    let cue = cue(at: t)
    let energies = (0..<3).map { reduced ? 0 : energy(time, layer: $0, events: events) }
    var dots: [Dot] = [], glints: [Glint] = []
    dots.reserveCapacity(grains.count)
    for (index, g) in grains.enumerated() {
      let x = (cue.local - 0.36 - g.v * 0.25) / (cue.span - 1.12)
      let p = reduced ? 0 : smooth(x)
      let release = pow(sin(.pi * p), 2)
      let a = volume(cue.from, g, phase: phase), b = volume(cue.to, g, phase: phase)
      var point = a * (1 - p) + b * p
      let spiral = V(cos(g.seed + phase * 2), sin(g.seed + phase * 2), cos(g.seed * 1.7 - phase * 2))
      point += spiral * (release * (1.3 + 3.3 * g.w + (g.fringe ? 1.1 : 0)))
      let e = energies[index % 3]
      point *= 1 - e * 0.18
      point += spiral * (e * 1.45)
      point = rotate(point, yaw: 0.34 * sin(phase), pitch: 0.20 * cos(phase * 2), roll: 0.14 * sin(phase * 2))
      point *= 1.24
      let depth = point.z
      let perspective = 48 / (48 - depth)
      point.x *= perspective; point.y *= perspective
      let extent = max(abs(point.x), abs(point.y))
      if extent > 14.8 {
        let bound = 14.8 + 1.25 * tanh((extent - 14.8) / 1.25)
        point.x *= bound / extent; point.y *= bound / extent
      }
      // A moving plane of light illuminates the volume. Each grain also has its own slow scintillation.
      let plane = point.x * 0.65 - point.y * 0.42 + depth * 0.30
      let light = exp(-pow((plane - 8 * sin(phase * 2)) / 2.35, 2))
      let twinkle = pow(0.5 + 0.5 * sin(phase * 7 + g.seed * 2), 3)
      let depthFade = 0.54 + 0.46 * smooth((depth + 9) / 18)
      let alpha = (g.bright ? 0.79 + 0.21 * twinkle : 0.42 + 0.44 * twinkle + 0.13 * light) * depthFade
      let radius = (g.bright ? 0.43 + 0.22 * g.size : 0.22 + 0.13 * g.size)
        * (0.94 + 0.06 * sin(phase * 3 + g.seed))
      let silver = min(1, (g.bright ? 0.32 : 0.04) + light * (g.bright ? 0.61 : 0.30) + twinkle * 0.18)
      let layer = depth < -1.5 ? 0 : (depth > 1.5 ? 2 : 1)
      let position = CGPoint(x: point.x, y: point.y)
      dots.append(Dot(position: position, radius: radius, alpha: alpha, silver: silver, layer: layer))
      if index % 77 == 0 {
        let strength = reduced ? 0.08 : (0.08 + 0.23 * light + 0.20 * twinkle + 0.12 * e) * depthFade
        glints.append(Glint(position: position, strength: strength, radius: radius * 2.4))
      }
    }
    return Field(glints: glints, dots: dots, core: .zero, energy: energies[0], opening: 0, reflection: 0)
  }
  static func batch(_ field: Field) -> Frame {
    let shades = 12, alphas = 16
    let paths = (0..<(3 * shades * alphas)).map { _ in CGMutablePath() }
    for dot in field.dots {
      let s = min(shades - 1, max(0, Int(dot.silver * Double(shades))))
      let a = min(alphas - 1, max(0, Int(dot.alpha * Double(alphas))))
      paths[(dot.layer * shades + s) * alphas + a].addEllipse(in: CGRect(x: dot.position.x - dot.radius,
        y: dot.position.y - dot.radius, width: dot.radius * 2, height: dot.radius * 2))
    }
    let batches = paths.indices.compactMap { index -> Batch? in
      guard !paths[index].isEmpty else { return nil }
      return Batch(path: paths[index], alpha: (Double(index % alphas) + 0.5) / Double(alphas),
        silver: Double((index / alphas) % shades) / Double(shades - 1), layer: index / (shades * alphas))
    }
    return Frame(batches: batches, glints: field.glints, core: field.core, energy: field.energy, reflection: 0)
  }
}
