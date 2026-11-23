import AppKit
import SwiftUI
import WivynKit

// MARK: - Interactive Apple Hardware-Anatomy Specimen Canvas

struct FeatureMapCanvas: View {
  @Environment(Session.self) private var session
  @Environment(\.colorScheme) private var colorScheme
  let screen: FeatureScreen

  @State private var dragStartOffset: CGSize?
  @State private var pinchStartZoom: CGFloat?

  var body: some View {
    let store = session.featureMap
    let baseImage = store.activeScreenshot(for: screen, systemColorScheme: colorScheme)
    let subPlate = resolveSubAssemblyPlate(store: store, baseImage: baseImage)
    let activeImage = subPlate?.image ?? baseImage
    let rawTerms = store.visibleCanvasTerms
    let terms = subPlate.map { plate in rawTerms.map { FeatureCalloutLayout.remapTerm($0, into: plate.cropBounds) } } ?? rawTerms
    let childCounts = store.childCounts(in: screen)
    let plateAspect = resolvedAspect(image: activeImage, subBounds: subPlate?.cropBounds)

    ZStack {
      DraftingMatBackdrop()

      GeometryReader { geo in
        let stageSize = geo.size
        let showCallouts = store.overlayMode != .clean && store.zoom <= 1.04 && stageSize.width >= 420 && !terms.isEmpty
        let axis = FeatureCalloutLayout.preferredAxis(stageSize: stageSize, plateAspect: plateAspect)
        let marginWidth: CGFloat = (showCallouts && axis == .horizontal) ? min(182, max(124, stageSize.width * 0.21)) : 0
        let horizontalInset: CGFloat = (showCallouts && axis == .horizontal) ? marginWidth + 32 : 28
        let topInset: CGFloat = if showCallouts && axis == .vertical {
          store.drilledParentTerm != nil ? 112 : 102
        } else {
          store.drilledParentTerm != nil ? 58 : 44
        }
        let bottomInset: CGFloat = (showCallouts && axis == .vertical) ? 132 : 76
        let availSize = CGSize(
          width: max(180, stageSize.width - horizontalInset * 2),
          height: max(140, stageSize.height - topInset - bottomInset)
        )
        let basePlateSize = FeatureCalloutLayout.fittedSize(aspect: plateAspect, in: availSize)
        let plateSize = CGSize(width: basePlateSize.width * store.zoom, height: basePlateSize.height * store.zoom)
        let centerX = stageSize.width * 0.5 + store.panOffset.width
        let centerY = topInset + availSize.height * 0.5 + store.panOffset.height
        let plateRect = CGRect(
          x: centerX - plateSize.width * 0.5,
          y: centerY - plateSize.height * 0.5,
          width: plateSize.width,
          height: plateSize.height
        )
        let placements = showCallouts
          ? FeatureCalloutLayout.solve(
              terms: terms,
              childCounts: childCounts,
              plateRect: plateRect,
              stageSize: stageSize,
              axis: axis,
              marginWidth: marginWidth
            )
          : []
        let activeId = store.hoveredTermId ?? store.selectedTerm?.id
        let activeTerm = terms.first(where: { $0.id == activeId })

        ZStack(alignment: .topLeading) {
          SpecimenPlateSurface(
            screen: screen,
            image: activeImage,
            terms: terms,
            plateRect: plateRect,
            activeTerm: activeTerm,
            overlayMode: store.overlayMode,
            cropBounds: subPlate?.cropBounds
          )

          if store.overlayMode != .clean {
            PlateHitTargetLayer(
              terms: terms,
              childCounts: childCounts,
              plateRect: plateRect
            )
          }

          if showCallouts {
            AnatomyLeaderLineLayer(
              placements: placements,
              selectedId: store.selectedTerm?.id,
              hoveredId: store.hoveredTermId,
              overlayMode: store.overlayMode,
              stageSize: stageSize
            )
            .allowsHitTesting(false)

            ForEach(placements) { placement in
              let isSelected = store.selectedTerm?.id == placement.id
              let isHovered = store.hoveredTermId == placement.id
              let showLabel = store.overlayMode == .anatomy || isSelected || isHovered
              if showLabel {
                CalloutMarginBadge(
                  placement: placement,
                  isSelected: isSelected,
                  isHovered: isHovered,
                  isDimmed: activeId != nil && !isSelected && !isHovered
                )
                .frame(width: placement.labelRect.width, height: placement.labelRect.height)
                .position(x: placement.labelRect.midX, y: placement.labelRect.midY)
                .zIndex(isSelected ? 30 : (isHovered ? 25 : 10))
              }
            }
          }
        }
        .frame(width: stageSize.width, height: stageSize.height)
        .contentShape(.rect)
        .gesture(panGesture)
        .gesture(pinchGesture)
        .animation(Motion.spring(0.28) ?? Motion.leave, value: store.drilledParentId)
        .animation(Motion.spring(0.22) ?? Motion.leave, value: store.selectedTermId)
        .animation(Motion.hoverOut, value: store.hoveredTermId)
        .animation(Motion.leave, value: store.overlayMode)
      }

      VStack(spacing: 0) {
        HStack(alignment: .center, spacing: 10) {
          if !store.breadcrumbTerms.isEmpty {
            DrillBreadcrumbBar(screen: screen)
              .transition(.mist(blur: 4, scale: 0.96))
          }
          Spacer(minLength: 8)
          PlateMetadataStamp(screen: screen, visibleCount: terms.count, isDrilled: store.drilledParentTerm != nil)
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        Spacer(minLength: 0)
        CanvasControlHUD(screen: screen, hasDarkVariant: store.hasDarkVariant(for: screen))
          .padding(.bottom, 14)
      }
    }
    .clipped()
  }

  private func resolveSubAssemblyPlate(
    store: FeatureMapStore,
    baseImage: NSImage?
  ) -> (image: NSImage, cropBounds: FeatureRegionBounds)? {
    guard let parent = store.drilledParentTerm,
      let parentBounds = parent.bounds,
      let baseImage
    else { return nil }
    return FeatureCalloutLayout.cropSubAssemblyPlate(from: baseImage, bounds: parentBounds)
  }

  private func resolvedAspect(image: NSImage?, subBounds: FeatureRegionBounds?) -> CGFloat {
    if let image, image.size.height > 0 {
      return image.size.width / image.size.height
    }
    if let vp = screen.viewport, vp.height > 0 {
      let base = CGFloat(vp.width / vp.height)
      if let subBounds, subBounds.height > 0 {
        return base * CGFloat(subBounds.width / subBounds.height)
      }
      return base
    }
    return CGFloat(screen.aspectRatio ?? 1.56)
  }

  private var panGesture: some Gesture {
    DragGesture(minimumDistance: 4)
      .onChanged { value in
        let store = session.featureMap
        guard store.zoom > 1.02 else { return }
        if dragStartOffset == nil { dragStartOffset = store.panOffset }
        let origin = dragStartOffset ?? .zero
        store.panOffset = CGSize(width: origin.width + value.translation.width, height: origin.height + value.translation.height)
      }
      .onEnded { _ in dragStartOffset = nil }
  }

  private var pinchGesture: some Gesture {
    MagnifyGesture()
      .onChanged { value in
        let store = session.featureMap
        if pinchStartZoom == nil { pinchStartZoom = store.zoom }
        let base = pinchStartZoom ?? 1.0
        let next = min(3.0, max(0.6, base * value.magnification))
        store.zoom = next
        if next <= 1.01 { store.panOffset = .zero }
      }
      .onEnded { _ in pinchStartZoom = nil }
  }
}

// MARK: - Architectural Drafting Mat

private struct DraftingMatBackdrop: View {
  var body: some View {
    Palette.well
      .overlay {
        Canvas { ctx, size in
          let spacing: CGFloat = 22
          let radius: CGFloat = 0.85
          var path = Path()
          var y: CGFloat = spacing * 0.5
          while y < size.height {
            var x: CGFloat = spacing * 0.5
            while x < size.width {
              path.addEllipse(in: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2))
              x += spacing
            }
            y += spacing
          }
          ctx.fill(path, with: .color(Palette.line2.opacity(0.38)))
        }
        .allowsHitTesting(false)
      }
  }
}

// MARK: - Specimen Plate Surface & Optical Spotlight

private struct SpecimenPlateSurface: View {
  @Environment(\.colorScheme) private var colorScheme
  let screen: FeatureScreen
  let image: NSImage?
  let terms: [FeatureTerm]
  let plateRect: CGRect
  let activeTerm: FeatureTerm?
  let overlayMode: FeatureMapStore.OverlayMode
  let cropBounds: FeatureRegionBounds?

  var body: some View {
    let radius: CGFloat = 10
    let activeLocalRect: CGRect? = activeTerm?.bounds.map { b in
      CGRect(
        x: CGFloat(b.x) * plateRect.width,
        y: CGFloat(b.y) * plateRect.height,
        width: max(8, CGFloat(b.width) * plateRect.width),
        height: max(8, CGFloat(b.height) * plateRect.height)
      )
    }

    ZStack(alignment: .topLeading) {
      if let image {
        Image(nsImage: image)
          .resizable()
          .interpolation(.high)
          .frame(width: plateRect.width, height: plateRect.height)
      } else {
        SchematicWireframeSurface(screen: screen, terms: terms, size: plateRect.size)
      }

      if overlayMode != .clean, let focus = activeLocalRect {
        // Keep the Retina specimen plate 100% vivid in `.anatomy` mode; engage cinema vignette in `.spotlight` mode.
        if overlayMode == .spotlight {
          let scrimOpacity: Double = colorScheme == .dark ? 0.50 : 0.25
          Path { path in
            path.addRect(CGRect(origin: .zero, size: plateRect.size))
            path.addRoundedRect(in: focus.insetBy(dx: -2, dy: -2), cornerSize: CGSize(width: 6, height: 6))
          }
          .fill(Palette.scrim.opacity(scrimOpacity), style: FillStyle(eoFill: true))
          .allowsHitTesting(false)
        }

        PrecisionRegionFrame(rect: focus, dimensionLabel: dimensionText(for: activeTerm))
          .allowsHitTesting(false)
      }
    }
    .frame(width: plateRect.width, height: plateRect.height)
    .clipShape(.rect(cornerRadius: radius))
    .overlay(RoundedRectangle(cornerRadius: radius).strokeBorder(Palette.line2, lineWidth: 0.75))
    .shadow(color: Palette.shadow.opacity(colorScheme == .dark ? 0.38 : 0.12), radius: 22, x: 0, y: 10)
    .shadow(color: Palette.shadow.opacity(colorScheme == .dark ? 0.22 : 0.06), radius: 4, x: 0, y: 1)
    .position(x: plateRect.midX, y: plateRect.midY)
  }

  private func dimensionText(for term: FeatureTerm?) -> String? {
    guard let term, let bounds = term.bounds else { return nil }
    let fullBounds: FeatureRegionBounds
    if let cropBounds {
      fullBounds = FeatureRegionBounds(
        x: cropBounds.x + bounds.x * cropBounds.width,
        y: cropBounds.y + bounds.y * cropBounds.height,
        width: bounds.width * cropBounds.width,
        height: bounds.height * cropBounds.height
      )
    } else {
      fullBounds = bounds
    }
    return FeatureCalloutLayout.dimensionBadge(bounds: fullBounds, viewport: screen.viewport)
  }
}

private struct PrecisionRegionFrame: View {
  let rect: CGRect
  let dimensionLabel: String?

  var body: some View {
    let cornerLen = min(10, min(rect.width, rect.height) * 0.28)
    ZStack(alignment: .topLeading) {
      RoundedRectangle(cornerRadius: 4)
        .strokeBorder(Palette.wisteria.opacity(0.65), lineWidth: 1)
        .frame(width: rect.width, height: rect.height)
        .offset(x: rect.minX, y: rect.minY)

      Canvas { ctx, _ in
        var path = Path()
        let x0 = rect.minX
        let y0 = rect.minY
        let x1 = rect.maxX
        let y1 = rect.maxY
        path.move(to: CGPoint(x: x0, y: y0 + cornerLen)); path.addLine(to: CGPoint(x: x0, y: y0)); path.addLine(to: CGPoint(x: x0 + cornerLen, y: y0))
        path.move(to: CGPoint(x: x1 - cornerLen, y: y0)); path.addLine(to: CGPoint(x: x1, y: y0)); path.addLine(to: CGPoint(x: x1, y: y0 + cornerLen))
        path.move(to: CGPoint(x: x0, y: y1 - cornerLen)); path.addLine(to: CGPoint(x: x0, y: y1)); path.addLine(to: CGPoint(x: x0 + cornerLen, y: y1))
        path.move(to: CGPoint(x: x1 - cornerLen, y: y1)); path.addLine(to: CGPoint(x: x1, y: y1)); path.addLine(to: CGPoint(x: x1, y: y1 - cornerLen))
        ctx.stroke(path, with: .color(Palette.wisteria), style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
      }

      if let dimensionLabel {
        let placeAbove = rect.minY > 24
        Text(dimensionLabel)
          .font(Typeface.mono(9.5, weight: .medium))
          .foregroundStyle(Palette.thumb)
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .background(Palette.wisteria, in: .rect(cornerRadius: 4))
          .offset(x: max(4, rect.minX), y: placeAbove ? rect.minY - 20 : rect.maxY + 4)
      }
    }
  }
}

private struct SchematicWireframeSurface: View {
  let screen: FeatureScreen
  let terms: [FeatureTerm]
  let size: CGSize

  var body: some View {
    ZStack(alignment: .topLeading) {
      Palette.paper
      ForEach(terms, id: \.id) { term in
        if let b = term.bounds {
          let r = CGRect(
            x: CGFloat(b.x) * size.width,
            y: CGFloat(b.y) * size.height,
            width: max(12, CGFloat(b.width) * size.width),
            height: max(12, CGFloat(b.height) * size.height)
          )
          RoundedRectangle(cornerRadius: 4)
            .fill(Palette.surface.opacity(0.9))
            .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Palette.line, lineWidth: 0.75))
            .frame(width: r.width, height: r.height)
            .offset(x: r.minX, y: r.minY)
        }
      }
    }
    .frame(width: size.width, height: size.height)
  }
}

// MARK: - Plate Direct Hit Targets

private struct PlateHitTargetLayer: View {
  @Environment(Session.self) private var session
  let terms: [FeatureTerm]
  let childCounts: [String: Int]
  let plateRect: CGRect

  var body: some View {
    let store = session.featureMap
    let sorted = terms.compactMap { term -> (FeatureTerm, CGRect, Double)? in
      guard let b = term.bounds else { return nil }
      return (term, FeatureCalloutLayout.rectInStage(bounds: b, plateRect: plateRect), b.width * b.height)
    }.sorted { $0.2 > $1.2 }

    ZStack(alignment: .topLeading) {
      ForEach(sorted, id: \.0.id) { term, rect, _ in
        let hasKids = (childCounts[term.id] ?? 0) > 0
        Color.clear
          .frame(width: rect.width, height: rect.height)
          .contentShape(.rect)
          .onTapGesture(count: 2) {
            if hasKids {
              store.drillInto(term.id)
            } else {
              store.selectTerm(term.id)
              store.referenceInConversation(term)
            }
          }
          .onTapGesture {
            store.selectTerm(term.id)
          }
          .onHover { hovering in
            store.hoveredTermId = hovering ? term.id : (store.hoveredTermId == term.id ? nil : store.hoveredTermId)
          }
          .position(x: rect.midX, y: rect.midY)
      }
    }
  }
}
