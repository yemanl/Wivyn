import AppKit
import SwiftUI
import WivynKit

// MARK: - Precision Tech-Specs Specimen Dossier

struct TermSpecimenDossier: View {
  @Environment(Session.self) private var session
  @Environment(\.colorScheme) private var colorScheme
  let screen: FeatureScreen
  let term: FeatureTerm

  @State private var copiedTerm = false
  @State private var copiedChip: String?
  @State private var selectedStateIndex = 0

  var body: some View {
    let store = session.featureMap
    let ancestors = store.ancestors(of: term, in: screen)
    let childCount = store.childCounts(in: screen)[term.id] ?? 0
    let loupeImage = store.closeupImage(for: term, in: screen, systemColorScheme: colorScheme)

    VStack(spacing: 0) {
      NativeScrollView(showsIndicators: false, tag: "feature-map-dossier") {
        VStack(alignment: .leading, spacing: 14) {
          headerBlock(ancestors: ancestors, store: store)

          if childCount > 0 {
            Button {
              store.drillInto(term.id)
            } label: {
              HStack(spacing: 6) {
                WivynIcon(.layers, size: 13, color: Palette.wisteriaInk, emphasized: true, background: Palette.wisteriaSoft)
                Text("拆解 \(childCount) 个子部件").font(Typeface.name(Metrics.label, weight: .medium))
                Spacer()
                WivynIcon(.arrowRight, size: 12, color: Palette.wisteriaInk, background: Palette.wisteriaSoft)
              }
              .foregroundStyle(Palette.wisteriaInk)
              .padding(.horizontal, 10)
              .padding(.vertical, 7)
              .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 7))
              .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.wisteria.opacity(0.28), lineWidth: 0.5))
            }
            .buttonStyle(Squish())
            .accessibilityIdentifier("featureMap.dossier.drill")
          }

          if let loupeImage {
            opticalLoupeCard(image: loupeImage)
          } else if let bounds = term.bounds {
            vectorLoupeCard(bounds: bounds, plateScheme: store.resolvedPlateColorScheme(system: colorScheme))
          }

          VStack(alignment: .leading, spacing: 6) {
            Text(term.summary)
              .font(Typeface.ui(Metrics.ui))
              .foregroundStyle(Palette.ink2)
              .lineSpacing(3.5)
              .fixedSize(horizontal: false, vertical: true)

            if let notes = term.notes, !notes.isEmpty {
              Text(notes)
                .font(Typeface.ui(Metrics.meta))
                .foregroundStyle(Palette.ink3)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
            }
          }

          if let states = term.states, !states.isEmpty {
            VisualStatesCard(states: states, selectedIndex: $selectedStateIndex, store: store)
          }

          if let specs = term.specs, !specs.isEmpty {
            techSpecsTable(specs: specs)
          }

          if let files = term.files, !files.isEmpty {
            sourceFilesSection(files: files, store: store)
          }

          if (term.symbols?.isEmpty == false) || (term.accessibilityIds?.isEmpty == false) {
            VStack(alignment: .leading, spacing: 6) {
              SectionCaption("符号与标识")
              if let symbols = term.symbols, !symbols.isEmpty {
                CopyableChipStrip(items: symbols, icon: "chevron.left.forwardslash.chevron.right", copiedChip: $copiedChip) {
                  store.copyText($0)
                }
              }
              if let a11y = term.accessibilityIds, !a11y.isEmpty {
                CopyableChipStrip(items: a11y, icon: "viewfinder", copiedChip: $copiedChip) {
                  store.copyText($0)
                }
              }
            }
          }

          if let aliases = term.aliases, !aliases.isEmpty {
            VStack(alignment: .leading, spacing: 5) {
              SectionCaption("常用别名")
              NativeScrollView(.horizontal, showsIndicators: false, tag: "feature-map-aliases") {
                HStack(spacing: 4) {
                  ForEach(aliases, id: \.self) { alias in
                    Text(alias)
                      .font(Typeface.ui(10.5))
                      .foregroundStyle(Palette.ink2)
                      .padding(.horizontal, 6)
                      .padding(.vertical, 2.5)
                      .background(Palette.well, in: .rect(cornerRadius: 4.5))
                  }
                }
              }
            }
          }
        }
        .padding(14)
      }
      .onChange(of: term.id) { _, _ in
        selectedStateIndex = 0
        copiedTerm = false
      }

      Rectangle().fill(Palette.lineSoft).frame(height: 0.5)

      Button {
        store.referenceInConversation(term)
      } label: {
        HStack(spacing: 6) {
          WivynIcon(.cornerDownRight, size: 13, color: Palette.thumb, background: Palette.wisteria)
          Text("引用到对话").font(Typeface.name(Metrics.ui, weight: .semibold))
        }
        .foregroundStyle(Palette.thumb)
        .frame(maxWidth: .infinity)
        .frame(height: 30)
        .background(Palette.wisteria, in: .rect(cornerRadius: 7))
        .contentShape(.rect)
      }
      .buttonStyle(Squish())
      .padding(12)
      .accessibilityIdentifier("featureMap.referenceTerm")
      .help("将术语插入当前对话输入框并切回对话")
    }
    .background(Palette.surface)
  }

  private func headerBlock(ancestors: [FeatureTerm], store: FeatureMapStore) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      if !ancestors.isEmpty {
        HStack(spacing: 4) {
          ForEach(ancestors, id: \.id) { anc in
            Button { store.selectTerm(anc.id, syncDrillLevel: true) } label: {
              Text(anc.term).font(Typeface.ui(10.5, weight: .medium)).foregroundStyle(Palette.ink4)
            }
            .buttonStyle(.plain)
            WivynIcon(.chevronRight, size: 10, color: Palette.ink4, background: Palette.surface)
          }
        }
      }

      HStack(alignment: .top, spacing: 8) {
        VStack(alignment: .leading, spacing: 2) {
          Text(term.term)
            .font(Typeface.display(15))
            .foregroundStyle(Palette.ink)
            .textSelection(.enabled)
          HStack(spacing: 6) {
            if let label = term.label, !label.isEmpty {
              Text(label).font(Typeface.ui(Metrics.label)).foregroundStyle(Palette.ink3)
            }
            if let kind = term.kind {
              Text(FeatureNodePresentation.title(for: kind))
                .font(Typeface.ui(10, weight: .medium))
                .foregroundStyle(Palette.wisteriaInk)
                .padding(.horizontal, 5)
                .padding(.vertical, 1)
                .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 4))
            }
          }
        }
        Spacer(minLength: 4)
        Button {
          store.copyText(term.term)
          copiedTerm = true
          Task {
            try? await Task.sleep(for: .seconds(1.4))
            copiedTerm = false
          }
        } label: {
          WivynIcon(
            copiedTerm ? .check : .copy,
            size: 13.5,
            color: copiedTerm ? Palette.moss : Palette.ink3,
            emphasized: copiedTerm,
            background: Palette.well,
            trigger: copiedTerm
          )
          .frame(width: 26, height: 26)
          .background(Palette.well, in: .rect(cornerRadius: 6))
        }
        .buttonStyle(Squish(small: true))
        .animation(Motion.hoverOut, value: copiedTerm)
        .help("复制术语名称")
      }
    }
  }

  private func vectorLoupeCard(bounds: FeatureRegionBounds, plateScheme: ColorScheme) -> some View {
    let screenAspect: CGFloat = if let vp = screen.viewport, vp.height > 0 {
      CGFloat(vp.width / vp.height)
    } else {
      CGFloat(screen.aspectRatio ?? 1.56)
    }
    let padX = min(0.08, max(0.03, bounds.width * 0.16))
    let padY = min(0.08, max(0.03, bounds.height * 0.22))
    var crop = FeatureCalloutLayout.paddedCropBounds(around: bounds, marginX: padX, marginY: padY)
    // Keep true 1:1 geometric aspect ratio (never stretch ultra-wide strips like TitleStrip);
    // instead expand surrounding context along the shorter axis to fit cleanly within [0.65, 3.2].
    let maxAspect: Double = 3.2
    let minAspect: Double = 0.65
    let rawAspect = Double(screenAspect) * (crop.width / max(0.02, crop.height))
    if rawAspect > maxAspect {
      let targetH = min(1.0, (Double(screenAspect) * crop.width) / maxAspect)
      let cy = crop.y + crop.height * 0.5
      let newY = max(0, min(1.0 - targetH, cy - targetH * 0.5))
      crop = FeatureRegionBounds(x: crop.x, y: newY, width: crop.width, height: targetH)
    } else if rawAspect < minAspect {
      let targetW = min(1.0, (minAspect * crop.height) / max(0.2, Double(screenAspect)))
      let cx = crop.x + crop.width * 0.5
      let newX = max(0, min(1.0 - targetW, cx - targetW * 0.5))
      crop = FeatureRegionBounds(x: newX, y: crop.y, width: targetW, height: crop.height)
    }
    let remapped = screen.terms.map { FeatureCalloutLayout.remapTermUnclamped($0, into: crop) }
    let cropAspect = screenAspect * CGFloat(crop.width / max(0.02, crop.height))

    return VStack(alignment: .leading, spacing: 5) {
      GeometryReader { geo in
        let fitted = FeatureCalloutLayout.fittedSize(aspect: cropAspect, in: CGSize(width: geo.size.width - 12, height: geo.size.height - 12))
        FeatureMapBlueprintSurface(
          screen: screen,
          allTerms: remapped,
          activeTermId: term.id,
          overlayMode: .anatomy,
          size: fitted,
          isCroppedMacro: true,
          showRuler: false
        )
        .environment(\.colorScheme, plateScheme)
        .clipShape(.rect(cornerRadius: 5))
        .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Palette.line, lineWidth: 0.5))
        .frame(width: geo.size.width, height: geo.size.height)
      }
      .frame(maxWidth: .infinity)
      .frame(height: 112)
      .background(Palette.well, in: .rect(cornerRadius: 8))
      .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.line, lineWidth: 0.5))

      HStack {
        Text("矢量微距蓝图")
          .font(Typeface.ui(10))
          .foregroundStyle(Palette.ink4)
        Spacer()
        Text(FeatureCalloutLayout.dimensionBadge(bounds: bounds, viewport: screen.viewport))
          .font(Typeface.mono(10))
          .foregroundStyle(Palette.ink4)
      }
    }
  }

  private func opticalLoupeCard(image: NSImage) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      Image(nsImage: image)
        .resizable()
        .aspectRatio(contentMode: .fit)
        .frame(maxWidth: .infinity, maxHeight: 118)
        .padding(6)
        .background(Palette.well, in: .rect(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.line, lineWidth: 0.5))

      HStack {
        Text(term.closeup != nil ? "特写标本" : "光学局部切图")
          .font(Typeface.ui(10))
          .foregroundStyle(Palette.ink4)
        Spacer()
        if let bounds = term.bounds {
          Text(FeatureCalloutLayout.dimensionBadge(bounds: bounds, viewport: screen.viewport))
            .font(Typeface.mono(10))
            .foregroundStyle(Palette.ink4)
        }
      }
    }
  }

  private func techSpecsTable(specs: [FeatureSpec]) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      SectionCaption("设计规格").padding(.bottom, 6)
      VStack(spacing: 0) {
        ForEach(Array(specs.enumerated()), id: \.offset) { idx, spec in
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(spec.label)
              .font(Typeface.ui(Metrics.meta))
              .foregroundStyle(Palette.ink3)
              .frame(width: 72, alignment: .leading)
            Text(spec.value)
              .font(Typeface.mono(Metrics.meta))
              .foregroundStyle(Palette.ink)
              .frame(maxWidth: .infinity, alignment: .leading)
              .fixedSize(horizontal: false, vertical: true)
          }
          .padding(.horizontal, 9)
          .padding(.vertical, 6)
          if idx < specs.count - 1 {
            Rectangle().fill(Palette.lineSoft).frame(height: 0.5)
          }
        }
      }
      .background(Palette.well, in: .rect(cornerRadius: 7))
      .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
    }
  }

  private func sourceFilesSection(files: [String], store: FeatureMapStore) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      SectionCaption("关联源码")
      ForEach(files.prefix(6), id: \.self) { file in
        let isMissing = store.missingFileSet.contains(file)
        Button { store.revealFile(file) } label: {
          HStack(spacing: 5) {
            WivynIcon(isMissing ? .triangleAlert : .fileText, size: 12, color: isMissing ? Palette.rose : Palette.ink4, background: isMissing ? Palette.roseSoft : Palette.well)
            Text(file)
              .font(Typeface.mono(10.5))
              .foregroundStyle(isMissing ? Palette.roseInk : Palette.wisteriaInk)
              .lineLimit(1)
              .truncationMode(.middle)
            Spacer(minLength: 0)
          }
          .padding(.horizontal, 7)
          .padding(.vertical, 4)
          .background(isMissing ? Palette.roseSoft : Palette.well, in: .rect(cornerRadius: 5))
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help(isMissing ? "路径已不存在：\(file)" : "在访达中定位 \(file)")
      }
    }
  }
}

// MARK: - Reusable Dossier Sub-Components

private struct VisualStatesCard: View {
  let states: [FeatureState]
  @Binding var selectedIndex: Int
  let store: FeatureMapStore

  var body: some View {
    let safeIndex = min(max(selectedIndex, 0), states.count - 1)
    let current = states[safeIndex]

    VStack(alignment: .leading, spacing: 6) {
      SectionCaption("交互状态")
      NativeScrollView(.horizontal, showsIndicators: false, tag: "feature-map-states") {
        HStack(spacing: 4) {
          ForEach(Array(states.enumerated()), id: \.offset) { idx, st in
            let active = idx == safeIndex
            Button {
              withAnimation(Motion.leave) { selectedIndex = idx }
            } label: {
              Text(st.name)
                .font(Typeface.ui(10.5, weight: active ? .semibold : .regular))
                .foregroundStyle(active ? Palette.wisteriaInk : Palette.ink3)
                .padding(.horizontal, 8)
                .padding(.vertical, 3.5)
                .background(active ? Palette.wisteriaSoft : Palette.well, in: .rect(cornerRadius: 5))
            }
            .buttonStyle(.plain)
          }
        }
      }

      VStack(alignment: .leading, spacing: 5) {
        if let trigger = current.trigger, !trigger.isEmpty {
          Text(trigger).font(Typeface.mono(10)).foregroundStyle(Palette.wisteriaInk)
        }
        Text(current.visual)
          .font(Typeface.ui(Metrics.meta))
          .foregroundStyle(Palette.ink2)
          .lineSpacing(2.5)
          .fixedSize(horizontal: false, vertical: true)
        if let img = store.image(forRawAsset: current.screenshot) {
          Image(nsImage: img)
            .resizable()
            .aspectRatio(contentMode: .fit)
            .frame(maxWidth: .infinity, maxHeight: 96)
            .clipShape(.rect(cornerRadius: 5))
            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Palette.line, lineWidth: 0.5))
        }
      }
      .padding(9)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Palette.well, in: .rect(cornerRadius: 7))
      .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
    }
  }
}

private struct CopyableChipStrip: View {
  let items: [String]
  let icon: String
  @Binding var copiedChip: String?
  let onCopy: (String) -> Void

  var body: some View {
    NativeScrollView(.horizontal, showsIndicators: false, tag: "feature-map-chips") {
      HStack(spacing: 4) {
        ForEach(items, id: \.self) { item in
          let isCopied = copiedChip == item
          Button {
            onCopy(item)
            copiedChip = item
            Task {
              try? await Task.sleep(for: .seconds(1.2))
              if copiedChip == item { copiedChip = nil }
            }
          } label: {
            HStack(spacing: 4) {
              WivynIcon(
                isCopied ? .check : WivynIconMapper.lineName(for: icon),
                size: 11.5,
                color: isCopied ? Palette.moss : Palette.ink4,
                background: Palette.well,
                trigger: isCopied
              )
              Text(item)
                .font(Typeface.mono(10.5))
                .foregroundStyle(isCopied ? Palette.moss : Palette.ink2)
            }
            .padding(.horizontal, 6.5)
            .padding(.vertical, 3)
            .background(Palette.well, in: .rect(cornerRadius: 5))
          }
          .buttonStyle(.plain)
          .help("点击复制 \(item)")
        }
      }
    }
  }
}

private struct SectionCaption: View {
  let title: String
  init(_ title: String) { self.title = title }
  var body: some View {
    Text(title).font(Typeface.label(10.5)).foregroundStyle(Palette.ink4)
  }
}

enum FeatureNodePresentation {
  static func symbol(for kind: FeatureNodeKind?) -> String {
    switch kind {
    case .region: "rectangle.dashed"
    case .component: "square.on.square"
    case .control: "hand.tap"
    case .indicator: "circle.inset.filled"
    case .overlay: "square.stack"
    case nil: "smallcircle.filled.circle"
    }
  }

  static func title(for kind: FeatureNodeKind) -> String {
    switch kind {
    case .region: "区域"
    case .component: "组件"
    case .control: "控件"
    case .indicator: "指示器"
    case .overlay: "浮层"
    }
  }
}
