import SwiftUI
import WivynKit

// MARK: - Precision Leader Lines & Margin Callouts

struct AnatomyLeaderLineLayer: View {
  let placements: [FeatureCalloutPlacement]
  let selectedId: String?
  let hoveredId: String?
  let overlayMode: FeatureMapStore.OverlayMode
  let stageSize: CGSize

  var body: some View {
    let activeId = hoveredId ?? selectedId
    Canvas { ctx, _ in
      let ordered = placements.sorted { lhs, rhs in
        let lActive = lhs.id == activeId
        let rActive = rhs.id == activeId
        return !lActive && rActive
      }

      for item in ordered {
        let isSelected = item.id == selectedId
        let isHovered = item.id == hoveredId
        let isActive = isSelected || isHovered
        let showLine = overlayMode == .anatomy || isActive

        if showLine, item.leaderPoints.count >= 2 {
          var path = Path()
          path.move(to: item.leaderPoints[0])
          for pt in item.leaderPoints.dropFirst() {
            path.addLine(to: pt)
          }

          if isActive {
            // Subtle paper halo keeps the active hairline razor-sharp over busy screenshots.
            ctx.stroke(
              path,
              with: .color(Palette.paper.opacity(0.75)),
              style: StrokeStyle(lineWidth: 3.0, lineCap: .round, lineJoin: .round)
            )
          }

          let lineColor: Color = if isActive {
            Palette.wisteria
          } else if activeId != nil {
            Palette.ink4.opacity(0.42)
          } else {
            Palette.ink3.opacity(0.58)
          }
          let lineWidth: CGFloat = isActive ? 1.35 : 0.8
          ctx.stroke(path, with: .color(lineColor), style: StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round))
        }

        let pinCenter = item.anchorPoint
        if isActive {
          let aura = CGRect(x: pinCenter.x - 8, y: pinCenter.y - 8, width: 16, height: 16)
          ctx.fill(Path(ellipseIn: aura), with: .color(Palette.wisteria.opacity(0.20)))
        }
        let haloRadius: CGFloat = isActive ? 4.5 : 3.2
        let halo = CGRect(x: pinCenter.x - haloRadius, y: pinCenter.y - haloRadius, width: haloRadius * 2, height: haloRadius * 2)
        ctx.fill(Path(ellipseIn: halo), with: .color(Palette.paper))

        let coreRadius: CGFloat = isActive ? 2.8 : 2.0
        let core = CGRect(x: pinCenter.x - coreRadius, y: pinCenter.y - coreRadius, width: coreRadius * 2, height: coreRadius * 2)
        let coreColor: Color = isActive ? Palette.wisteria : (activeId != nil ? Palette.ink4.opacity(0.6) : Palette.wisteria.opacity(0.85))
        ctx.fill(Path(ellipseIn: core), with: .color(coreColor))
      }
    }
    .frame(width: stageSize.width, height: stageSize.height)
  }
}

struct CalloutMarginBadge: View {
  @Environment(Session.self) private var session
  let placement: FeatureCalloutPlacement
  let isSelected: Bool
  let isHovered: Bool
  let isDimmed: Bool

  var body: some View {
    let store = session.featureMap
    let isLeft = placement.side == .left
    let isVertical = placement.side == .top || placement.side == .bottom
    let isActive = isSelected || isHovered

    HStack(spacing: 6) {
      if isLeft { Spacer(minLength: 0) }
      if !isLeft { indexPill(active: isActive) }

      VStack(alignment: isLeft ? .trailing : .leading, spacing: 1) {
        HStack(spacing: 4) {
          if isLeft && placement.childCount > 0 { childCountChip }
          Text(placement.term.term)
            .font(Typeface.name(Metrics.label, weight: isActive ? .semibold : .medium))
            .foregroundStyle(isSelected ? Palette.wisteriaInk : (isActive ? Palette.ink : Palette.ink2))
            .lineLimit(1)
          if !isLeft && placement.childCount > 0 { childCountChip }
        }
        if let label = placement.term.label, !label.isEmpty {
          Text(label)
            .font(Typeface.ui(10.5))
            .foregroundStyle(isActive ? Palette.ink3 : Palette.ink4)
            .lineLimit(1)
        }
      }

      if isLeft { indexPill(active: isActive) }
      if !isLeft && !isVertical { Spacer(minLength: 0) }
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 4)
    .background(
      isSelected ? Palette.wisteriaSoft : (isHovered ? Palette.surface : (isVertical ? Palette.paper.opacity(0.92) : Color.clear)),
      in: .rect(cornerRadius: 7)
    )
    .overlay(
      RoundedRectangle(cornerRadius: 7)
        .strokeBorder(
          isSelected ? Palette.wisteria.opacity(0.58) : (isHovered ? Palette.line : (isVertical ? Palette.lineSoft : Color.clear)),
          lineWidth: 0.75
        )
    )
    .shadow(color: isVertical ? Palette.shadow.opacity(0.05) : .clear, radius: 4, x: 0, y: 1.5)
    .opacity(isDimmed ? 0.48 : 1.0)
    .contentShape(.rect)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("featureMap.callout.\(placement.id)")
    .onTapGesture(count: 2) {
      if placement.childCount > 0 {
        store.drillInto(placement.id)
      } else {
        store.selectTerm(placement.id)
        store.referenceInConversation(placement.term)
      }
    }
    .onTapGesture { store.selectTerm(placement.id) }
    .onHover { hovering in
      store.hoveredTermId = hovering ? placement.id : (store.hoveredTermId == placement.id ? nil : store.hoveredTermId)
    }
  }

  private func indexPill(active: Bool) -> some View {
    Text(placement.indexCode)
      .font(Typeface.mono(9.5, weight: .semibold))
      .foregroundStyle(isSelected ? Palette.thumb : (active ? Palette.wisteriaInk : Palette.ink4))
      .padding(.horizontal, 4)
      .frame(height: 16)
      .background(
        isSelected ? Palette.wisteria : (active ? Palette.wisteriaSoft : Palette.surface),
        in: .rect(cornerRadius: 4)
      )
      .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(isSelected ? Color.clear : Palette.lineSoft, lineWidth: 0.5))
  }

  private var childCountChip: some View {
    HStack(spacing: 1.5) {
      WivynIcon(.layers, size: 10.5, color: Palette.wisteriaInk.opacity(0.85), background: Palette.wisteriaSoft)
      Text("\(placement.childCount)")
        .font(Typeface.mono(9, weight: .medium))
    }
    .foregroundStyle(Palette.wisteriaInk.opacity(0.85))
    .padding(.horizontal, 4)
    .padding(.vertical, 1)
    .background(Palette.wisteriaSoft.opacity(0.85), in: .rect(cornerRadius: 3.5))
  }
}

// MARK: - Top Breadcrumb, Plate Stamp & Bottom Control HUD

struct DrillBreadcrumbBar: View {
  @Environment(Session.self) private var session
  let screen: FeatureScreen

  var body: some View {
    let store = session.featureMap
    HStack(spacing: 5) {
      Button {
        _ = store.drillUp()
      } label: {
        WivynIcon(.arrowUpLeft, size: 12, color: Palette.wisteriaInk, background: Palette.wisteriaSoft)
          .frame(width: 20, height: 20)
          .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 5))
      }
      .buttonStyle(Squish(small: true))
      .help("返回上一层级（Esc）")
      .accessibilityIdentifier("featureMap.drillUp")

      Button {
        store.drillToRoot()
      } label: {
        Text(screen.name)
          .font(Typeface.ui(Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.ink3)
      }
      .buttonStyle(.plain)

      ForEach(Array(store.breadcrumbTerms.enumerated()), id: \.element.id) { idx, crumb in
        WivynIcon(.chevronRight, size: 10.5, color: Palette.ink4, background: Palette.surface)
        let isLast = idx == store.breadcrumbTerms.count - 1
        Button {
          if !isLast { store.drillInto(crumb.id) }
        } label: {
          Text(crumb.term)
            .font(Typeface.name(Metrics.meta, weight: isLast ? .semibold : .medium))
            .foregroundStyle(isLast ? Palette.ink : Palette.ink3)
        }
        .buttonStyle(.plain)
      }
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 5)
    .background(Palette.surface.opacity(0.95), in: .rect(cornerRadius: 8))
    .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.line, lineWidth: 0.5))
    .shadow(color: Palette.shadow.opacity(0.08), radius: 8, x: 0, y: 2)
  }
}

struct PlateMetadataStamp: View {
  let screen: FeatureScreen
  let visibleCount: Int
  let isDrilled: Bool

  var body: some View {
    HStack(spacing: 6) {
      if isDrilled {
        Text("子部件拆解")
          .font(Typeface.ui(10, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
      } else if let vp = screen.viewport {
        Text("\(Int(vp.width)) × \(Int(vp.height)) pt")
          .font(Typeface.mono(10))
          .foregroundStyle(Palette.ink4)
      }
      Text("·").foregroundStyle(Palette.ink4)
      Text("\(visibleCount) 标注 / 共 \(screen.terms.count) 术语")
        .font(Typeface.mono(10))
        .foregroundStyle(Palette.ink4)
    }
    .padding(.horizontal, 9)
    .padding(.vertical, 4)
    .background(Palette.surface.opacity(0.86), in: .rect(cornerRadius: 6))
    .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
  }
}

struct CanvasControlHUD: View {
  @Environment(Session.self) private var session
  let screen: FeatureScreen
  let hasDarkVariant: Bool

  var body: some View {
    @Bindable var store = session.featureMap
    HStack(spacing: 8) {
      Choice(
        options: FeatureMapStore.OverlayMode.allCases,
        selection: $store.overlayMode,
        identifier: { "featureMap.mode.\($0.rawValue)" }
      ) { mode in
        Text(mode.title)
      }

      if hasDarkVariant {
        Rectangle().fill(Palette.line).frame(width: 0.5, height: 16)
        HStack(spacing: 2) {
          appearanceButton(.light, symbol: "sun.max", help: "切换浅色画板", id: "featureMap.plate.light")
          appearanceButton(.dark, symbol: "moon", help: "切换深色画板", id: "featureMap.plate.dark")
        }
      }

      Rectangle().fill(Palette.line).frame(width: 0.5, height: 16)

      HStack(spacing: 2) {
        Button {
          withAnimation(Motion.spring(0.22) ?? Motion.leave) { store.adjustZoom(by: -0.25) }
        } label: {
          WivynIcon(.minus, size: 12, color: store.zoom > 0.65 ? Palette.ink2 : Palette.ink4, background: Palette.surface)
            .frame(width: 22, height: 22)
        }
        .buttonStyle(.plain)
        .foregroundStyle(store.zoom > 0.65 ? Palette.ink2 : Palette.ink4)
        .disabled(store.zoom <= 0.65)
        .accessibilityIdentifier("featureMap.zoomOut")
        .help("缩小（⌘-）")

        Button {
          withAnimation(Motion.spring(0.24) ?? Motion.leave) { store.resetViewport() }
        } label: {
          Text("\(Int((store.zoom * 100).rounded()))%")
            .font(Typeface.mono(Metrics.meta))
            .foregroundStyle(Palette.ink2)
            .contentTransition(.numericText(value: Double(store.zoom)))
            .frame(minWidth: 38, minHeight: 22)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("featureMap.zoomReset")
        .help("重置缩放与居中（⌘0）")

        Button {
          withAnimation(Motion.spring(0.22) ?? Motion.leave) { store.adjustZoom(by: 0.25) }
        } label: {
          WivynIcon(.plus, size: 12, color: store.zoom < 2.95 ? Palette.ink2 : Palette.ink4, background: Palette.surface)
            .frame(width: 22, height: 22)
        }
        .buttonStyle(.plain)
        .foregroundStyle(store.zoom < 2.95 ? Palette.ink2 : Palette.ink4)
        .disabled(store.zoom >= 2.95)
        .accessibilityIdentifier("featureMap.zoomIn")
        .help("放大（⌘+）")
      }
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 5)
    .background(Palette.surface.opacity(0.95), in: .rect(cornerRadius: 11))
    .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Palette.line, lineWidth: 0.5))
    .shadow(color: Palette.shadow.opacity(0.10), radius: 12, x: 0, y: 4)
  }

  private func appearanceButton(_ mode: FeatureMapStore.PlateAppearance, symbol: String, help: String, id: String) -> some View {
    let store = session.featureMap
    let active = store.plateAppearance == mode
    return Button {
      store.plateAppearance = active ? .auto : mode
    } label: {
      WivynIcon(
        WivynIconMapper.lineName(for: symbol),
        size: 13,
        color: active ? Palette.wisteriaInk : Palette.ink3,
        emphasized: active,
        background: active ? Palette.wisteriaSoft : Palette.surface,
        trigger: active
      )
      .frame(width: 22, height: 22)
      .background(active ? Palette.wisteriaSoft : Color.clear, in: .rect(cornerRadius: 5))
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier(id)
    .help(help)
  }
}
