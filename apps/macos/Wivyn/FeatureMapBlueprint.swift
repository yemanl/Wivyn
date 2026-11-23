import SwiftUI
import WivynKit

// MARK: - Resolution-Independent Apple CAD Vector Blueprint Surface

/// Renders a screen (or a cropped sub-assembly / optical macro loupe) as a pure vector
/// architectural wireframe schematic using Wivyn's OKLCH `Palette` tokens.
/// Stays mathematically razor-sharp at 60%–300% zoom, in drill-down plates, and in micro loupes.
struct FeatureMapBlueprintSurface: View {
  let screen: FeatureScreen
  /// All terms in the screen (already remapped into `cropBounds` when cropped).
  let allTerms: [FeatureTerm]
  let activeTermId: String?
  let overlayMode: FeatureMapStore.OverlayMode
  let size: CGSize
  let isCroppedMacro: Bool
  let showRuler: Bool

  var body: some View {
    let focusTree = computeFocusTree(activeId: activeTermId, terms: allTerms)
    let ancestorIds = computeAncestors(activeId: activeTermId, terms: allTerms)
    let orderedTerms = sortedForPainting(allTerms)
    let isSpotlight = overlayMode == .spotlight && activeTermId != nil

    Canvas(rendersAsynchronously: false) { ctx, canvasSize in
      // 1. Chassis / Macro Drafting Sheet Backdrop
      let fullRect = CGRect(origin: .zero, size: canvasSize)
      ctx.fill(Path(fullRect), with: .color(isCroppedMacro ? Palette.surface : Palette.paper))

      drawTechnicalGrid(in: &ctx, size: canvasSize, step: isCroppedMacro ? 14 : 24)

      if showRuler {
        drawEdgeRulerTicks(in: &ctx, size: canvasSize)
      }

      // 2. Layered Vector Blueprint Components (Root Regions -> Children -> Leaf Controls)
      for entry in orderedTerms {
        guard let b = entry.term.bounds else { continue }
        let rect = CGRect(
          x: CGFloat(b.x) * canvasSize.width,
          y: CGFloat(b.y) * canvasSize.height,
          width: max(4, CGFloat(b.width) * canvasSize.width),
          height: max(4, CGFloat(b.height) * canvasSize.height)
        )
        guard rect.intersects(fullRect.insetBy(dx: -2, dy: -2)) else { continue }

        let isExactActive = entry.term.id == activeTermId
        let isInFocus = focusTree.contains(entry.term.id)
        let isContextAncestor = ancestorIds.contains(entry.term.id)
        let alpha: Double = if isSpotlight {
          if isInFocus {
            1.0
          } else if isContextAncestor {
            0.48
          } else {
            0.20
          }
        } else {
          1.0
        }

        let blueprint = BlueprintGlyphDrawer.resolveBlueprint(for: entry.term)
        ctx.drawLayer { layerCtx in
          layerCtx.opacity = alpha
          BlueprintGlyphDrawer.draw(
            blueprint: blueprint,
            term: entry.term,
            rect: rect,
            depth: entry.depth,
            isActive: isExactActive,
            isInFocusTree: isInFocus,
            isCroppedMacro: isCroppedMacro,
            in: &layerCtx
          )
        }
      }

      // 3. Window Traffic Lights on Full-Screen Chrome (when screen has a top titlebar or is full window)
      if !isCroppedMacro {
        drawWindowTrafficLights(in: &ctx, size: canvasSize, terms: allTerms)
      }
    }
    .frame(width: size.width, height: size.height)
  }

  // MARK: - Backdrop & Architectural Chrome

  private func drawTechnicalGrid(in ctx: inout GraphicsContext, size: CGSize, step: CGFloat) {
    var grid = Path()
    var x = step
    while x < size.width {
      grid.move(to: CGPoint(x: x, y: 0))
      grid.addLine(to: CGPoint(x: x, y: size.height))
      x += step
    }
    var y = step
    while y < size.height {
      grid.move(to: CGPoint(x: 0, y: y))
      grid.addLine(to: CGPoint(x: size.width, y: y))
      y += step
    }
    ctx.stroke(grid, with: .color(Palette.lineSoft.opacity(isCroppedMacro ? 0.55 : 0.38)), lineWidth: 0.5)
  }

  private func drawEdgeRulerTicks(in ctx: inout GraphicsContext, size: CGSize) {
    var ticks = Path()
    let divisions = 20
    for i in 1..<divisions {
      let frac = CGFloat(i) / CGFloat(divisions)
      let major = i % 5 == 0
      let len: CGFloat = major ? 5.5 : 3.0
      let tx = size.width * frac
      ticks.move(to: CGPoint(x: tx, y: 0))
      ticks.addLine(to: CGPoint(x: tx, y: len))
      let ty = size.height * frac
      ticks.move(to: CGPoint(x: 0, y: ty))
      ticks.addLine(to: CGPoint(x: len, y: ty))
    }
    ctx.stroke(ticks, with: .color(Palette.line2.opacity(0.45)), lineWidth: 0.5)
  }

  private func drawWindowTrafficLights(in ctx: inout GraphicsContext, size: CGSize, terms: [FeatureTerm]) {
    let explicitTitlebar = terms.first(where: { BlueprintGlyphDrawer.resolveBlueprint(for: $0) == .titlebar })
    let titleBarHeight = explicitTitlebar
      .flatMap(\.bounds)
      .map { CGFloat($0.height) * size.height } ?? min(26, size.height * 0.044)
    if explicitTitlebar == nil {
      let chromeRect = CGRect(x: 0, y: 0, width: size.width, height: titleBarHeight)
      ctx.fill(Path(chromeRect), with: .color(Palette.canvas.opacity(0.85)))
      var rule = Path()
      rule.move(to: CGPoint(x: 0, y: titleBarHeight))
      rule.addLine(to: CGPoint(x: size.width, y: titleBarHeight))
      ctx.stroke(rule, with: .color(Palette.line.opacity(0.75)), lineWidth: 0.75)
    }
    let cy = max(9, titleBarHeight * 0.5)
    let r = max(2.6, min(4.2, titleBarHeight * 0.165))
    let gap = r * 2.95
    let startX = max(12, r * 3.4)
    let colors: [Color] = [
      Palette.rose.opacity(0.62),
      Palette.petal.opacity(0.55),
      Palette.moss.opacity(0.62),
    ]
    for (idx, tint) in colors.enumerated() {
      let cx = startX + CGFloat(idx) * gap
      let circle = CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2)
      ctx.fill(Path(ellipseIn: circle), with: .color(tint))
      ctx.stroke(Path(ellipseIn: circle), with: .color(Palette.line2.opacity(0.45)), lineWidth: 0.5)
    }
  }

  // MARK: - Hierarchy Helpers

  private struct PaintEntry {
    let term: FeatureTerm
    let depth: Int
    let area: Double
  }

  private func sortedForPainting(_ terms: [FeatureTerm]) -> [PaintEntry] {
    let byId = Dictionary(uniqueKeysWithValues: terms.map { ($0.id, $0) })
    func depth(of term: FeatureTerm) -> Int {
      var d = 0
      var cur = term.parentId
      var seen: Set<String> = [term.id]
      while let pid = cur, !seen.contains(pid), let p = byId[pid] {
        seen.insert(pid)
        d += 1
        cur = p.parentId
      }
      return d
    }
    return terms.map { term in
      let area = term.bounds.map { $0.width * $0.height } ?? 0
      return PaintEntry(term: term, depth: depth(of: term), area: area)
    }.sorted { lhs, rhs in
      if lhs.depth != rhs.depth { return lhs.depth < rhs.depth }
      return lhs.area > rhs.area
    }
  }

  private func computeFocusTree(activeId: String?, terms: [FeatureTerm]) -> Set<String> {
    guard let activeId else { return [] }
    var result: Set<String> = [activeId]
    var frontier = [activeId]
    while let current = frontier.popLast() {
      for term in terms where term.parentId == current && !result.contains(term.id) {
        result.insert(term.id)
        frontier.append(term.id)
      }
    }
    return result
  }

  private func computeAncestors(activeId: String?, terms: [FeatureTerm]) -> Set<String> {
    guard let activeId else { return [] }
    let byId = Dictionary(uniqueKeysWithValues: terms.map { ($0.id, $0) })
    var result: Set<String> = []
    var cur = byId[activeId]?.parentId
    while let pid = cur, !result.contains(pid), let parent = byId[pid] {
      result.insert(pid)
      cur = parent.parentId
    }
    return result
  }
}
