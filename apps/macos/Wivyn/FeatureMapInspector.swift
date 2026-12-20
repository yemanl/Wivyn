import AppKit
import SwiftUI
import WivynKit

// MARK: - Right Inspector (Hierarchical Anatomy Outline + Dossier Container)

struct FeatureMapInspector: View {
  @Environment(Session.self) private var session
  @State private var scrollProxy = NativeScrollProxy()
  let screen: FeatureScreen

  var body: some View {
    let store = session.featureMap
    let entries = store.outlineEntries(in: screen)
    let hasHierarchy = screen.terms.contains { $0.parentId != nil }

    VStack(spacing: 0) {
      HStack(spacing: 6) {
        Text("解剖大纲")
          .font(Typeface.label(Metrics.label))
          .foregroundStyle(Palette.ink3)
        Spacer()
        if hasHierarchy {
          let allParents = Set(store.childCounts(in: screen).keys)
          let allExpanded = !allParents.isEmpty && allParents.isSubset(of: store.expandedParentIds)
          Button {
            withAnimation(Motion.spring(0.24) ?? Motion.leave) {
              if allExpanded {
                store.expandedParentIds.removeAll()
              } else {
                store.expandedParentIds.formUnion(allParents)
              }
            }
          } label: {
            Text(allExpanded ? "全部收起" : "展开层级")
              .font(Typeface.ui(10.5))
              .foregroundStyle(Palette.ink4)
          }
          .buttonStyle(.plain)
        }
        Text("\(entries.count)/\(screen.terms.count)")
          .font(Typeface.mono(10.5))
          .foregroundStyle(Palette.ink4)
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 9)

      Rectangle().fill(Palette.lineSoft).frame(height: 0.5)

      if entries.isEmpty {
        VStack(spacing: 6) {
          Text("没有匹配的组件")
            .font(Typeface.name(Metrics.ui))
            .foregroundStyle(Palette.ink3)
          Text("试试换个关键词，或清空搜索")
            .font(Typeface.ui(Metrics.meta))
            .foregroundStyle(Palette.ink4)
        }
        .frame(maxWidth: .infinity)
        .frame(height: 150)
      } else {
        NativeScrollView(showsIndicators: false, shrinkToFit: true, proxy: scrollProxy, tag: "feature-map-outline") {
          VStack(spacing: 1) {
            ForEach(entries) { entry in
              OutlineTreeRow(
                entry: entry,
                isSelected: store.selectedTerm?.id == entry.id,
                isHovered: store.hoveredTermId == entry.id,
                isExpanded: store.expandedParentIds.contains(entry.id) || store.drilledParentId == entry.id,
                isDrilled: store.drilledParentId == entry.id
              )
              .id(entry.id)
              .nativeScrollAnchor(entry.id)
            }
          }
          .padding(.horizontal, 8)
          .padding(.vertical, 6)
        }
        .frame(minHeight: 148, maxHeight: 248)
        .onChange(of: store.selectedTermId) { _, newId in
          if let newId {
            scrollProxy.scrollTo(newId, anchor: .center, animated: true)
          }
        }
      }

      Rectangle().fill(Palette.line).frame(height: 0.5)

      if let selected = store.selectedTerm {
        TermSpecimenDossier(screen: screen, term: selected)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        Spacer(minLength: 0)
      }
    }
    .background(Palette.paper)
  }
}

// MARK: - Hierarchy Outline Row

private struct OutlineTreeRow: View {
  @Environment(Session.self) private var session
  let entry: FeatureMapStore.OutlineEntry
  let isSelected: Bool
  let isHovered: Bool
  let isExpanded: Bool
  let isDrilled: Bool

  var body: some View {
    let store = session.featureMap
    let term = entry.term

    HStack(spacing: 6) {
      if entry.depth > 0 {
        HStack(spacing: 12) {
          ForEach(0..<entry.depth, id: \.self) { _ in
            Rectangle().fill(Palette.lineSoft).frame(width: 1, height: 22)
          }
        }
        .padding(.leading, 6)
      }

      if entry.childCount > 0 {
        Button {
          withAnimation(Motion.spring(0.22) ?? Motion.leave) {
            store.toggleExpand(term.id)
          }
        } label: {
          WivynIcon(.chevronRight, size: 11, color: isSelected ? Palette.wisteriaInk : Palette.ink4, background: isSelected ? Palette.wisteriaSoft : Palette.surface, trigger: isExpanded)
            .rotationEffect(.degrees(isExpanded ? 90 : 0))
            .frame(width: 16, height: 16)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
      } else {
        WivynIcon(
          WivynIconMapper.lineName(for: FeatureNodePresentation.symbol(for: term.kind)),
          size: 12,
          color: isSelected ? Palette.wisteria : Palette.ink4,
          emphasized: isSelected,
          background: isSelected ? Palette.wisteriaSoft : Palette.surface,
          active: isHovered
        )
        .frame(width: 16, height: 16)
      }

      Button {
        store.selectTerm(term.id, syncDrillLevel: true)
      } label: {
        VStack(alignment: .leading, spacing: 0.5) {
          HStack(spacing: 5) {
            Text(term.term)
              .font(Typeface.name(Metrics.label, weight: isSelected ? .semibold : .medium))
              .foregroundStyle(isSelected ? Palette.wisteriaInk : Palette.ink)
              .lineLimit(1)
            if isDrilled {
              Text("拆解中")
                .font(Typeface.ui(9, weight: .medium))
                .foregroundStyle(Palette.wisteriaInk)
                .padding(.horizontal, 4)
                .padding(.vertical, 0.5)
                .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 3.5))
            }
          }
          if let label = term.label, !label.isEmpty {
            Text(label)
              .font(Typeface.ui(10.5))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("featureMap.term.\(term.id)")

      if entry.childCount > 0 {
        Button {
          store.drillInto(term.id)
        } label: {
          HStack(spacing: 2) {
            Text("\(entry.childCount)")
              .font(Typeface.mono(9.5, weight: .medium))
            WivynIcon(.arrowDownRight, size: 10.5, color: isSelected || isHovered ? Palette.wisteriaInk : Palette.ink4, background: isSelected || isHovered ? Palette.wisteriaSoft : Palette.well, active: isHovered)
          }
          .foregroundStyle(isSelected || isHovered ? Palette.wisteriaInk : Palette.ink4)
          .padding(.horizontal, 5)
          .padding(.vertical, 2)
          .background(
            isSelected || isHovered ? Palette.wisteriaSoft : Palette.well,
            in: .rect(cornerRadius: 4)
          )
        }
        .buttonStyle(.plain)
        .help("进入 \(term.term) 子部件拆解视图")
        .accessibilityIdentifier("featureMap.drill.\(term.id)")
      }
    }
    .padding(.horizontal, 6)
    .padding(.vertical, 5)
    .background(
      isSelected ? Palette.wisteriaSoft : (isHovered ? Palette.hover : Color.clear),
      in: .rect(cornerRadius: 6.5)
    )
    .contentShape(.rect)
    .onTapGesture(count: 2) {
      if entry.childCount > 0 {
        store.drillInto(term.id)
      } else {
        store.selectTerm(term.id, syncDrillLevel: true)
        store.referenceInConversation(term)
      }
    }
    .onTapGesture { store.selectTerm(term.id, syncDrillLevel: true) }
    .scrollSafeHover { hovering in
      store.hoveredTermId = hovering ? term.id : (store.hoveredTermId == term.id ? nil : store.hoveredTermId)
    }
  }
}
