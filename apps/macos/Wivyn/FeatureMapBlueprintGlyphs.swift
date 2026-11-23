import SwiftUI
import WivynKit

// MARK: - Precision Vector Archetype Drawers

/// Draws resolution-independent Apple CAD wireframe schematics for every UI component archetype.
enum BlueprintGlyphDrawer {
  /// Resolves an explicit `term.blueprint` or infers the closest visual archetype from kind/category/name.
  static func resolveBlueprint(for term: FeatureTerm) -> FeatureBlueprint {
    if let explicit = term.blueprint { return explicit }
    let key = "\(term.id) \(term.term) \(term.category ?? "")".lowercased()
    if key.contains("title") && (term.kind == .region || key.contains("strip")) { return .titlebar }
    if key.contains("sidebar") && term.kind == .region { return .sidebar }
    if key.contains("search") { return .search }
    if key.contains("composer") && term.kind == .region { return .composer }
    if key.contains("transcript") || key.contains("stream") { return .stream }
    if key.contains("bubble") { return .bubble }
    if key.contains("trace") { return .trace }
    if key.contains("prose") { return .prose }
    if key.contains("diff") || key.contains("change") { return .diffBar }
    if key.contains("todo") { return .todoStrip }
    if key.contains("switch") { return .switch }
    if key.contains("facet") || key.contains("choice") || key.contains("segment") { return .segmented }
    if key.contains("meter") || key.contains("gauge") || key.contains("context") { return .gauge }
    if key.contains("thread") || key.contains("timeline") { return .timeline }
    if key.contains("status") || key.contains("sleep") { return .statusStrip }
    if key.contains("input") { return .input }
    if key.contains("list") || key.contains("section") || key.contains("recent") || key.contains("project") {
      return term.category == "navigation" ? .navList : .cardList
    }
    if key.contains("toggle") || key.contains("trigger") || key.contains("back") { return .iconButton }
    if key.contains("button") || key.contains("send") { return .button }
    if key.contains("pill") || key.contains("picker") { return .pill }
    switch term.kind {
    case .region: return .region
    case .control: return .button
    case .indicator: return .badge
    case .overlay: return .card
    case .component, nil: return .card
    }
  }

  static func draw(
    blueprint: FeatureBlueprint,
    term: FeatureTerm,
    rect: CGRect,
    depth: Int,
    isActive: Bool,
    isInFocusTree: Bool,
    isCroppedMacro: Bool,
    in ctx: inout GraphicsContext
  ) {
    let accent = isActive || (isInFocusTree && depth > 0)
    let strokeColor = accent ? Palette.wisteria.opacity(isActive ? 0.92 : 0.65) : Palette.line2.opacity(depth == 0 ? 0.85 : 0.72)
    let inkStrong = accent ? Palette.wisteriaInk : Palette.ink3.opacity(0.68)
    let inkMuted = accent ? Palette.wisteria.opacity(0.45) : Palette.ink4.opacity(0.38)
    let fillTint = isActive ? Palette.wisteriaSoft.opacity(0.36) : nil

    switch blueprint {
    case .titlebar:
      ctx.fill(Path(rect), with: .color(fillTint ?? Palette.canvas.opacity(0.88)))
      var bottom = Path()
      bottom.move(to: CGPoint(x: rect.minX, y: rect.maxY))
      bottom.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
      ctx.stroke(bottom, with: .color(strokeColor), lineWidth: 0.75)

    case .sidebar:
      ctx.fill(Path(rect), with: .color(fillTint ?? Palette.canvas.opacity(0.85)))
      var edge = Path()
      edge.move(to: CGPoint(x: rect.maxX, y: rect.minY))
      edge.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
      ctx.stroke(edge, with: .color(strokeColor), lineWidth: 0.85)

    case .search:
      let r = min(7, rect.height * 0.34)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.paper))
      ctx.stroke(p, with: .color(strokeColor), lineWidth: 0.75)
      let iconR = min(4.2, rect.height * 0.21)
      let cx = rect.minX + max(9, rect.height * 0.45)
      let cy = rect.midY
      ctx.stroke(Path(ellipseIn: CGRect(x: cx - iconR, y: cy - iconR, width: iconR * 2, height: iconR * 2)), with: .color(inkStrong), lineWidth: 0.9)
      var stem = Path()
      stem.move(to: CGPoint(x: cx + iconR * 0.7, y: cy + iconR * 0.7))
      stem.addLine(to: CGPoint(x: cx + iconR * 1.45, y: cy + iconR * 1.45))
      ctx.stroke(stem, with: .color(inkStrong), lineWidth: 0.9)
      drawRhythmBar(in: &ctx, x: cx + iconR * 2.4, cy: cy, width: min(rect.width * 0.38, max(16, rect.width - 48)), height: max(2.2, rect.height * 0.16), color: inkMuted)
      if rect.width > 64 {
        let capW = min(20, rect.width * 0.18)
        let capH = rect.height * 0.56
        let cap = CGRect(x: rect.maxX - capW - 5, y: rect.midY - capH * 0.5, width: capW, height: capH)
        ctx.fill(Path(roundedRect: cap, cornerRadius: 3), with: .color(Palette.well))
        ctx.stroke(Path(roundedRect: cap, cornerRadius: 3), with: .color(Palette.line), lineWidth: 0.6)
      }

    case .navList:
      drawSubtleZoneFrame(in: &ctx, rect: rect, fill: fillTint, stroke: isActive ? strokeColor : Palette.lineSoft.opacity(0.65), dashed: !isActive)
      let padX = min(8, rect.width * 0.06)
      let rowH = max(12, min(22, rect.height / 5.5))
      let count = max(2, min(7, Int((rect.height - 6) / rowH)))
      let widths: [CGFloat] = [0.64, 0.52, 0.74, 0.46, 0.68, 0.56, 0.42]
      for i in 0..<count {
        let y = rect.minY + 4 + CGFloat(i) * rowH
        let cy = y + rowH * 0.5
        if i == 0 {
          let rowBg = CGRect(x: rect.minX + 2, y: y + 1, width: max(8, rect.width - 4), height: rowH - 2)
          ctx.fill(Path(roundedRect: rowBg, cornerRadius: 4), with: .color(accent ? Palette.wisteriaSoft.opacity(0.55) : Palette.well.opacity(0.85)))
        }
        let sq = min(8, rowH * 0.42)
        let iconRect = CGRect(x: rect.minX + padX, y: cy - sq * 0.5, width: sq, height: sq)
        ctx.fill(Path(roundedRect: iconRect, cornerRadius: 2), with: .color(i == 0 ? inkStrong : inkMuted))
        let barX = iconRect.maxX + 6
        let availW = max(8, rect.maxX - barX - padX - 14)
        drawRhythmBar(in: &ctx, x: barX, cy: cy, width: availW * widths[i % widths.count], height: max(2.2, rowH * 0.17), color: i == 0 ? inkStrong : inkMuted)
        let dotR: CGFloat = 1.6
        ctx.fill(Path(ellipseIn: CGRect(x: rect.maxX - padX - dotR * 2, y: cy - dotR, width: dotR * 2, height: dotR * 2)), with: .color(inkMuted.opacity(0.7)))
      }

    case .stream:
      ctx.fill(Path(rect), with: .color(fillTint ?? Palette.paper))
      // Swiss editorial reading-column guide rails
      let colInset = rect.width * 0.14
      var guides = Path()
      guides.move(to: CGPoint(x: rect.minX + colInset, y: rect.minY + 8))
      guides.addLine(to: CGPoint(x: rect.minX + colInset, y: rect.maxY - 8))
      guides.move(to: CGPoint(x: rect.maxX - colInset, y: rect.minY + 8))
      guides.addLine(to: CGPoint(x: rect.maxX - colInset, y: rect.maxY - 8))
      ctx.stroke(guides, with: .color(accent ? Palette.wisteria.opacity(0.32) : Palette.lineSoft.opacity(0.85)), style: StrokeStyle(lineWidth: 0.65, dash: [3, 3]))

    case .bubble:
      let r = min(11, rect.height * 0.34)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(isActive ? Palette.wisteriaSoft.opacity(0.75) : Palette.wisteriaSoft.opacity(0.55)))
      ctx.stroke(p, with: .color(accent ? Palette.wisteria.opacity(0.85) : Palette.wisteria.opacity(0.28)), lineWidth: 0.8)
      let padX = min(12, rect.width * 0.08)
      let barH = max(2.4, min(4.2, rect.height * 0.12))
      drawRhythmBar(in: &ctx, x: rect.minX + padX, cy: rect.minY + rect.height * 0.36, width: max(12, (rect.width - padX * 2) * 0.88), height: barH, color: inkStrong.opacity(0.65))
      drawRhythmBar(in: &ctx, x: rect.minX + padX, cy: rect.minY + rect.height * 0.66, width: max(10, (rect.width - padX * 2) * 0.56), height: barH, color: inkMuted)

    case .trace:
      let r = min(7, rect.height * 0.36)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.surface))
      ctx.stroke(p, with: .color(strokeColor), lineWidth: 0.7)
      let pip = min(7, rect.height * 0.44)
      let cy = rect.midY
      for i in 0..<3 {
        let px = rect.minX + 7 + CGFloat(i) * (pip + 3.5)
        ctx.stroke(Path(roundedRect: CGRect(x: px, y: cy - pip * 0.5, width: pip, height: pip), cornerRadius: 1.8), with: .color(inkStrong), lineWidth: 0.75)
      }
      let startX = rect.minX + 12 + (pip + 3.5) * 3
      let barW = max(12, (rect.maxX - startX - 28) * 0.75)
      drawRhythmBar(in: &ctx, x: startX, cy: cy, width: barW, height: max(2.2, rect.height * 0.16), color: inkStrong.opacity(0.75))
      if rect.width > 90 {
        let pill = CGRect(x: rect.maxX - 24, y: cy - 4, width: 16, height: 8)
        ctx.fill(Path(roundedRect: pill, cornerRadius: 4), with: .color(Palette.well))
      }

    case .prose:
      drawSubtleZoneFrame(in: &ctx, rect: rect, fill: fillTint, stroke: isActive ? strokeColor : Palette.lineSoft.opacity(0.6), dashed: !isActive)
      let padX = min(10, rect.width * 0.04)
      let padY = min(10, rect.height * 0.08)
      let lines = max(3, min(7, Int((rect.height - padY * 2) / 14)))
      let lineStep = (rect.height - padY * 2) / CGFloat(lines)
      let barH = max(2.4, min(4.2, lineStep * 0.28))
      let ratios: [CGFloat] = [0.44, 0.92, 0.84, 0.76, 0.88, 0.62, 0.48]
      for i in 0..<lines {
        let cy = rect.minY + padY + (CGFloat(i) + 0.5) * lineStep
        let indent: CGFloat = (i >= 1 && i <= 3) ? 10 : 0
        if indent > 0 {
          ctx.fill(Path(ellipseIn: CGRect(x: rect.minX + padX + 2, y: cy - 1.5, width: 3, height: 3)), with: .color(inkStrong))
        }
        let maxW = max(10, rect.width - padX * 2 - indent)
        let w = maxW * ratios[i % ratios.count]
        drawRhythmBar(in: &ctx, x: rect.minX + padX + indent, cy: cy, width: w, height: barH, color: i == 0 ? inkStrong : inkMuted)
        if i == 1 && w > 60 {
          let codeChip = CGRect(x: rect.minX + padX + indent + w * 0.24, y: cy - barH * 0.9, width: min(36, w * 0.24), height: barH * 1.8)
          ctx.fill(Path(roundedRect: codeChip, cornerRadius: 2.5), with: .color(Palette.codeFill))
          ctx.stroke(Path(roundedRect: codeChip, cornerRadius: 2.5), with: .color(Palette.codeBorder), lineWidth: 0.5)
        }
      }

    case .diffBar:
      let r = min(6, rect.height * 0.38)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.well.opacity(0.65)))
      ctx.stroke(p, with: .color(strokeColor), lineWidth: 0.65)
      let cy = rect.midY
      drawRhythmBar(in: &ctx, x: rect.minX + 8, cy: cy, width: min(46, rect.width * 0.26), height: max(2.2, rect.height * 0.18), color: inkStrong)
      let plusX = rect.minX + 14 + min(46, rect.width * 0.26)
      drawRhythmBar(in: &ctx, x: plusX, cy: cy, width: 14, height: max(2.6, rect.height * 0.2), color: Palette.moss.opacity(0.8))
      drawRhythmBar(in: &ctx, x: plusX + 18, cy: cy, width: 10, height: max(2.6, rect.height * 0.2), color: Palette.rose.opacity(0.75))

    case .composer:
      let r = min(13, min(rect.width, rect.height) * 0.16)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.surface))
      ctx.stroke(p, with: .color(isActive ? Palette.wisteria : Palette.line2), lineWidth: isActive ? 1.15 : 0.9)
      let splitY = rect.minY + rect.height * 0.72
      var div = Path()
      div.move(to: CGPoint(x: rect.minX + 8, y: splitY))
      div.addLine(to: CGPoint(x: rect.maxX - 8, y: splitY))
      ctx.stroke(div, with: .color(Palette.lineSoft), lineWidth: 0.6)

    case .todoStrip:
      let r = min(8, rect.height * 0.35)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.well.opacity(0.85)))
      ctx.stroke(p, with: .color(strokeColor), lineWidth: 0.7)
      let cy = rect.midY
      let rad = min(4.5, rect.height * 0.24)
      ctx.stroke(Path(ellipseIn: CGRect(x: rect.minX + 9, y: cy - rad, width: rad * 2, height: rad * 2)), with: .color(inkStrong), lineWidth: 0.9)
      drawRhythmBar(in: &ctx, x: rect.minX + 15 + rad * 2, cy: cy, width: min(rect.width * 0.42, max(16, rect.width - 56)), height: max(2.4, rect.height * 0.16), color: inkStrong)
      if rect.width > 72 {
        let badge = CGRect(x: rect.maxX - 28, y: cy - 4.5, width: 20, height: 9)
        ctx.fill(Path(roundedRect: badge, cornerRadius: 4), with: .color(Palette.paper))
        ctx.stroke(Path(roundedRect: badge, cornerRadius: 4), with: .color(Palette.line), lineWidth: 0.5)
      }

    case .input:
      let r = min(8, rect.height * 0.28)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.paper))
      ctx.stroke(p, with: .color(accent ? Palette.wisteria.opacity(0.85) : Palette.line), lineWidth: 0.8)
      let cy = rect.midY
      var caret = Path()
      let ch = min(14, rect.height * 0.46)
      caret.move(to: CGPoint(x: rect.minX + 10, y: cy - ch * 0.5))
      caret.addLine(to: CGPoint(x: rect.minX + 10, y: cy + ch * 0.5))
      ctx.stroke(caret, with: .color(Palette.wisteria), lineWidth: 1.2)
      drawRhythmBar(in: &ctx, x: rect.minX + 16, cy: cy, width: max(12, (rect.width - 28) * 0.62), height: max(2.5, min(4.2, rect.height * 0.14)), color: inkMuted)

    case .button:
      let r = min(8, min(rect.width, rect.height) * 0.30)
      let p = Path(roundedRect: rect, cornerRadius: r)
      let primary = term.id.contains("send") || term.id.contains("gateway") || isActive
      ctx.fill(p, with: .color(primary ? Palette.wisteria : Palette.wisteriaSoft))
      ctx.stroke(p, with: .color(primary ? Palette.wisteria : Palette.wisteria.opacity(0.35)), lineWidth: 0.8)
      if rect.width > rect.height * 1.7 {
        drawRhythmBar(in: &ctx, x: rect.midX - rect.width * 0.24, cy: rect.midY, width: rect.width * 0.48, height: max(2.5, rect.height * 0.16), color: primary ? Palette.thumb : Palette.wisteriaInk)
      } else {
        let sq = min(rect.width, rect.height) * 0.34
        let icon = CGRect(x: rect.midX - sq * 0.5, y: rect.midY - sq * 0.5, width: sq, height: sq)
        ctx.fill(Path(roundedRect: icon, cornerRadius: max(1.5, sq * 0.22)), with: .color(primary ? Palette.thumb : Palette.wisteriaInk))
      }

    case .iconButton:
      let r = min(7, min(rect.width, rect.height) * 0.26)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.surface))
      ctx.stroke(p, with: .color(strokeColor), lineWidth: 0.75)
      let s = min(rect.width, rect.height) * 0.24
      var glyph = Path()
      if term.id.contains("attach") || term.id.contains("plus") {
        glyph.move(to: CGPoint(x: rect.midX - s, y: rect.midY))
        glyph.addLine(to: CGPoint(x: rect.midX + s, y: rect.midY))
        glyph.move(to: CGPoint(x: rect.midX, y: rect.midY - s))
        glyph.addLine(to: CGPoint(x: rect.midX, y: rect.midY + s))
      } else {
        glyph.addRoundedRect(in: CGRect(x: rect.midX - s, y: rect.midY - s * 0.8, width: s * 2, height: s * 1.6), cornerSize: CGSize(width: 1.5, height: 1.5))
      }
      ctx.stroke(glyph, with: .color(inkStrong), style: StrokeStyle(lineWidth: 1.0, lineCap: .round))

    case .pill:
      let r = min(8, rect.height * 0.45)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.well))
      ctx.stroke(p, with: .color(strokeColor), lineWidth: 0.7)
      let dotR = min(3.2, rect.height * 0.20)
      let cx = rect.minX + max(7, rect.height * 0.42)
      ctx.fill(Path(ellipseIn: CGRect(x: cx - dotR, y: rect.midY - dotR, width: dotR * 2, height: dotR * 2)), with: .color(inkStrong))
      drawRhythmBar(in: &ctx, x: cx + dotR + 4, cy: rect.midY, width: max(8, rect.maxX - (cx + dotR + 10)), height: max(2.2, rect.height * 0.18), color: inkStrong)

    case .segmented:
      let r = min(8, rect.height * 0.34)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.well))
      ctx.stroke(p, with: .color(strokeColor), lineWidth: 0.75)
      let inset: CGFloat = max(1.8, rect.height * 0.1)
      let segW = (rect.width - inset * 2) / 3.0
      let thumbRect = CGRect(x: rect.minX + inset, y: rect.minY + inset, width: segW, height: rect.height - inset * 2)
      let thumbPath = Path(roundedRect: thumbRect, cornerRadius: max(3, r - inset))
      ctx.fill(thumbPath, with: .color(Palette.surface))
      ctx.stroke(thumbPath, with: .color(accent ? Palette.wisteria.opacity(0.65) : Palette.line), lineWidth: 0.7)
      for i in 0..<3 {
        let sx = rect.minX + inset + CGFloat(i) * segW + segW * 0.24
        drawRhythmBar(in: &ctx, x: sx, cy: rect.midY, width: segW * 0.52, height: max(2.0, rect.height * 0.15), color: i == 0 ? inkStrong : inkMuted)
      }

    case .switch:
      let r = min(rect.height * 0.38, 9)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(Palette.wisteria))
      let pad = max(2, rect.height * 0.12)
      let thumbW = rect.width * 0.48
      let thumbRect = CGRect(x: rect.maxX - pad - thumbW, y: rect.minY + pad, width: thumbW, height: rect.height - pad * 2)
      ctx.fill(Path(roundedRect: thumbRect, cornerRadius: max(2.5, r - pad * 0.7)), with: .color(Palette.thumb))
      var bar = Path()
      bar.move(to: CGPoint(x: thumbRect.midX, y: thumbRect.minY + thumbRect.height * 0.25))
      bar.addLine(to: CGPoint(x: thumbRect.midX, y: thumbRect.maxY - thumbRect.height * 0.25))
      ctx.stroke(bar, with: .color(Palette.wisteria), style: StrokeStyle(lineWidth: 1.1, lineCap: .round))

    case .gauge:
      let r = min(rect.height * 0.38, 8)
      let cx = rect.minX + r + 3
      let cy = rect.midY
      let ringRect = CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2)
      ctx.stroke(Path(ellipseIn: ringRect), with: .color(Palette.line2), lineWidth: max(1.4, r * 0.28))
      var arc = Path()
      arc.addArc(center: CGPoint(x: cx, y: cy), radius: r, startAngle: .degrees(-90), endAngle: .degrees(55), clockwise: false)
      ctx.stroke(arc, with: .color(Palette.wisteria), style: StrokeStyle(lineWidth: max(1.6, r * 0.32), lineCap: .round))
      if rect.width > r * 3.5 {
        drawRhythmBar(in: &ctx, x: cx + r + 5, cy: cy, width: max(8, rect.maxX - (cx + r + 8)), height: max(2.2, rect.height * 0.18), color: inkStrong)
      }

    case .timeline:
      drawSubtleZoneFrame(in: &ctx, rect: rect, fill: fillTint, stroke: isActive ? strokeColor : Palette.lineSoft.opacity(0.65), dashed: !isActive)
      let spineX = rect.minX + min(14, rect.width * 0.08)
      var spine = Path()
      spine.move(to: CGPoint(x: spineX, y: rect.minY + 10))
      spine.addLine(to: CGPoint(x: spineX, y: rect.maxY - 10))
      ctx.stroke(spine, with: .color(Palette.line2), lineWidth: 0.85)
      let nodes = max(2, min(5, Int(rect.height / 36)))
      let stepY = (rect.height - 20) / CGFloat(nodes)
      for i in 0..<nodes {
        let ny = rect.minY + 14 + CGFloat(i) * stepY
        let nr: CGFloat = 3.0
        let nrRect = CGRect(x: spineX - nr, y: ny - nr, width: nr * 2, height: nr * 2)
        if i % 2 == 0 {
          ctx.fill(Path(ellipseIn: nrRect), with: .color(Palette.paper))
          ctx.stroke(Path(ellipseIn: nrRect), with: .color(accent ? Palette.wisteria : inkStrong), lineWidth: 1.0)
        } else {
          ctx.fill(Path(ellipseIn: nrRect), with: .color(accent ? Palette.wisteria : inkStrong))
        }
        let tx = spineX + 10
        let maxW = max(14, rect.maxX - tx - 10)
        drawRhythmBar(in: &ctx, x: tx, cy: ny, width: maxW * 0.34, height: 3.0, color: inkStrong)
        if stepY > 22 {
          drawRhythmBar(in: &ctx, x: tx, cy: ny + 9, width: maxW * 0.82, height: 2.4, color: inkMuted)
        }
      }

    case .cardList:
      let r = min(10, min(rect.width, rect.height) * 0.12)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.surface))
      ctx.stroke(p, with: .color(strokeColor), lineWidth: 0.8)
      let rows = max(2, min(4, Int(rect.height / 28)))
      let rowH = rect.height / CGFloat(rows)
      for i in 0..<rows {
        let ry = rect.minY + CGFloat(i) * rowH
        if i > 0 {
          var div = Path()
          div.move(to: CGPoint(x: rect.minX + 10, y: ry))
          div.addLine(to: CGPoint(x: rect.maxX - 10, y: ry))
          ctx.stroke(div, with: .color(Palette.lineSoft), lineWidth: 0.6)
        }
        let cy = ry + rowH * 0.5
        let badgeR = min(5, rowH * 0.22)
        ctx.fill(Path(ellipseIn: CGRect(x: rect.minX + 10, y: cy - badgeR, width: badgeR * 2, height: badgeR * 2)), with: .color(i == 0 ? Palette.wisteria.opacity(0.75) : inkMuted))
        let tx = rect.minX + 18 + badgeR * 2
        drawRhythmBar(in: &ctx, x: tx, cy: cy - (rowH > 26 ? 3.5 : 0), width: max(14, (rect.width - 68) * (i == 0 ? 0.52 : 0.44)), height: 2.8, color: inkStrong)
        if rowH > 26 {
          drawRhythmBar(in: &ctx, x: tx, cy: cy + 4.5, width: max(12, (rect.width - 68) * 0.68), height: 2.1, color: inkMuted)
        }
        let tag = CGRect(x: rect.maxX - 30, y: cy - 4.5, width: 20, height: 9)
        ctx.fill(Path(roundedRect: tag, cornerRadius: 4), with: .color(Palette.well))
      }

    case .card:
      let r = min(9, min(rect.width, rect.height) * 0.16)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.surface))
      ctx.stroke(p, with: .color(strokeColor), lineWidth: 0.75)
      if rect.height > 26 && rect.width > 40 {
        drawRhythmBar(in: &ctx, x: rect.minX + 10, cy: rect.minY + rect.height * 0.34, width: (rect.width - 20) * 0.55, height: 2.8, color: inkStrong)
        drawRhythmBar(in: &ctx, x: rect.minX + 10, cy: rect.minY + rect.height * 0.64, width: (rect.width - 20) * 0.80, height: 2.2, color: inkMuted)
      }

    case .statusStrip:
      let r = min(8, rect.height * 0.42)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.surface))
      ctx.stroke(p, with: .color(strokeColor), lineWidth: 0.7)
      let cy = rect.midY
      ctx.fill(Path(ellipseIn: CGRect(x: rect.minX + 8, y: cy - 2.5, width: 5, height: 5)), with: .color(Palette.wisteria))
      drawRhythmBar(in: &ctx, x: rect.minX + 18, cy: cy, width: max(12, rect.width * 0.38), height: max(2.2, rect.height * 0.16), color: inkStrong)
      let pillW = min(38, rect.width * 0.28)
      let pill = CGRect(x: rect.maxX - pillW - 5, y: rect.minY + 3, width: pillW, height: max(6, rect.height - 6))
      ctx.fill(Path(roundedRect: pill, cornerRadius: min(5, pill.height * 0.4)), with: .color(Palette.wisteriaSoft))

    case .badge:
      let r = min(7, rect.height * 0.45)
      let p = Path(roundedRect: rect, cornerRadius: r)
      ctx.fill(p, with: .color(fillTint ?? Palette.wisteriaSoft.opacity(0.65)))
      ctx.stroke(p, with: .color(accent ? Palette.wisteria : Palette.wisteria.opacity(0.32)), lineWidth: 0.7)
      drawRhythmBar(in: &ctx, x: rect.minX + rect.width * 0.18, cy: rect.midY, width: rect.width * 0.64, height: max(2.0, rect.height * 0.18), color: inkStrong)

    case .region:
      drawSubtleZoneFrame(in: &ctx, rect: rect, fill: fillTint ?? Palette.surface.opacity(0.45), stroke: strokeColor, dashed: !isActive && !isCroppedMacro)
    }
  }

  private static func drawSubtleZoneFrame(in ctx: inout GraphicsContext, rect: CGRect, fill: Color?, stroke: Color, dashed: Bool) {
    let r = min(8, min(rect.width, rect.height) * 0.12)
    let p = Path(roundedRect: rect, cornerRadius: r)
    if let fill { ctx.fill(p, with: .color(fill)) }
    if dashed {
      ctx.stroke(p, with: .color(stroke), style: StrokeStyle(lineWidth: 0.65, dash: [4, 3]))
    } else {
      ctx.stroke(p, with: .color(stroke), lineWidth: 0.85)
    }
  }

  private static func drawRhythmBar(in ctx: inout GraphicsContext, x: CGFloat, cy: CGFloat, width: CGFloat, height: CGFloat, color: Color) {
    let w = max(4, width)
    let h = max(1.8, height)
    let r = CGRect(x: x, y: cy - h * 0.5, width: w, height: h)
    ctx.fill(Path(roundedRect: r, cornerRadius: h * 0.5), with: .color(color))
  }
}
