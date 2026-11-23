import AppKit
import SwiftUI
import WivynKit

// MARK: - Interactive Anatomy Canvas

struct FeatureMapCanvas: View {
  @Environment(Session.self) private var session
  let screen: FeatureScreen

  var body: some View {
    let store = session.featureMap
    let image = store.activeScreenshot

    ZStack(alignment: .bottom) {
      Palette.well
        .overlay {
          if let image {
            ScreenshotAnatomyStage(screen: screen, image: image)
          } else {
            WireframeAnatomyStage(screen: screen)
          }
        }

      CanvasControlPill(hasScreenshot: image != nil)
        .padding(.bottom, 16)
    }
    .clipped()
  }
}

private struct ScreenshotAnatomyStage: View {
  @Environment(Session.self) private var session
  let screen: FeatureScreen
  let image: NSImage

  var body: some View {
    let store = session.featureMap
    let imageAspect = image.size.height > 0 ? image.size.width / image.size.height : (screen.aspectRatio ?? 1.6)

    GeometryReader { geo in
      let pad: CGFloat = 28
      let availW = max(120, geo.size.width - pad * 2)
      let availH = max(120, geo.size.height - pad * 2 - 44)
      let baseSize = fittedSize(aspect: imageAspect, in: CGSize(width: availW, height: availH))
      let displaySize = CGSize(width: baseSize.width * store.zoom, height: baseSize.height * store.zoom)

      ScrollView([.horizontal, .vertical]) {
        ZStack {
          Image(nsImage: image)
            .resizable()
            .interpolation(.high)
            .frame(width: displaySize.width, height: displaySize.height)
            .clipShape(.rect(cornerRadius: Metrics.smallRadius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(Palette.line2, lineWidth: 0.5))
            .shadow(color: Palette.shadow.opacity(0.10), radius: 18, x: 0, y: 8)
            .overlay {
              RegionHotspotLayer(screen: screen, canvasSize: displaySize, wireframe: false)
                .clipShape(.rect(cornerRadius: Metrics.smallRadius))
            }
        }
        .frame(
          minWidth: geo.size.width,
          minHeight: geo.size.height - 32
        )
        .padding(.bottom, 32)
      }
      .scrollIndicators(.automatic)
    }
  }
}

private struct WireframeAnatomyStage: View {
  @Environment(Session.self) private var session
  let screen: FeatureScreen

  var body: some View {
    let aspect = screen.aspectRatio ?? 1.55
    let boundedTerms = screen.terms.filter { $0.bounds != nil }

    GeometryReader { geo in
      let pad: CGFloat = 32
      let availW = max(200, geo.size.width - pad * 2)
      let availH = max(160, geo.size.height - pad * 2 - 48)
      let frameSize = fittedSize(aspect: aspect, in: CGSize(width: availW, height: availH))

      VStack(spacing: 0) {
        Spacer(minLength: 0)
        if boundedTerms.isEmpty {
          WireframeGridFallback(screen: screen)
            .frame(maxWidth: min(availW, 680))
        } else {
          VStack(spacing: 0) {
            // Minimal schematic window chrome
            HStack(spacing: 6) {
              ForEach(0..<3, id: \.self) { _ in
                Circle().fill(Palette.line2).frame(width: 6, height: 6)
              }
              Spacer()
              Text(screen.name)
                .font(Typeface.ui(Metrics.meta, weight: .medium))
                .foregroundStyle(Palette.ink3)
              Spacer()
              Text("结构视图")
                .font(Typeface.ui(Metrics.meta))
                .foregroundStyle(Palette.ink4)
            }
            .padding(.horizontal, 12)
            .frame(height: 26)
            .background(Palette.canvas)

            Rectangle().fill(Palette.line).frame(height: 0.5)

            ZStack {
              Palette.paper
              RegionHotspotLayer(
                screen: screen,
                canvasSize: CGSize(width: frameSize.width, height: max(120, frameSize.height - 26.5)),
                wireframe: true
              )
            }
            .frame(width: frameSize.width, height: max(120, frameSize.height - 26.5))
          }
          .frame(width: frameSize.width, height: frameSize.height)
          .background(Palette.paper)
          .clipShape(.rect(cornerRadius: Metrics.radius))
          .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line2, lineWidth: 0.75))
          .shadow(color: Palette.shadow.opacity(0.08), radius: 16, x: 0, y: 6)
        }
        Spacer(minLength: 44)
      }
      .frame(width: geo.size.width, height: geo.size.height)
    }
  }
}

/// Clean architectural card index when a screen has neither a screenshot nor region bounds yet.
private struct WireframeGridFallback: View {
  @Environment(Session.self) private var session
  let screen: FeatureScreen

  var body: some View {
    let store = session.featureMap
    let terms = store.filteredTerms
    ScrollView {
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 180, maximum: 260), spacing: 10)], spacing: 10) {
        ForEach(Array(terms.enumerated()), id: \.element.id) { index, term in
          let isSelected = store.selectedTerm?.id == term.id
          let isHovered = store.hoveredTermId == term.id
          Button {
            store.selectTerm(term.id)
          } label: {
            VStack(alignment: .leading, spacing: 6) {
              HStack(spacing: 6) {
                Text("\(index + 1)")
                  .font(Typeface.mono(Metrics.meta, weight: .semibold))
                  .foregroundStyle(isSelected ? Palette.thumb : Palette.wisteriaInk)
                  .frame(width: 18, height: 18)
                  .background(isSelected ? Palette.wisteria : Palette.wisteriaSoft, in: .rect(cornerRadius: 4))
                Text(term.term)
                  .font(Typeface.name(Metrics.ui, weight: .semibold))
                  .foregroundStyle(Palette.ink)
                  .lineLimit(1)
              }
              if let label = term.label {
                Text(label)
                  .font(Typeface.ui(Metrics.label))
                  .foregroundStyle(Palette.ink3)
                  .lineLimit(1)
              }
              Text(term.summary)
                .font(Typeface.ui(Metrics.meta))
                .foregroundStyle(Palette.ink2)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(isSelected ? Palette.wisteriaSoft : (isHovered ? Palette.hover : Palette.surface), in: .rect(cornerRadius: Metrics.smallRadius))
            .overlay(
              RoundedRectangle(cornerRadius: Metrics.smallRadius)
                .strokeBorder(isSelected ? Palette.wisteria : Palette.line, lineWidth: isSelected ? 1.25 : 0.5)
            )
          }
          .buttonStyle(.plain)
          .onHover { hovering in
            store.hoveredTermId = hovering ? term.id : (store.hoveredTermId == term.id ? nil : store.hoveredTermId)
          }
        }
      }
      .padding(20)
    }
    .scrollIndicators(.never)
  }
}

private struct RegionHotspotLayer: View {
  @Environment(Session.self) private var session
  let screen: FeatureScreen
  let canvasSize: CGSize
  let wireframe: Bool

  var body: some View {
    let store = session.featureMap
    let mode = store.overlayMode
    // Render larger regions underneath smaller nested regions so inner controls stay clickable.
    let indexedTerms = Array(screen.terms.enumerated()).compactMap { idx, term -> (Int, FeatureTerm, FeatureRegionBounds)? in
      guard let bounds = term.bounds else { return nil }
      return (idx + 1, term, bounds)
    }.sorted { lhs, rhs in
      let areaL = lhs.2.width * lhs.2.height
      let areaR = rhs.2.width * rhs.2.height
      return areaL > areaR
    }

    ZStack(alignment: .topLeading) {
      ForEach(indexedTerms, id: \.1.id) { number, term, bounds in
        let isSelected = store.selectedTerm?.id == term.id
        let isHovered = store.hoveredTermId == term.id
        let matchesFilter = store.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          || store.filteredTerms.contains(where: { $0.id == term.id })
        let rect = CGRect(
          x: bounds.x * canvasSize.width,
          y: bounds.y * canvasSize.height,
          width: max(14, bounds.width * canvasSize.width),
          height: max(14, bounds.height * canvasSize.height)
        )

        let visible: Bool = switch mode {
        case .hidden: wireframe || isHovered
        case .focused: wireframe || isSelected || isHovered
        case .all: matchesFilter || isSelected || isHovered
        }

        if visible {
          RegionHotspotBox(
            number: number,
            term: term,
            rect: rect,
            isSelected: isSelected,
            isHovered: isHovered,
            dimmed: !wireframe && mode == .all && store.selectedTerm != nil && !isSelected && !isHovered,
            wireframe: wireframe
          )
          .onTapGesture(count: 2) {
            store.selectTerm(term.id)
            store.referenceInConversation(term)
          }
          .onTapGesture {
            store.selectTerm(term.id)
          }
          .onHover { hovering in
            store.hoveredTermId = hovering ? term.id : (store.hoveredTermId == term.id ? nil : store.hoveredTermId)
          }
          .zIndex(isSelected ? 30 : (isHovered ? 20 : 1))
        }
      }
    }
    .frame(width: canvasSize.width, height: canvasSize.height, alignment: .topLeading)
    .animation(Motion.spring(0.24) ?? Motion.leave, value: store.selectedTermId)
    .animation(Motion.leave, value: store.hoveredTermId)
    .animation(Motion.leave, value: store.overlayMode)
  }
}

private struct RegionHotspotBox: View {
  let number: Int
  let term: FeatureTerm
  let rect: CGRect
  let isSelected: Bool
  let isHovered: Bool
  let dimmed: Bool
  let wireframe: Bool

  private var cornerRadius: CGFloat { min(6, min(rect.width, rect.height) * 0.2) }

  var body: some View {
    let strokeColor: Color = if isSelected {
      Palette.wisteria
    } else if isHovered {
      Palette.wisteriaHover
    } else if wireframe {
      Palette.line2
    } else {
      Palette.wisteria.opacity(0.62)
    }

    let fillColor: Color = if isSelected {
      Palette.wisteria.opacity(wireframe ? 0.14 : 0.13)
    } else if isHovered {
      Palette.wisteria.opacity(wireframe ? 0.08 : 0.09)
    } else if wireframe {
      Palette.surface.opacity(0.92)
    } else {
      Palette.wisteria.opacity(0.03)
    }

    ZStack(alignment: .topLeading) {
      RoundedRectangle(cornerRadius: cornerRadius)
        .fill(fillColor)
        .overlay(
          RoundedRectangle(cornerRadius: cornerRadius)
            .strokeBorder(strokeColor, lineWidth: isSelected ? 2 : (isHovered ? 1.5 : (wireframe ? 0.75 : 1)))
        )

      if wireframe {
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 5) {
            badge
            Text(term.term)
              .font(Typeface.name(Metrics.meta, weight: isSelected ? .semibold : .medium))
              .foregroundStyle(isSelected ? Palette.wisteriaInk : Palette.ink)
              .lineLimit(1)
          }
          if rect.height > 44, let label = term.label {
            Text(label)
              .font(Typeface.ui(Metrics.meta))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
          }
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 5)
      } else {
        badge
          .padding(4)
      }

      if !wireframe && (isSelected || isHovered) {
        Text(term.label.map { "\(term.term) · \($0)" } ?? term.term)
          .font(Typeface.name(Metrics.meta, weight: .semibold))
          .foregroundStyle(Palette.thumb)
          .lineLimit(1)
          .padding(.horizontal, 7)
          .padding(.vertical, 3)
          .background(Palette.wisteria, in: .rect(cornerRadius: 5))
          .shadow(color: Palette.shadow.opacity(0.18), radius: 6, x: 0, y: 2)
          .fixedSize()
          .offset(x: 4, y: rect.minY > 28 ? -24 : rect.height + 4)
          .allowsHitTesting(false)
      }
    }
    .frame(width: rect.width, height: rect.height)
    .opacity(dimmed ? 0.36 : 1)
    .offset(x: rect.minX, y: rect.minY)
    .contentShape(.rect)
  }

  private var badge: some View {
    Text("\(number)")
      .font(Typeface.mono(10, weight: .semibold))
      .foregroundStyle(isSelected || isHovered ? Palette.thumb : Palette.wisteriaInk)
      .frame(minWidth: 16, minHeight: 16)
      .padding(.horizontal, 3)
      .background(
        isSelected || isHovered ? Palette.wisteria : Palette.surface.opacity(0.92),
        in: .rect(cornerRadius: 4)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 4)
          .strokeBorder(isSelected || isHovered ? Color.clear : Palette.line2, lineWidth: 0.5)
      )
  }
}

private struct CanvasControlPill: View {
  @Environment(Session.self) private var session
  let hasScreenshot: Bool

  var body: some View {
    @Bindable var store = session.featureMap
    HStack(spacing: 8) {
      HStack(spacing: 2) {
        ForEach(FeatureMapStore.OverlayMode.allCases) { mode in
          let active = store.overlayMode == mode
          Button(mode.title) {
            store.overlayMode = mode
          }
          .buttonStyle(.plain)
          .font(Typeface.name(Metrics.meta, weight: active ? .semibold : .regular))
          .foregroundStyle(active ? Palette.wisteriaInk : Palette.ink3)
          .padding(.horizontal, 8)
          .frame(height: 22)
          .background(active ? Palette.wisteriaSoft : Color.clear, in: .rect(cornerRadius: 5))
        }
      }

      if hasScreenshot {
        Rectangle().fill(Palette.line).frame(width: 0.5, height: 14)

        HStack(spacing: 4) {
          Button {
            store.zoom = max(0.75, store.zoom - 0.25)
          } label: {
            Image(systemName: "minus").font(Typeface.icon(Metrics.meta, weight: .medium))
              .frame(width: 20, height: 20)
          }
          .buttonStyle(.plain)
          .foregroundStyle(Palette.ink2)
          .disabled(store.zoom <= 0.75)

          Button {
            store.zoom = 1.0
          } label: {
            Text("\(Int(store.zoom * 100))%")
              .font(Typeface.mono(Metrics.meta))
              .foregroundStyle(Palette.ink2)
              .frame(minWidth: 36)
          }
          .buttonStyle(.plain)
          .help("重置缩放")

          Button {
            store.zoom = min(2.5, store.zoom + 0.25)
          } label: {
            Image(systemName: "plus").font(Typeface.icon(Metrics.meta, weight: .medium))
              .frame(width: 20, height: 20)
          }
          .buttonStyle(.plain)
          .foregroundStyle(Palette.ink2)
          .disabled(store.zoom >= 2.5)
        }
      }
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 5)
    .background(Palette.surface, in: .rect(cornerRadius: Metrics.smallRadius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(Palette.line, lineWidth: 0.5))
    .shadow(color: Palette.shadow.opacity(0.09), radius: 12, x: 0, y: 4)
  }
}

// MARK: - Helpers

private func fittedSize(aspect: CGFloat, in container: CGSize) -> CGSize {
  guard aspect > 0, container.width > 0, container.height > 0 else { return .zero }
  let containerAspect = container.width / container.height
  if aspect > containerAspect {
    let w = container.width
    return CGSize(width: w, height: w / aspect)
  } else {
    let h = container.height
    return CGSize(width: h * aspect, height: h)
  }
}
