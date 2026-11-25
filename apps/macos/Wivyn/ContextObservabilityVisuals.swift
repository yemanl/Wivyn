import SwiftUI
import WivynKit

/// One active-context token category plotted on both the inner dial arc and the 2×2 editorial ledger.
struct ContextBreakdownSegment: Identifiable {
  let id: String
  let label: String
  let tokens: Int
  let color: Color
}

// MARK: Dual-Concentric 270° Instrument Dial

/// Watchmaker's 270° open-arc dial echoing `ContextGauge`: outer ring tracks window occupancy with a radial
/// auto-compaction redline tick; inner ring shows active token composition; the open 6-o'clock mouth holds
/// the quiet keystone label while a New York serif figure anchors the center.
struct ContextInstrumentDial: View {
  let occupancyFraction: Double
  let occupancyColor: Color
  let thresholdFraction: Double?
  let segments: [ContextBreakdownSegment]
  let breakdownTotal: Int
  let hoveredSegmentId: String?

  private let side: CGFloat = 82
  private let startDeg: Double = 135
  private let sweepDeg: Double = 270

  private var hoveredSegment: ContextBreakdownSegment? {
    hoveredSegmentId.flatMap { id in segments.first { $0.id == id } }
  }

  private var centerPercent: Int {
    if let hovered = hoveredSegment, breakdownTotal > 0 {
      return Int((Double(hovered.tokens) / Double(breakdownTotal) * 100).rounded())
    }
    return Int((min(max(occupancyFraction, 0), 1) * 100).rounded())
  }

  private var centerTint: Color {
    if let hovered = hoveredSegment {
      return hovered.id == "reasoning" ? Palette.ink2 : hovered.color
    }
    return Palette.ink
  }

  private var mouthLabel: String {
    hoveredSegment?.label ?? "上下文"
  }

  var body: some View {
    ZStack {
      Canvas { ctx, size in
        let center = CGPoint(x: size.width / 2, y: size.height / 2)
        let outerR: CGFloat = 34.5
        let innerR: CGFloat = 26.5

        // Outer occupancy base track.
        var outerTrack = Path()
        outerTrack.addArc(
          center: center,
          radius: outerR,
          startAngle: .degrees(startDeg),
          endAngle: .degrees(startDeg + sweepDeg),
          clockwise: false
        )
        ctx.stroke(
          outerTrack,
          with: .color(Palette.line.opacity(0.75)),
          style: StrokeStyle(lineWidth: 4, lineCap: .round)
        )

        // Outer occupancy active sweep.
        let clampedOcc = min(max(occupancyFraction, 0), 1)
        if clampedOcc > 0 {
          let activeDeg = max(clampedOcc * sweepDeg, 5)
          var occArc = Path()
          occArc.addArc(
            center: center,
            radius: outerR,
            startAngle: .degrees(startDeg),
            endAngle: .degrees(startDeg + activeDeg),
            clockwise: false
          )
          ctx.stroke(
            occArc,
            with: .color(occupancyColor.opacity(hoveredSegment == nil ? 0.95 : 0.35)),
            style: StrokeStyle(lineWidth: 4, lineCap: .round)
          )
        }

        // Radial auto-compaction threshold tick cutting cleanly across the outer track.
        if let threshold = thresholdFraction {
          let rad = (startDeg + threshold * sweepDeg) * .pi / 180
          let p1 = CGPoint(x: center.x + cos(rad) * (outerR - 3.6), y: center.y + sin(rad) * (outerR - 3.6))
          let p2 = CGPoint(x: center.x + cos(rad) * (outerR + 4.4), y: center.y + sin(rad) * (outerR + 4.4))
          var needle = Path()
          needle.move(to: p1)
          needle.addLine(to: p2)
          ctx.stroke(
            needle,
            with: .color(Palette.ink2.opacity(0.8)),
            style: StrokeStyle(lineWidth: 1.4, lineCap: .round)
          )
        }

        // Inner segmented composition arc (full 270° proportional distribution).
        if breakdownTotal > 0 {
          let nonZero = segments.filter { $0.tokens > 0 }
          let gapDeg: Double = nonZero.count > 1 ? 5.0 : 0
          let availableDeg = max(sweepDeg - gapDeg * Double(max(nonZero.count - 1, 0)), 10)
          var cursor = startDeg

          for item in nonZero {
            let span = max(availableDeg * Double(item.tokens) / Double(breakdownTotal), 3.0)
            let end = min(cursor + span, startDeg + sweepDeg)
            let isHovered = hoveredSegmentId == item.id
            let isDimmed = hoveredSegmentId != nil && !isHovered
            var segArc = Path()
            segArc.addArc(
              center: center,
              radius: innerR,
              startAngle: .degrees(cursor),
              endAngle: .degrees(end),
              clockwise: false
            )
            ctx.stroke(
              segArc,
              with: .color(item.color.opacity(isDimmed ? 0.22 : (isHovered ? 1.0 : 0.85))),
              style: StrokeStyle(lineWidth: isHovered ? 4.0 : 2.8, lineCap: span > 10 ? .round : .butt)
            )
            cursor = end + gapDeg
          }
        }
      }

      // Centered editorial serif percentage.
      HStack(alignment: .firstTextBaseline, spacing: 1) {
        Text("\(centerPercent)")
          .font(Typeface.colophon(20))
          .foregroundStyle(centerTint)
          .contentTransition(.numericText(value: Double(centerPercent)))
        Text("%")
          .font(Typeface.ui(9.5, weight: .medium))
          .foregroundStyle(Palette.ink3)
      }
      .offset(y: -2)

      // Keystone label resting cleanly inside the open 6-o'clock mouth.
      Text(mouthLabel)
        .font(Typeface.ui(9.5, weight: .medium))
        .tracking(0.4)
        .foregroundStyle(hoveredSegment != nil ? centerTint : Palette.ink4)
        .offset(y: 28)
    }
    .frame(width: side, height: side)
    .animation(Motion.hoverOut, value: hoveredSegmentId)
    .animation(Motion.reveal ?? Motion.leave, value: occupancyFraction)
    .accessibilityHidden(true)
  }
}

// MARK: Continuous Prompt Cache Ink-Trace Curve

/// Full-width calligraphic continuity curve for prompt cache hit rates across recent turns.
/// Replaces generic bar charts with a flowing trace, whisper paper wash, rose break-knots,
/// and continuous pointer scrubbing.
struct CacheTraceCurve: View {
  let turns: [TurnCacheMetric]
  let overallTone: Color
  let activeTurnIndex: Int?
  let onHoverTurn: (Int?) -> Void
  let onPinTurn: (Int) -> Void

  private let plotHeight: CGFloat = 30
  private let padX: CGFloat = 4
  private let topInset: CGFloat = 4
  private let bottomInset: CGFloat = 4

  private func xPos(index: Int, count: Int, width: CGFloat) -> CGFloat {
    let usable = max(width - padX * 2, 1)
    guard count > 1 else { return width / 2 }
    return padX + usable * CGFloat(index) / CGFloat(count - 1)
  }

  private func yPos(hitRate: Double) -> CGFloat {
    let clamped = min(max(hitRate, 0), 1)
    let usable = plotHeight - topInset - bottomInset
    return topInset + usable * (1 - CGFloat(clamped))
  }

  private func nearestTurnIndex(at x: CGFloat, width: CGFloat) -> Int? {
    guard !turns.isEmpty else { return nil }
    guard turns.count > 1 else { return turns[0].turnIndex }
    let usable = max(width - padX * 2, 1)
    let ratio = min(max((x - padX) / usable, 0), 1)
    let idx = Int((ratio * CGFloat(turns.count - 1)).rounded())
    return turns[min(max(idx, 0), turns.count - 1)].turnIndex
  }

  var body: some View {
    GeometryReader { geo in
      let width = max(geo.size.width, 1)
      Canvas { ctx, size in
        let baselineY = size.height - bottomInset
        let ceilingY = topInset

        // Faint 100% ceiling guide & crisp 0% baseline.
        var ceiling = Path()
        ceiling.move(to: CGPoint(x: 0, y: ceilingY))
        ceiling.addLine(to: CGPoint(x: size.width, y: ceilingY))
        ctx.stroke(
          ceiling,
          with: .color(Palette.line.opacity(0.32)),
          style: StrokeStyle(lineWidth: 0.5, dash: [2, 3])
        )

        var baseline = Path()
        baseline.move(to: CGPoint(x: 0, y: baselineY))
        baseline.addLine(to: CGPoint(x: size.width, y: baselineY))
        ctx.stroke(baseline, with: .color(Palette.line.opacity(0.65)), lineWidth: 0.5)

        guard !turns.isEmpty else { return }

        let points = turns.enumerated().map { idx, turn in
          CGPoint(
            x: xPos(index: idx, count: turns.count, width: size.width),
            y: yPos(hitRate: turn.hitRate)
          )
        }

        if points.count >= 2 {
          let linePath = monotonePath(through: points)

          // Soft vertical paper wash beneath the curve.
          var areaPath = linePath
          areaPath.addLine(to: CGPoint(x: points.last!.x, y: baselineY))
          areaPath.addLine(to: CGPoint(x: points.first!.x, y: baselineY))
          areaPath.closeSubpath()

          ctx.fill(
            areaPath,
            with: .linearGradient(
              Gradient(colors: [overallTone.opacity(0.16), overallTone.opacity(0.0)]),
              startPoint: CGPoint(x: 0, y: ceilingY),
              endPoint: CGPoint(x: 0, y: baselineY)
            )
          )

          ctx.stroke(
            linePath,
            with: .color(overallTone.opacity(0.88)),
            style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round)
          )
        } else if let only = points.first {
          var stem = Path()
          stem.move(to: CGPoint(x: only.x, y: baselineY))
          stem.addLine(to: only)
          ctx.stroke(stem, with: .color(overallTone.opacity(0.5)), lineWidth: 1.2)
        }

        // Rose break-knots with delicate drop stems to baseline.
        for (idx, turn) in turns.enumerated() where turn.cacheBroke {
          let pt = points[idx]
          var drop = Path()
          drop.move(to: pt)
          drop.addLine(to: CGPoint(x: pt.x, y: baselineY))
          ctx.stroke(drop, with: .color(Palette.rose.opacity(0.45)), lineWidth: 0.75)

          let halo = CGRect(x: pt.x - 3.5, y: pt.y - 3.5, width: 7, height: 7)
          ctx.fill(Path(ellipseIn: halo), with: .color(Palette.surface))
          let core = CGRect(x: pt.x - 2.2, y: pt.y - 2.2, width: 4.4, height: 4.4)
          ctx.fill(Path(ellipseIn: core), with: .color(Palette.rose))
        }

        // Terminal calligraphic bead on the latest turn.
        if let lastTurn = turns.last, let lastPt = points.last, !lastTurn.cacheBroke, activeTurnIndex != lastTurn.turnIndex {
          let halo = CGRect(x: lastPt.x - 3, y: lastPt.y - 3, width: 6, height: 6)
          ctx.fill(Path(ellipseIn: halo), with: .color(Palette.surface))
          let dot = CGRect(x: lastPt.x - 1.9, y: lastPt.y - 1.9, width: 3.8, height: 3.8)
          ctx.fill(Path(ellipseIn: dot), with: .color(overallTone))
        }

        // Interactive hover/pinned scrub hairline & crisp ring bead.
        if let activeIdx = activeTurnIndex,
          let arrayIdx = turns.firstIndex(where: { $0.turnIndex == activeIdx })
        {
          let pt = points[arrayIdx]
          let turn = turns[arrayIdx]
          let ringTone = turn.cacheBroke ? Palette.rose : overallTone

          var guide = Path()
          guide.move(to: CGPoint(x: pt.x, y: ceilingY))
          guide.addLine(to: CGPoint(x: pt.x, y: baselineY))
          ctx.stroke(guide, with: .color(Palette.ink4.opacity(0.45)), lineWidth: 0.75)

          let ring = CGRect(x: pt.x - 3, y: pt.y - 3, width: 6, height: 6)
          ctx.fill(Path(ellipseIn: ring), with: .color(Palette.surface))
          ctx.stroke(Path(ellipseIn: ring), with: .color(ringTone), lineWidth: 1.5)
        }
      }
      .contentShape(.rect)
      .onContinuousHover { phase in
        switch phase {
        case .active(let location):
          onHoverTurn(nearestTurnIndex(at: location.x, width: width))
        case .ended:
          onHoverTurn(nil)
        }
      }
      .gesture(
        SpatialTapGesture()
          .onEnded { value in
            if let idx = nearestTurnIndex(at: value.location.x, width: width) {
              onPinTurn(idx)
            }
          }
      )
    }
    .frame(height: plotHeight)
  }

  /// Fritsch-Carlson-clamped monotone cubic Bezier path so steep cache dips never overshoot 0% or 100%.
  private func monotonePath(through pts: [CGPoint]) -> Path {
    var path = Path()
    guard let first = pts.first else { return path }
    path.move(to: first)
    guard pts.count > 1 else { return path }
    if pts.count == 2 {
      path.addLine(to: pts[1])
      return path
    }

    let n = pts.count
    var dx = [CGFloat](repeating: 0, count: n - 1)
    var dy = [CGFloat](repeating: 0, count: n - 1)
    var slope = [CGFloat](repeating: 0, count: n - 1)
    for i in 0..<(n - 1) {
      dx[i] = max(pts[i + 1].x - pts[i].x, 0.001)
      dy[i] = pts[i + 1].y - pts[i].y
      slope[i] = dy[i] / dx[i]
    }

    var tangents = [CGFloat](repeating: 0, count: n)
    tangents[0] = slope[0]
    tangents[n - 1] = slope[n - 2]
    for i in 1..<(n - 1) {
      tangents[i] = slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) * 0.5
    }

    for i in 0..<(n - 1) {
      if abs(slope[i]) < 1e-6 {
        tangents[i] = 0
        tangents[i + 1] = 0
      } else {
        let a = tangents[i] / slope[i]
        let b = tangents[i + 1] / slope[i]
        let mag = hypot(a, b)
        if mag > 3 {
          let scale = 3 / mag
          tangents[i] = scale * a * slope[i]
          tangents[i + 1] = scale * b * slope[i]
        }
      }
    }

    for i in 0..<(n - 1) {
      let segX = dx[i] / 3
      let c1 = CGPoint(x: pts[i].x + segX, y: pts[i].y + tangents[i] * segX)
      let c2 = CGPoint(x: pts[i + 1].x - segX, y: pts[i + 1].y - tangents[i + 1] * segX)
      path.addCurve(to: pts[i + 1], control1: c1, control2: c2)
    }
    return path
  }
}

// MARK: Copy & Formatting Helpers

enum ContextObservabilityCopy {
  static func breakReasonLabel(_ reason: CacheBreakReason) -> String {
    switch reason {
    case .modelSwitch: "切换模型"
    case .compaction: "触发压缩"
    case .prefixDrift: "前缀漂移"
    case .coldStart: "冷启动"
    }
  }

  static func turnTooltip(_ turn: TurnCacheMetric) -> String {
    let pct = Int((min(max(turn.hitRate, 0), 1) * 100).rounded())
    var parts = ["第 \(turn.turnIndex) 轮", "命中 \(pct)%"]
    let shortModel = turn.model.split(separator: "/").last.map(String.init) ?? turn.model
    if !shortModel.isEmpty { parts.append(shortModel) }
    if turn.cacheReadTokens > 0 { parts.append("读回 \(compact(turn.cacheReadTokens))") }
    if turn.inputTokens > 0 { parts.append("输入 \(compact(turn.inputTokens))") }
    if let reason = turn.breakReason { parts.append("失效：\(breakReasonLabel(reason))") }
    return parts.joined(separator: " · ")
  }

  static func localizedWarning(
    _ diagnostic: ObservabilityDiagnostic,
    inspection: ContextInspection?,
    contextFraction: Double
  ) -> String {
    guard let insp = inspection else { return diagnostic.message }
    switch diagnostic.code {
    case "high_context_occupancy":
      let pct = Int(((insp.occupancyRatio ?? contextFraction) * 100).rounded())
      return "上下文已达 \(pct)%，建议压缩或开新对话"
    case "low_cache_hit_rate":
      let pct = Int((min(max(insp.overallCacheHitRate, 0), 1) * 100).rounded())
      return "缓存命中仅 \(pct)%，留意模型切换或前缀变化"
    case "model_switch_cache_break":
      let switches = insp.turns.filter { $0.cacheBroke && $0.breakReason == .modelSwitch }.count
      return switches > 0 ? "切模型致缓存失效 \(switches) 次" : "切模型导致缓存失效"
    case "large_tool_results":
      let total = max(insp.breakdown.totalEstimatedTokens, 1)
      let pct = Int((Double(insp.breakdown.toolResults) / Double(total) * 100).rounded())
      if let top = insp.topToolOutputs.first {
        return "工具输出占 \(pct)%（最大 \(top.toolName) \(compact(top.estimatedTokens))）"
      }
      return "工具输出占 \(pct)%"
    default:
      return diagnostic.message
    }
  }

  /// Cleans literal escape sequences (`\n`, `\t`, `\r`) and collapses whitespace for scannable 1-line previews.
  static func sanitizedPreview(_ raw: String) -> String {
    raw
      .replacingOccurrences(of: "\\r\\n", with: " ")
      .replacingOccurrences(of: "\\n", with: " ")
      .replacingOccurrences(of: "\\t", with: " ")
      .replacingOccurrences(of: "\\r", with: " ")
      .replacingOccurrences(of: "\r\n", with: " ")
      .replacingOccurrences(of: "\n", with: " ")
      .replacingOccurrences(of: "\t", with: " ")
      .replacingOccurrences(of: "\r", with: " ")
      .split(whereSeparator: \.isWhitespace)
      .joined(separator: " ")
  }
}
