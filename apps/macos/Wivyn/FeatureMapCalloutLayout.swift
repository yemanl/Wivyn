import AppKit
import CoreGraphics
import Foundation
import WivynKit

// MARK: - Precision Anatomy Geometry & Dual-Axis Orthogonal Callout Solver

/// One computed margin callout for an Apple-style hardware anatomy plate.
struct FeatureCalloutPlacement: Identifiable {
  enum Side { case left, right, top, bottom }

  let id: String
  let index: Int
  let term: FeatureTerm
  let side: Side
  let childCount: Int
  let anchorPoint: CGPoint
  let boundsRect: CGRect?
  /// Crisp 90-degree orthogonal polyline points from `anchorPoint` to the callout badge edge.
  let leaderPoints: [CGPoint]
  let labelRect: CGRect

  var indexCode: String { String(format: "%02d", index) }
}

/// Deterministic layout solver that pins callouts into left/right margins (wide stages / tall plates)
/// or top/bottom architectural rails (landscape plates on medium stages) with zero overlap
/// and 90-degree orthogonal hairline leader lines.
enum FeatureCalloutLayout {
  enum AxisMode { case horizontal, vertical }

  static let labelHeight: CGFloat = 34
  static let minRowSpacing: CGFloat = 8
  static let shoulderOutset: CGFloat = 14
  static let labelGap: CGFloat = 6

  private struct Candidate {
    let index: Int
    let term: FeatureTerm
    let normalized: CGPoint
    let anchor: CGPoint
    let boundsRect: CGRect?
    let childCount: Int
    var side: FeatureCalloutPlacement.Side
  }

  static func preferredAxis(stageSize: CGSize, plateAspect: CGFloat) -> AxisMode {
    if plateAspect >= 2.1 { return .vertical }
    return (stageSize.width >= 760 || plateAspect < 1.05) ? .horizontal : .vertical
  }

  static func normalizedAnchor(for term: FeatureTerm) -> CGPoint? {
    if let anchor = term.anchor {
      return CGPoint(x: clampUnit(anchor.x), y: clampUnit(anchor.y))
    }
    if let bounds = term.bounds {
      return CGPoint(x: clampUnit(bounds.x + bounds.width * 0.5), y: clampUnit(bounds.y + bounds.height * 0.5))
    }
    return nil
  }

  static func rectInStage(bounds: FeatureRegionBounds, plateRect: CGRect) -> CGRect {
    CGRect(
      x: plateRect.minX + clampUnit(bounds.x) * plateRect.width,
      y: plateRect.minY + clampUnit(bounds.y) * plateRect.height,
      width: max(8, clampUnit(bounds.width) * plateRect.width),
      height: max(8, clampUnit(bounds.height) * plateRect.height)
    )
  }

  static func solve(
    terms: [FeatureTerm],
    childCounts: [String: Int],
    plateRect: CGRect,
    stageSize: CGSize,
    axis: AxisMode,
    marginWidth: CGFloat
  ) -> [FeatureCalloutPlacement] {
    switch axis {
    case .horizontal:
      return solveHorizontal(terms: terms, childCounts: childCounts, plateRect: plateRect, stageSize: stageSize, marginWidth: marginWidth)
    case .vertical:
      return solveVertical(terms: terms, childCounts: childCounts, plateRect: plateRect, stageSize: stageSize)
    }
  }

  private static func buildCandidates(
    terms: [FeatureTerm],
    childCounts: [String: Int],
    plateRect: CGRect,
    sidePicker: (FeatureTerm, CGPoint) -> FeatureCalloutPlacement.Side
  ) -> [Candidate] {
    terms.enumerated().compactMap { idx, term in
      guard let norm = normalizedAnchor(for: term) else { return nil }
      let anchor = CGPoint(x: plateRect.minX + norm.x * plateRect.width, y: plateRect.minY + norm.y * plateRect.height)
      return Candidate(
        index: idx + 1,
        term: term,
        normalized: norm,
        anchor: anchor,
        boundsRect: term.bounds.map { rectInStage(bounds: $0, plateRect: plateRect) },
        childCount: childCounts[term.id] ?? 0,
        side: sidePicker(term, norm)
      )
    }
  }

  // MARK: - Horizontal (Left / Right Margins)

  private static func solveHorizontal(
    terms: [FeatureTerm],
    childCounts: [String: Int],
    plateRect: CGRect,
    stageSize: CGSize,
    marginWidth: CGFloat
  ) -> [FeatureCalloutPlacement] {
    let candidates = buildCandidates(terms: terms, childCounts: childCounts, plateRect: plateRect) { term, norm in
      switch term.calloutSide ?? .auto {
      case .left: .left
      case .right: .right
      case .auto: norm.x < 0.5 ? .left : .right
      }
    }

    let maxPerSide = max(4, Int(floor((stageSize.height - 96) / (labelHeight + minRowSpacing))))
    var left = candidates.filter { $0.side == .left }
    var right = candidates.filter { $0.side == .right }

    if left.count > maxPerSide && right.count < maxPerSide {
      rebalance(from: &left, to: &right, targetSide: .right) { ($0.term.calloutSide ?? .auto) == .auto } order: { $0.normalized.x > $1.normalized.x }
    } else if right.count > maxPerSide && left.count < maxPerSide {
      rebalance(from: &right, to: &left, targetSide: .left) { ($0.term.calloutSide ?? .auto) == .auto } order: { $0.normalized.x < $1.normalized.x }
    }

    let maxRows = max(left.count, right.count)
    let neededH = CGFloat(maxRows) * labelHeight + CGFloat(max(0, maxRows - 1)) * minRowSpacing
    let naturalMinY = min(plateRect.minY - 6, plateRect.midY - neededH * 0.5)
    let naturalMaxY = max(plateRect.maxY + 6, plateRect.midY + neededH * 0.5)
    let minY = max(52, naturalMinY)
    let maxY = min(stageSize.height - 76, naturalMaxY)
    let leftResult = layoutHorizontalColumn(left, side: .left, plateRect: plateRect, stageSize: stageSize, marginWidth: marginWidth, minY: minY, maxY: maxY)
    let rightResult = layoutHorizontalColumn(right, side: .right, plateRect: plateRect, stageSize: stageSize, marginWidth: marginWidth, minY: minY, maxY: maxY)
    return (leftResult + rightResult).sorted { $0.index < $1.index }
  }

  private static func layoutHorizontalColumn(
    _ raw: [Candidate],
    side: FeatureCalloutPlacement.Side,
    plateRect: CGRect,
    stageSize: CGSize,
    marginWidth: CGFloat,
    minY: CGFloat,
    maxY: CGFloat
  ) -> [FeatureCalloutPlacement] {
    guard !raw.isEmpty else { return [] }
    let sorted = raw.sorted {
      if abs($0.anchor.y - $1.anchor.y) > 1 { return $0.anchor.y < $1.anchor.y }
      return side == .left ? $0.anchor.x < $1.anchor.x : $0.anchor.x > $1.anchor.x
    }

    let availableHeight = max(labelHeight, maxY - minY)
    let idealStep = labelHeight + minRowSpacing
    let step = sorted.count > 1 ? min(idealStep, max(labelHeight + 4, (availableHeight - labelHeight) / CGFloat(sorted.count - 1))) : idealStep
    let halfH = labelHeight * 0.5
    let centers = relax1D(targets: sorted.map(\.anchor.y), step: step, lower: minY + halfH, upper: max(minY + halfH, maxY - halfH))

    let safeMargin = max(112, marginWidth)
    return zip(sorted, centers).enumerated().map { rank, pair in
      let (item, centerY) = pair
      let stagger = CGFloat(rank % 3) * 3.0
      let labelRect: CGRect
      let leaderPoints: [CGPoint]

      if side == .left {
        let rightEdge = max(12 + safeMargin, plateRect.minX - shoulderOutset - labelGap - 6)
        let originX = max(12, rightEdge - safeMargin)
        labelRect = CGRect(x: originX, y: centerY - halfH, width: max(96, rightEdge - originX), height: labelHeight)
        let railEnd = CGPoint(x: labelRect.maxX + labelGap, y: centerY)
        let busX = max(railEnd.x + 6, plateRect.minX - shoulderOutset + stagger * 0.6)
        leaderPoints = abs(item.anchor.y - centerY) < 2
          ? [item.anchor, railEnd]
          : [item.anchor, CGPoint(x: busX, y: item.anchor.y), CGPoint(x: busX, y: centerY), railEnd]
      } else {
        let originX = min(stageSize.width - 12 - safeMargin, plateRect.maxX + shoulderOutset + labelGap + 6)
        labelRect = CGRect(x: originX, y: centerY - halfH, width: max(96, min(safeMargin, stageSize.width - 12 - originX)), height: labelHeight)
        let railEnd = CGPoint(x: labelRect.minX - labelGap, y: centerY)
        let busX = min(railEnd.x - 6, plateRect.maxX + shoulderOutset - stagger * 0.6)
        leaderPoints = abs(item.anchor.y - centerY) < 2
          ? [item.anchor, railEnd]
          : [item.anchor, CGPoint(x: busX, y: item.anchor.y), CGPoint(x: busX, y: centerY), railEnd]
      }

      return FeatureCalloutPlacement(
        id: item.term.id, index: item.index, term: item.term, side: side,
        childCount: item.childCount, anchorPoint: item.anchor, boundsRect: item.boundsRect,
        leaderPoints: leaderPoints, labelRect: labelRect
      )
    }
  }

  // MARK: - Vertical (Top / Bottom Architectural Rails)

  private static func solveVertical(
    terms: [FeatureTerm],
    childCounts: [String: Int],
    plateRect: CGRect,
    stageSize: CGSize
  ) -> [FeatureCalloutPlacement] {
    let candidates = buildCandidates(terms: terms, childCounts: childCounts, plateRect: plateRect) { _, norm in
      norm.y < 0.48 ? .top : .bottom
    }

    var top = candidates.filter { $0.side == .top }
    var bottom = candidates.filter { $0.side == .bottom }

    if bottom.count > top.count + 2 {
      rebalance(from: &bottom, to: &top, targetSide: .top, eligible: { _ in true }, order: { $0.normalized.y < $1.normalized.y })
    } else if top.count > bottom.count + 2 {
      rebalance(from: &top, to: &bottom, targetSide: .bottom, eligible: { _ in true }, order: { $0.normalized.y > $1.normalized.y })
    }

    let topResult = layoutVerticalRail(top, side: .top, plateRect: plateRect, stageSize: stageSize)
    let bottomResult = layoutVerticalRail(bottom, side: .bottom, plateRect: plateRect, stageSize: stageSize)
    return (topResult + bottomResult).sorted { $0.index < $1.index }
  }

  private static func layoutVerticalRail(
    _ raw: [Candidate],
    side: FeatureCalloutPlacement.Side,
    plateRect: CGRect,
    stageSize: CGSize
  ) -> [FeatureCalloutPlacement] {
    guard !raw.isEmpty else { return [] }
    let sorted = raw.sorted {
      if abs($0.anchor.x - $1.anchor.x) > 1 { return $0.anchor.x < $1.anchor.x }
      return side == .top ? $0.anchor.y < $1.anchor.y : $0.anchor.y > $1.anchor.y
    }

    let minX: CGFloat = 16
    let maxX: CGFloat = stageSize.width - 16
    let gap: CGFloat = 8
    let badgeW = min(168, max(108, (max(120, maxX - minX) - gap * CGFloat(max(0, sorted.count - 1))) / CGFloat(sorted.count)))
    let halfW = badgeW * 0.5
    let centers = relax1D(targets: sorted.map(\.anchor.x), step: badgeW + gap, lower: minX + halfW, upper: max(minX + halfW, maxX - halfW))
    let railY = side == .top ? max(52, plateRect.minY - 30 - labelHeight) : min(stageSize.height - 70 - labelHeight, plateRect.maxY + 30)

    return zip(sorted, centers).enumerated().map { rank, pair in
      let (item, centerX) = pair
      let labelRect = CGRect(x: centerX - halfW, y: railY, width: badgeW, height: labelHeight)
      let stagger = CGFloat(rank % 4) * 3.5
      let railEnd = CGPoint(x: centerX, y: side == .top ? labelRect.maxY + 4 : labelRect.minY - 4)
      let busY = side == .top
        ? max(railEnd.y + 5, plateRect.minY - 14 - stagger)
        : min(railEnd.y - 5, plateRect.maxY + 14 + stagger)
      let leaderPoints = abs(item.anchor.x - centerX) < 2
        ? [item.anchor, railEnd]
        : [item.anchor, CGPoint(x: item.anchor.x, y: busY), CGPoint(x: centerX, y: busY), railEnd]

      return FeatureCalloutPlacement(
        id: item.term.id, index: item.index, term: item.term, side: side,
        childCount: item.childCount, anchorPoint: item.anchor, boundsRect: item.boundsRect,
        leaderPoints: leaderPoints, labelRect: labelRect
      )
    }
  }

  private static func rebalance(
    from source: inout [Candidate],
    to target: inout [Candidate],
    targetSide: FeatureCalloutPlacement.Side,
    eligible: (Candidate) -> Bool,
    order: (Candidate, Candidate) -> Bool
  ) {
    for item in source.filter(eligible).sorted(by: order) where source.count > target.count + 1 {
      if let idx = source.firstIndex(where: { $0.term.id == item.term.id }) {
        var moved = source.remove(at: idx)
        moved.side = targetSide
        target.append(moved)
      }
    }
  }

  private static func relax1D(targets: [CGFloat], step: CGFloat, lower: CGFloat, upper: CGFloat) -> [CGFloat] {
    guard !targets.isEmpty else { return [] }
    var centers = targets.map { min(max($0, lower), upper) }
    for i in 1..<centers.count where centers[i] < centers[i - 1] + step {
      centers[i] = centers[i - 1] + step
    }
    if let last = centers.last, last > upper {
      centers[centers.count - 1] = upper
      for i in stride(from: centers.count - 2, through: 0, by: -1) where centers[i] > centers[i + 1] - step {
        centers[i] = centers[i + 1] - step
      }
    }
    return centers.map { min(max($0, lower), upper) }
  }

  // MARK: - Dimension Formatting & Optical Cropping

  static func dimensionBadge(bounds: FeatureRegionBounds, viewport: FeatureViewport?) -> String {
    if let viewport, viewport.width > 0, viewport.height > 0 {
      return "\(Int((bounds.width * viewport.width).rounded())) × \(Int((bounds.height * viewport.height).rounded())) pt"
    }
    return "\(Int((bounds.width * 100).rounded()))% × \(Int((bounds.height * 100).rounded()))%"
  }

  static func cropOpticalLoupe(from image: NSImage, bounds: FeatureRegionBounds, paddingFraction: Double = 0.035) -> NSImage? {
    guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
    let imgW = Double(cg.width), imgH = Double(cg.height)
    guard imgW > 16, imgH > 16 else { return nil }
    let padX = min(0.08, max(paddingFraction, bounds.width * 0.14))
    let padY = min(0.08, max(paddingFraction, bounds.height * 0.18))
    let x0 = max(0, bounds.x - padX), y0 = max(0, bounds.y - padY)
    let x1 = min(1, bounds.x + bounds.width + padX), y1 = min(1, bounds.y + bounds.height + padY)
    let cropRect = CGRect(x: floor(x0 * imgW), y: floor(y0 * imgH), width: max(16, ceil((x1 - x0) * imgW)), height: max(16, ceil((y1 - y0) * imgH)))
      .intersection(CGRect(x: 0, y: 0, width: imgW, height: imgH))
    guard !cropRect.isEmpty, let cropped = cg.cropping(to: cropRect) else { return nil }
    return NSImage(cgImage: cropped, size: NSSize(width: cropped.width / 2, height: cropped.height / 2))
  }

  static func cropSubAssemblyPlate(from image: NSImage, bounds: FeatureRegionBounds, margin: Double = 0.02) -> (image: NSImage, cropBounds: FeatureRegionBounds)? {
    guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
    let imgW = Double(cg.width), imgH = Double(cg.height)
    guard imgW > 16, imgH > 16 else { return nil }
    let x0 = max(0, bounds.x - margin), y0 = max(0, bounds.y - margin)
    let x1 = min(1, bounds.x + bounds.width + margin), y1 = min(1, bounds.y + bounds.height + margin)
    let w = max(0.05, x1 - x0), h = max(0.05, y1 - y0)
    let cropRect = CGRect(x: floor(x0 * imgW), y: floor(y0 * imgH), width: max(16, ceil(w * imgW)), height: max(16, ceil(h * imgH)))
      .intersection(CGRect(x: 0, y: 0, width: imgW, height: imgH))
    guard !cropRect.isEmpty, let cropped = cg.cropping(to: cropRect) else { return nil }
    return (NSImage(cgImage: cropped, size: NSSize(width: cropped.width / 2, height: cropped.height / 2)), FeatureRegionBounds(x: x0, y: y0, width: w, height: h))
  }

  static func paddedCropBounds(around bounds: FeatureRegionBounds, marginX: Double = 0.025, marginY: Double = 0.025) -> FeatureRegionBounds {
    let x0 = max(0, bounds.x - marginX)
    let y0 = max(0, bounds.y - marginY)
    let x1 = min(1, bounds.x + bounds.width + marginX)
    let y1 = min(1, bounds.y + bounds.height + marginY)
    return FeatureRegionBounds(x: x0, y: y0, width: max(0.04, x1 - x0), height: max(0.04, y1 - y0))
  }

  /// Remaps a term into `crop` without clamping off-edge geometry so sibling/parent context clips cleanly.
  static func remapTermUnclamped(_ term: FeatureTerm, into crop: FeatureRegionBounds) -> FeatureTerm {
    var remapped = term
    if let b = term.bounds {
      remapped.bounds = FeatureRegionBounds(
        x: (b.x - crop.x) / crop.width,
        y: (b.y - crop.y) / crop.height,
        width: b.width / crop.width,
        height: b.height / crop.height
      )
    }
    if let a = term.anchor {
      remapped.anchor = FeatureAnchor(
        x: (a.x - crop.x) / crop.width,
        y: (a.y - crop.y) / crop.height
      )
    }
    return remapped
  }

  static func remapTerm(_ term: FeatureTerm, into crop: FeatureRegionBounds) -> FeatureTerm {
    var remapped = term
    if let b = term.bounds {
      let cx = min(max((b.x - crop.x) / crop.width, 0), 1)
      let cy = min(max((b.y - crop.y) / crop.height, 0), 1)
      remapped.bounds = FeatureRegionBounds(x: cx, y: cy, width: min(max(b.width / crop.width, 0), 1 - cx), height: min(max(b.height / crop.height, 0), 1 - cy))
    }
    if let a = term.anchor {
      remapped.anchor = FeatureAnchor(x: min(max((a.x - crop.x) / crop.width, 0), 1), y: min(max((a.y - crop.y) / crop.height, 0), 1))
    }
    return remapped
  }

  static func fittedSize(aspect: CGFloat, in container: CGSize) -> CGSize {
    let safeAspect = max(0.28, min(4.2, aspect))
    let wByH = container.height * safeAspect
    return wByH <= container.width ? CGSize(width: wByH, height: container.height) : CGSize(width: container.width, height: container.width / safeAspect)
  }

  private static func clampUnit(_ value: Double) -> CGFloat {
    CGFloat(min(max(value, 0), 1))
  }
}
