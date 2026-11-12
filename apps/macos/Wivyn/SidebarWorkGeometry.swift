import CoreGraphics
import Foundation

/// The authored 藤序 loop. The Bézier handles keep their roles while the W becomes a vine and unthreads again.
/// Geometry is evaluated at the display's time, rather than played from raster frames or stepped glyphs.
enum SidebarWorkGeometry {
  typealias Point = SIMD2<Double>
  static let duration = 10.8

  enum Pressure: Int { case main, returning, petal }
  struct Strand {
    let points: [Point]
    let pressure: Pressure
    var growth = 1.0
    var lightDelay = 0.0
  }
  struct Sheen {
    let path: CGPath
    let start: CGPoint
    let end: CGPoint
    let opacity: Double
  }
  struct Frame {
    let path: CGPath
    let sheen: [Sheen]
  }

  static func strands(at time: TimeInterval) -> [Strand] {
    let t = (time.truncatingRemainder(dividingBy: duration) + duration).truncatingRemainder(dividingBy: duration)
    let main = fair(mainTrack.value(at: t))
    var returning = returnTrack.value(at: t)
    if t < 1.65 {
      returning = restReturn(main)
    } else if t < 2.45 {
      let u = (t - 1.65) / 0.8
      let blend = u * u * u * (10 - 15 * u + 6 * u * u)
      returning = zip(restReturn(main), returning).map { $0 * (1 - blend) + $1 * blend }
    }
    var result = [Strand(points: fair(returning), pressure: .returning), Strand(points: main, pressure: .main)]
    let growth = growthTracks.map { min(1, max(0, $0.value(at: t)[0].x)) }
    let upper = petal(top, root: main[9], growth: growth[0], time: t)
    let right = petal(rightPetal, root: upper[9], growth: growth[1], time: t)
    let left = petal(leftPetal, root: upper[9], growth: growth[2], time: t, reversed: true)
    let pendant = petal(terminal, root: right[9], growth: growth[3], time: t)
    for (index, petal) in [(upper, growth[0]), (left, growth[2]), (right, growth[1]), (pendant, growth[3])].enumerated() where petal.1 > 0.0001 {
      result.append(Strand(points: petal.0, pressure: .petal, growth: petal.1, lightDelay: 0.58 + Double(index) * 0.075))
    }
    return result
  }

  /// Filled outlines preserve the pressure and tapered tips. The optical floor keeps the fine petals legible at
  /// sidebar size; closing petals lose ink as well as width, so they never leave a dot at the attachment.
  static func path(at time: TimeInterval, scale: Double, minimumWidth: Double) -> CGPath {
    frame(at: time, scale: scale, minimumWidth: minimumWidth, sheenLength: 0).path
  }

  static func frame(at time: TimeInterval, scale: Double, minimumWidth: Double, sheenLength: Double) -> Frame {
    let path = CGMutablePath()
    var sheen: [Sheen] = []
    for strand in strands(at: time) {
      let points = sample(strand.points)
      let profile = pressureProfiles[strand.pressure.rawValue]
      let ink = strand.pressure == .petal ? min(1, strand.growth / 0.2) : 1
      var left: [CGPoint] = [], right: [CGPoint] = []
      left.reserveCapacity(points.count)
      right.reserveCapacity(points.count)
      var normal = Point(0, 1)
      for i in points.indices {
        let tangent = points[min(points.count - 1, i + 1)] - points[max(0, i - 1)]
        let length = hypot(tangent.x, tangent.y)
        if length > 0.0000001 { normal = Point(-tangent.y, tangent.x) / length }
        let width = max(profile[i] * scale, minimumWidth * opticalFloor[i]) * ink
        let centre = points[i] * scale
        let a = centre + normal * (width / 2), b = centre - normal * (width / 2)
        left.append(CGPoint(x: a.x, y: a.y))
        right.append(CGPoint(x: b.x, y: b.y))
      }
      path.addLines(between: left + right.reversed())
      path.closeSubpath()
      if sheenLength > 0, let light = light(on: points, left: left, right: right, strand: strand,
        time: time, scale: scale, length: sheenLength) {
        sheen.append(light)
      }
    }
    return Frame(path: path, sheen: sheen)
  }

  /// Trim the actual pressure outline by arc length. The light follows the strand through its bends, including
  /// while it deforms; the returning line travels the same physical direction and the petals receive it later.
  private static func light(on points: [Point], left: [CGPoint], right: [CGPoint], strand: Strand,
    time: Double, scale: Double, length: Double) -> Sheen? {
    let cycle = time / (duration / 2) - strand.lightDelay
    let phase = cycle - floor(cycle)
    func ease(_ t: Double) -> Double { let u = min(1, max(0, t)); return u * u * (3 - 2 * u) }
    let strength = strand.pressure == .returning ? 0.68 : 1
    let opacity = ease(phase / 0.12) * ease((1 - phase) / 0.12) * strength * min(1, strand.growth / 0.25)
    guard opacity > 0.001 else { return nil }

    var distances = [0.0]
    for i in 1..<points.count {
      let step = points[i] - points[i - 1]
      distances.append(distances[i - 1] + hypot(step.x, step.y))
    }
    guard let total = distances.last, total * scale > 1 else { return nil }
    let reverse = strand.pressure == .returning
    let head = reverse ? 1 - phase : phase
    let low = max(0, head - length * (reverse ? 0.22 : 0.78)) * total
    let high = min(1, head + length * (reverse ? 0.78 : 0.22)) * total

    func section(at distance: Double) -> (left: CGPoint, right: CGPoint) {
      if distance <= 0 { return (left[0], right[0]) }
      if distance >= total { return (left[left.count - 1], right[right.count - 1]) }
      let i = distances.firstIndex(where: { $0 > distance })!
      let u = (distance - distances[i - 1]) / (distances[i] - distances[i - 1])
      func blend(_ a: CGPoint, _ b: CGPoint) -> CGPoint { CGPoint(x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u) }
      return (blend(left[i - 1], left[i]), blend(right[i - 1], right[i]))
    }
    let a = section(at: low), b = section(at: high)
    var rimA = [a.left], rimB = [a.right]
    for i in points.indices where distances[i] > low && distances[i] < high {
      rimA.append(left[i]); rimB.append(right[i])
    }
    rimA.append(b.left); rimB.append(b.right)
    let mask = CGMutablePath()
    mask.addLines(between: rimA + rimB.reversed())
    mask.closeSubpath()
    let start = CGPoint(x: (a.left.x + a.right.x) / 2, y: (a.left.y + a.right.y) / 2)
    let end = CGPoint(x: (b.left.x + b.right.x) / 2, y: (b.left.y + b.right.y) / 2)
    return Sheen(path: mask, start: reverse ? end : start, end: reverse ? start : end, opacity: opacity)
  }

  private static func petal(_ points: [Point], root: Point, growth: Double, time: Double, reversed: Bool = false) -> [Point] {
    let width = pow(growth, 1.75), length = sin(.pi * growth / 2), unfold = sin(.pi * growth)
    let angle = (time < 4.7 ? -18.0 : 25.0) * .pi / 180 * unfold * (reversed ? -1 : 1)
    let c = cos(angle), s = sin(angle)
    return points.map { point in
      let p = (point - points[0]) * Point(width, length)
      var q = Point(p.x * c - p.y * s, p.x * s + p.y * c)
      q.x += 0.12 * unfold * q.y
      return q + root
    }
  }

  private static func fair(_ points: [Point]) -> [Point] {
    var result = points
    for i in stride(from: 3, to: points.count - 1, by: 3) {
      let a = result[i] - result[i - 1], b = result[i + 1] - result[i]
      let an = hypot(a.x, a.y), bn = hypot(b.x, b.y)
      guard min(an, bn) >= 0.00001 else { continue }
      let direction = a / an + b / bn, length = hypot(direction.x, direction.y)
      guard length >= 0.15 else { continue }
      result[i - 1] = result[i] - direction / length * an
      result[i + 1] = result[i] + direction / length * bn
    }
    return result
  }

  private static func restReturn(_ points: [Point]) -> [Point] {
    let r = Array(points.reversed()), u = 0.48
    let ab = r[12] * (1 - u) + r[13] * u, bc = r[13] * (1 - u) + r[14] * u, cd = r[14] * (1 - u) + r[15] * u
    let abc = ab * (1 - u) + bc * u, bcd = bc * (1 - u) + cd * u
    let end = abc * (1 - u) + bcd * u
    return Array(r[0...12]) + [ab, abc, end, end, end, end]
  }

  // Forty subdivisions per cubic match the approved player. The basis and pressure profiles are built once;
  // a displayed frame only evaluates the handles and constructs the small vector outlines.
  private static let basis: [SIMD4<Double>] = (0...40).map { index in
    let u = Double(index) / 40, v = 1 - u
    return SIMD4(v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u)
  }
  private static let sampleCount = 6 * basis.count
  private static let opticalFloor = (0..<sampleCount).map { i in
    0.28 + 0.72 * pow(max(0, sin(.pi * Double(i) / Double(sampleCount - 1))), 0.35)
  }
  private static let pressureProfiles: [[Double]] = (0..<3).map { kind in
    (0..<sampleCount).map { i in
      let u = Double(i) / Double(sampleCount - 1), s = max(0, sin(.pi * u))
      if kind == Pressure.petal.rawValue { return (1.35 + 0.60 * s * s) * (0.70 + 0.30 * pow(s, 0.4)) }
      let width = 0.20 + (kind == Pressure.main.rawValue ? 3.7 : 1.35) * pow(s, 0.72)
      return kind == Pressure.main.rawValue ? width * (1 + 0.18 * sin(3 * .pi * u + 0.7)) : width
    }
  }

  private static func sample(_ points: [Point]) -> [Point] {
    var result: [Point] = []
    result.reserveCapacity(sampleCount)
    for i in stride(from: 0, to: points.count - 1, by: 3) {
      for b in basis { result.append(points[i] * b.x + points[i + 1] * b.y + points[i + 2] * b.z + points[i + 3] * b.w) }
    }
    return result
  }

  /// Quintic Hermite segments match position and velocity with zero acceleration at each authored pose. Limited
  /// harmonic-mean velocities avoid overshoot. Both ends rest, so the loop closes with continuous acceleration.
  private struct Track {
    let times: [Double]
    let poses: [[Point]]
    let velocities: [[Point]]

    init(times: [Double], poses: [[Point]]) {
      self.times = times
      self.poses = poses
      var velocities = poses.map { $0.map { _ in Point.zero } }
      for i in 1..<(times.count - 1) {
        let before = times[i] - times[i - 1], after = times[i + 1] - times[i]
        let w1 = 2 * after + before, w2 = after + 2 * before
        for j in poses[i].indices {
          let a = (poses[i][j] - poses[i - 1][j]) / before, b = (poses[i + 1][j] - poses[i][j]) / after
          for axis in 0..<2 where a[axis] * b[axis] > 0 {
            velocities[i][j][axis] = (w1 + w2) / (w1 / a[axis] + w2 / b[axis])
          }
        }
      }
      self.velocities = velocities
    }

    func value(at time: Double) -> [Point] {
      let i = min(times.count - 2, max(0, (times.firstIndex(where: { $0 > time }) ?? times.count) - 1))
      let dt = times[i + 1] - times[i], u = min(1, max(0, (time - times[i]) / dt))
      let u2 = u * u, u3 = u2 * u, u4 = u3 * u, u5 = u4 * u
      let move = 10 * u3 - 15 * u4 + 6 * u5
      let leave = dt * (u - 6 * u3 + 8 * u4 - 3 * u5), arrive = dt * (-4 * u3 + 7 * u4 - 3 * u5)
      return poses[i].indices.map { j in
        poses[i][j] * (1 - move) + poses[i + 1][j] * move + velocities[i][j] * leave + velocities[i + 1][j] * arrive
      }
    }

    static func scalar(times: [Double], values: [Double]) -> Track { Track(times: times, poses: values.map { [Point($0, 0)] }) }
  }

  // Hand-authored control points from the approved motion study, in its original coordinate space.

  private static let w: [Point] = [
    Point(-100, -12), Point(-85, -20), Point(-75, -6),
    Point(-63, 18), Point(-52, 41), Point(-46, 53),
    Point(-35, 48), Point(-22, 42), Point(-15, 11),
    Point(0, 11), Point(16, 11), Point(23, 50),
    Point(36, 49), Point(50, 48), Point(57, 12),
    Point(70, -5), Point(82, -22), Point(91, -25),
    Point(100, -20),
  ]

  private static let vine: [Point] = [
    Point(-100, 12), Point(-77, 3), Point(-71, 30),
    Point(-56, 48), Point(-44, 64), Point(-34, 49),
    Point(-23, 32), Point(-13, 16), Point(-5, 15),
    Point(7, 30), Point(22, 51), Point(32, 55),
    Point(43, 43), Point(55, 27), Point(42, -10),
    Point(74, -35), Point(113, -62), Point(88, -101),
    Point(62, -83),
  ]

  private static let fold: [Point] = [
    Point(-88, 37), Point(-61, 20), Point(-52, 64),
    Point(-35, 62), Point(-17, 62), Point(-15, 21),
    Point(-6, 4), Point(-49, -25), Point(-10, -65),
    Point(32, -83), Point(51, -91), Point(62, -105),
    Point(58, -117), Point(56, -133), Point(36, -139),
    Point(24, -132), Point(22, -131), Point(20, -128),
    Point(19, -125),
  ]

  private static let icon: [Point] = [
    Point(-44, 31), Point(-59, 23), Point(-72, 11),
    Point(-73, -4), Point(-78, -29), Point(-64, -48),
    Point(-44, -62), Point(-26, -76), Point(-1, -85),
    Point(20, -92), Point(34, -97), Point(45, -102),
    Point(49, -114), Point(57, -130), Point(46, -142),
    Point(31, -140), Point(21, -140), Point(11, -135),
    Point(7, -127),
  ]

  private static let release: [Point] = [
    Point(65, 69), Point(45, 42), Point(8, 104),
    Point(-22, 95), Point(-49, 88), Point(-55, 65),
    Point(-50, 43), Point(-46, 5), Point(2, -39),
    Point(17, -82), Point(33, -88), Point(47, -96),
    Point(46, -107), Point(54, -124), Point(40, -139),
    Point(25, -135), Point(17, -135), Point(9, -130),
    Point(5, -122),
  ]

  private static let bow: [Point] = [
    Point(-75, 74), Point(-94, 91), Point(-88, 107),
    Point(-66, 98), Point(-49, 91), Point(-40, 80),
    Point(-33, 68), Point(-15, 39), Point(-10, 10),
    Point(-3, -10), Point(4, -34), Point(20, -50),
    Point(44, -60), Point(68, -69), Point(78, -82),
    Point(65, -96), Point(55, -109), Point(27, -111),
    Point(16, -99),
  ]

  private static let looseBow: [Point] = [
    Point(-102, 13), Point(-95, 13), Point(-90, 40),
    Point(-83, 55), Point(-76, 79), Point(-46, 76),
    Point(-25, 54), Point(-8, 36), Point(-4, 4),
    Point(10, -7), Point(24, -22), Point(39, -38),
    Point(56, -39), Point(73, -40), Point(87, -30),
    Point(92, -17), Point(95, -10), Point(99, -11),
    Point(102, -21),
  ]

  private static let looseW: [Point] = [
    Point(-100, -12), Point(-81, -25), Point(-75, -9),
    Point(-63, 12), Point(-51, 32), Point(-47, 42),
    Point(-35, 38), Point(-23, 34), Point(-14, 5),
    Point(0, 5), Point(16, 5), Point(22, 33),
    Point(36, 33), Point(51, 32), Point(57, 9),
    Point(70, -8), Point(81, -24), Point(91, -30),
    Point(100, -24),
  ]

  private static let returnIcon: [Point] = [
    Point(68, -132), Point(75, -117), Point(64, -106),
    Point(45, -99), Point(28, -94), Point(11, -88),
    Point(-3, -80), Point(-16, -73), Point(-33, -60),
    Point(-43, -46), Point(-53, -32), Point(-60, -13),
    Point(-59, 1), Point(-58, 12), Point(-53, 23),
    Point(-44, 31), Point(-44, 31), Point(-44, 31),
    Point(-44, 31),
  ]

  private static let returnFold: [Point] = [
    Point(68, -121), Point(75, -101), Point(47, -94),
    Point(32, -83), Point(20, -74), Point(26, -62),
    Point(27, -51), Point(35, -29), Point(12, -24),
    Point(-1, -22), Point(-23, -19), Point(-28, -9),
    Point(-20, 5), Point(-5, 17), Point(26, 12),
    Point(22, 44), Point(20, 63), Point(10, 74),
    Point(1, 80),
  ]

  private static let returnRelease: [Point] = [
    Point(65, -128), Point(72, -110), Point(58, -99),
    Point(39, -93), Point(14, -86), Point(-13, -77),
    Point(-30, -61), Point(-48, -46), Point(-57, -23),
    Point(-58, -3), Point(-62, 17), Point(-53, 30),
    Point(-44, 37), Point(-40, 40), Point(-35, 43),
    Point(-31, 44), Point(-31, 44), Point(-31, 44),
    Point(-31, 44),
  ]

  private static let returnBow: [Point] = [
    Point(16, -99), Point(27, -111), Point(55, -109),
    Point(65, -96), Point(78, -82), Point(68, -69),
    Point(44, -60), Point(3, -52), Point(-68, -36),
    Point(-78, -9), Point(-91, 22), Point(-46, 23),
    Point(-14, 10), Point(12, -1), Point(54, -9),
    Point(78, 3), Point(88, 7), Point(92, 16),
    Point(86, 25),
  ]

  private static let returnOpen: [Point] = [
    Point(102, -21), Point(101, -8), Point(94, -4),
    Point(86, -9), Point(63, -19), Point(45, 0),
    Point(32, 22), Point(15, 52), Point(-23, 89),
    Point(-51, 72), Point(-71, 62), Point(-86, 49),
    Point(-88, 43), Point(-88, 43), Point(-88, 43),
    Point(-88, 43), Point(-88, 43), Point(-88, 43),
    Point(-88, 43),
  ]

  private static let returnLoose: [Point] = [
    Point(100, -24), Point(91, -30), Point(81, -24),
    Point(70, -8), Point(57, 9), Point(51, 32),
    Point(36, 33), Point(24, 59), Point(10, 67),
    Point(-5, 61), Point(-19, 58), Point(-31, 57),
    Point(-35, 38), Point(-43, 42), Point(-48, 37),
    Point(-51, 30), Point(-51, 30), Point(-51, 30),
    Point(-51, 30),
  ]

  private static let top: [Point] = [
    Point(20, -92), Point(20, -65), Point(2, -57),
    Point(-16, -44), Point(-37, -29), Point(-44, -13),
    Point(-40, 6), Point(-34, -14), Point(-2, -9),
    Point(14, -15), Point(23, -5), Point(35, -8),
    Point(41, 2), Point(64, -31), Point(30, -43),
    Point(24, -57), Point(21, -65), Point(20, -79),
    Point(20, -92),
  ]

  private static let rightPetal: [Point] = [
    Point(14, -15), Point(9, 4), Point(29, 9),
    Point(39, 21), Point(51, 34), Point(47, 55),
    Point(38, 68), Point(39, 52), Point(18, 49),
    Point(6, 43), Point(-8, 36), Point(-12, 21),
    Point(-5, 8), Point(0, -1), Point(9, -10),
    Point(14, -15), Point(14, -15), Point(14, -15),
    Point(14, -15),
  ]

  private static let leftPetal: [Point] = [
    Point(14, -15), Point(7, 13), Point(-15, 21),
    Point(-29, 39), Point(-43, 57), Point(-37, 73),
    Point(-25, 81), Point(-25, 66), Point(-4, 63),
    Point(5, 49), Point(13, 38), Point(5, 24),
    Point(7, 11), Point(8, 0), Point(12, -10),
    Point(14, -15), Point(14, -15), Point(14, -15),
    Point(14, -15),
  ]

  private static let terminal: [Point] = [
    Point(6, 43), Point(6, 57), Point(-9, 68),
    Point(-5, 81), Point(-2, 94), Point(7, 96),
    Point(8, 112), Point(11, 103), Point(24, 95),
    Point(24, 84), Point(24, 72), Point(11, 66),
    Point(9, 57), Point(7, 52), Point(6, 47),
    Point(6, 43), Point(6, 43), Point(6, 43),
    Point(6, 43),
  ]

  private static let poseTimes: [Double] = [0, 0.42, 1.5, 3, 4.25, 4.8, 6, 7.5, 8.25, 9, 10.3, 10.8]

  private static let mainTrack = Track(times: poseTimes, poses: [w, w, vine, fold, icon, icon, release, bow, looseBow, looseW, w, w])

  private static let returnTrack = Track(times: poseTimes, poses: [restReturn(w), restReturn(w), restReturn(vine), returnFold, returnIcon, returnIcon, returnRelease, returnBow, returnOpen, returnLoose, restReturn(w), restReturn(w)])

  private static let growthTracks: [Track] = [
    .scalar(times: [0, 1.8, 2.5, 3, 4.25, 4.8, 6, 6.9, 10.8], values: [0, 0, 0.38, 0.68, 1, 1, 0.94, 0, 0]),
    .scalar(times: [0, 2.65, 3, 3.8, 4.5, 4.9, 5.55, 6.2, 10.8], values: [0, 0, 0.11, 0.82, 1, 1, 0.72, 0, 0]),
    .scalar(times: [0, 2.9, 3.4, 4.1, 4.5, 4.85, 5.3, 6, 10.8], values: [0, 0, 0.28, 0.87, 1, 1, 0.66, 0, 0]),
    .scalar(times: [0, 3.3, 3.9, 4.5, 4.9, 5.25, 5.7, 10.8], values: [0, 0, 0.55, 1, 1, 0.54, 0, 0]),
  ]
}
