import AppKit
import SwiftUI
import WivynKit

/// 记忆: high-density framed index & serene reading dossier.
/// Left index compresses search, kind tabs, scope/history menu and batch mode into two slim rows;
/// right dossier (`MindMemoryDetail.swift`) stays weightless with inline metadata, borderless quotes and links.
struct MemoryFacet: View {
  @Environment(Session.self) private var session

  var body: some View {
    let mind = session.mind
    if mind.nodes.isEmpty && !mind.hasMemoryFilters {
      MindColumn {
        EmptyNote(title: "她还没记住什么", note: "你和她说过的事、她看到和想通的事，会一条条出现在这里。\n每一条都能追到当时的原话。") { EmptyView() }
      }
    } else {
      HStack(alignment: .top, spacing: 0) {
        NodeList()
          .frame(width: MindLayout.indexWidth)
          .padding(.trailing, MindLayout.columnGutter / 2)

        MindPaneDivider()

        Group {
          if let detail = mind.detail {
            NodePane(detail: detail)
              .id(detail.node.id)
              .transition(.asymmetric(insertion: .mist(blur: 3, scale: 0.996), removal: .opacity.animation(Motion.leave)))
          } else {
            VStack(spacing: 8) {
              Text(mind.visibleNodes.isEmpty ? "当前筛选下没有记忆" : "从左侧挑一条记忆看看")
                .font(.system(size: Metrics.ui))
                .foregroundStyle(Palette.ink4)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(.leading, MindLayout.columnGutter / 2)
        .animation(Motion.spring(0.26) ?? Motion.leave, value: mind.detail?.node.id)
      }
      .frame(maxWidth: MindLayout.maxWidth)
      .padding(.horizontal, MindLayout.outerPadding)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }
}

// MARK: Left Index & Batch Workbench

private struct NodeList: View {
  @Environment(Session.self) private var session
  @FocusState private var listFocused: Bool
  @State private var scrollProxy = NativeScrollProxy()

  var body: some View {
    @Bindable var mind = session.mind
    let visible = mind.visibleNodes
    let hasSecondaryFilter = mind.scope != nil || !mind.activeOnly

    ZStack(alignment: .bottom) {
      VStack(alignment: .leading, spacing: 9) {
        // Row 1: slim search + filter menu + batch organize toggle
        HStack(spacing: 4) {
          MindSearchField(
            prompt: "搜记忆…",
            text: $mind.query,
            focusNonce: mind.facet == .memory ? mind.searchFocusNonce : 0,
            accessibilityId: "mind.memory.search",
            onSubmit: { listFocused = true }
          )

          Menu {
            Section("项目范围") {
              Button {
                mind.scope = nil
              } label: {
                HStack {
                  Text("全部范围")
                  if mind.scope == nil { Image(systemName: "checkmark") }
                }
              }
              ForEach(mind.knownScopes, id: \.self) { cwd in
                Button {
                  mind.scope = cwd
                } label: {
                  HStack {
                    Text(MindWords.scopeLabel(cwd))
                    if mind.scope == cwd { Image(systemName: "checkmark") }
                  }
                }
              }
            }

            Divider()

            Button {
              withAnimation(Motion.spring(0.24) ?? Motion.leave) { mind.activeOnly.toggle() }
            } label: {
              HStack {
                Text("包含已改写与沉底")
                if !mind.activeOnly { Image(systemName: "checkmark") }
              }
            }

            if mind.hasMemoryFilters || !mind.activeOnly {
              Divider()
              Button("重置全部筛选") {
                withAnimation(Motion.spring(0.24) ?? Motion.leave) { mind.clearMemoryFilters() }
              }
            }
          } label: {
            Color.clear.frame(width: 26, height: 26)
          }
          .menuStyle(.borderlessButton)
          .menuIndicator(.hidden)
          .fixedSize()
          .overlay {
            ZStack(alignment: .topTrailing) {
              WivynIcon(
                .filter,
                size: 13,
                color: hasSecondaryFilter ? Palette.wisteriaInk : Palette.ink3,
                emphasized: hasSecondaryFilter,
                background: hasSecondaryFilter ? Palette.wisteriaSoft : Palette.paper
              )
              .frame(width: 26, height: 26)
              .background(hasSecondaryFilter ? Palette.wisteriaSoft.opacity(0.75) : .clear, in: .rect(cornerRadius: 6))
              if hasSecondaryFilter {
                Circle().fill(Palette.wisteria).frame(width: 4.5, height: 4.5).offset(x: -3, y: 3)
              }
            }
            .allowsHitTesting(false)
          }
          .help("按范围或状态筛选")
          .accessibilityIdentifier("mind.memory.filterMenu")

          MindIconAction(
            symbol: mind.batchMode ? "checkmark" : "checklist",
            active: mind.batchMode,
            helpText: mind.batchMode ? "退出批量整理" : "批量整理（支持 Shift 连选）",
            accessibilityId: "mind.memory.batch"
          ) {
            WivynSoundEngine.shared.trigger(.pulseTap)
            withAnimation(Motion.responseSpring(response: 0.28, dampingFraction: 0.84) ?? Motion.leave) {
              mind.batchMode.toggle()
            }
          }
        }

        // Row 2: borderless kind tabs + quiet tabular count
        HStack(alignment: .center, spacing: 6) {
          MindTextTabs(
            options: [NodeKind?.none] + NodeKind.allCases.map { $0 },
            selection: $mind.kind,
            spacing: 10,
            label: { $0?.word ?? "全部" },
            identifier: { "mind.memory.kind.\($0?.rawValue ?? "all")" }
          )
          Spacer(minLength: 4)
          MindCountLabel(text: mind.moreNodes != nil ? "\(visible.count)+" : "\(visible.count)")
        }
        .padding(.horizontal, 1)

        // Conditional active filter chips (zero vertical space when at defaults)
        if hasSecondaryFilter {
          HStack(spacing: 6) {
            if let scope = mind.scope {
              activeFilterTag(MindWords.scopeLabel(scope)) {
                withAnimation(Motion.spring(0.22) ?? Motion.leave) { mind.scope = nil }
              }
            }
            if !mind.activeOnly {
              activeFilterTag("含历史") {
                withAnimation(Motion.spring(0.22) ?? Motion.leave) { mind.activeOnly = true }
              }
            }
            Spacer(minLength: 4)
          }
          .transition(.mist(blur: 3, y: -2))
        }

        NativeScrollView(showsIndicators: false, proxy: scrollProxy, tag: "mind-memory-list") {
          VStack(alignment: .leading, spacing: 1) {
            ForEach(visible, id: \.id) { node in
              NodeRow(node: node)
                .id(node.id)
                .nativeScrollAnchor(node.id)
                .onAppear {
                  if node.id == visible.last?.id { mind.findMoreNodes() }
                }
            }

            if visible.isEmpty {
              VStack(alignment: .leading, spacing: 8) {
                Text(mind.hasHiddenInactiveNodes ? "这一筛选下只有已改写或沉底的旧记忆。" : "没有找到匹配的记忆。")
                  .font(.system(size: Metrics.meta))
                  .foregroundStyle(Palette.ink4)
                  .lineSpacing(3)
                if mind.hasHiddenInactiveNodes {
                  MindQuietTextButton(title: "显示已改写与沉底", tone: Palette.wisteriaInk, hoverTone: Palette.wisteriaHover) {
                    mind.activeOnly = false
                  }
                } else if mind.hasMemoryFilters {
                  MindQuietTextButton(title: "清空筛选", tone: Palette.wisteriaInk, hoverTone: Palette.wisteriaHover) {
                    mind.clearMemoryFilters()
                  }
                }
              }
              .padding(.horizontal, 4)
              .padding(.top, 12)
            }
          }
          .modifier(SlipTrack())
          .padding(.bottom, mind.batchMode ? 64 : 24)
          .animation(Motion.reveal, value: visible.map(\.id))
        }
        .onChange(of: mind.selected) { _, id in
          guard let id else { return }
          scrollProxy.scrollTo(id, anchor: .center, animated: true)
        }
        .focusable()
        .focused($listFocused)
        .focusEffectDisabled()
        .onKeyPress(.upArrow) { mind.step(-1); return .handled }
        .onKeyPress(.downArrow) { mind.step(1); return .handled }
      }
      .padding(.top, 18)

      if mind.batchMode {
        MemoryBatchDock()
          .padding(.bottom, 16)
          .transition(.asymmetric(insertion: .mist(blur: 5, y: 12), removal: .mist(blur: 4, y: 10)))
      }
    }
    .animation(Motion.spring(0.26) ?? Motion.leave, value: mind.batchMode)
    .animation(Motion.spring(0.24) ?? Motion.leave, value: hasSecondaryFilter)
  }

  private func activeFilterTag(_ title: String, onClear: @escaping () -> Void) -> some View {
    Button(action: onClear) {
      HStack(spacing: 4) {
        Text(title)
        WivynIcon(.x, size: 9.5, color: Palette.wisteriaInk, strokeWidth: 2.0, background: Palette.wisteriaSoft)
      }
      .font(.system(size: Metrics.meta, weight: .medium))
      .foregroundStyle(Palette.wisteriaInk)
      .padding(.horizontal, 6.5)
      .frame(height: 20)
      .background(Palette.wisteriaSoft.opacity(0.75), in: .rect(cornerRadius: 5))
    }
    .buttonStyle(.plain)
  }
}

private struct NodeRow: View {
  let node: NodeSummary
  @Environment(Session.self) private var session

  var body: some View {
    let mind = session.mind
    let selected = !mind.batchMode && mind.selected == node.id
    let checked = mind.batchMode && mind.batchSelection.contains(node.id)
    let faded = node.status != .active

    Button {
      if mind.batchMode {
        let shift = NSEvent.modifierFlags.contains(.shift)
        WivynSoundEngine.shared.trigger(.pulseTap)
        withAnimation(Motion.spring(0.2) ?? Motion.leave) {
          mind.toggleBatchItem(node.id, range: shift)
        }
      } else {
        mind.select(node.id)
      }
    } label: {
      HStack(alignment: .top, spacing: 7) {
        if mind.batchMode {
          ZStack {
            RoundedRectangle(cornerRadius: 4)
              .fill(checked ? Palette.wisteria : Palette.paper)
            RoundedRectangle(cornerRadius: 4)
              .strokeBorder(checked ? Palette.wisteria : Palette.line2, lineWidth: checked ? 1 : 0.75)
            if checked {
              WivynIcon(.check, size: 10, color: Palette.paper, strokeWidth: 2.2, background: Palette.wisteria, trigger: checked)
            }
          }
          .frame(width: 14, height: 14)
          .padding(.top, 2)
        } else {
          WivynIcon(
            WivynIconMapper.lineName(for: node.kind.symbol),
            size: 12.5,
            color: selected ? Palette.wisteriaInk : faded ? Palette.ink4.opacity(0.6) : Palette.ink4,
            emphasized: selected,
            background: selected ? Palette.surface : Palette.paper
          )
          .frame(width: 14, height: 16)
          .padding(.top, 1)
        }

        VStack(alignment: .leading, spacing: 2) {
          HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text(node.title)
              .font(.system(size: Metrics.ui, weight: selected ? .medium : .regular))
              .foregroundStyle(faded ? Palette.ink3 : Palette.ink)
              .lineLimit(1)
            Spacer(minLength: 4)
            if node.rewound {
              WivynIcon(.undo2, size: 10, color: Palette.fog, background: Palette.paper)
                .help("被回退过")
            }
            if node.status == .superseded {
              Text("已改写").font(Typeface.ui(9.5)).foregroundStyle(Palette.ink4)
            } else if node.status == .archived {
              Text("沉底").font(Typeface.ui(9.5)).foregroundStyle(Palette.ink4)
            } else {
              Text(MindWords.day(node.createdAt))
                .font(Typeface.ui(10))
                .foregroundStyle(Palette.ink4)
            }
          }

          HStack(spacing: 4) {
            Text(node.whenToRecall)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
            if let scope = node.scope, !scope.isEmpty, mind.scope == nil {
              Text("· " + MindWords.scopeLabel(scope))
                .font(Typeface.ui(10))
                .foregroundStyle(Palette.ink4)
                .fixedSize()
            }
          }
        }
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 6.5)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(checked ? Palette.wisteriaSoft.opacity(0.6) : .clear, in: .rect(cornerRadius: 7))
      .modifier(Haze(active: !selected && !checked, instant: true))
      .slipMark(selected ? node.id : nil)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
    .accessibilityIdentifier("mind.memory.row.\(node.id)")
    .contextMenu {
      Button("修订这条记忆…") {
        mind.requestRevise(node)
      }
      .disabled(node.kind == .episode || node.status != .active)

      if let scope = node.scope, !scope.isEmpty, !MindWords.isSandboxScope(scope) {
        Button("只看「\(MindWords.scopeLabel(scope))」相关记忆") {
          mind.scope = scope
        }
      }

      Button("复制标题与书腰") {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("\(node.title)\n书腰：\(node.whenToRecall)", forType: .string)
      }

      Divider()

      Button("遗忘这条记忆…", role: .destructive) {
        mind.requestForget(node)
      }
    }
  }
}

private struct MemoryBatchDock: View {
  @Environment(Session.self) private var session

  var body: some View {
    let mind = session.mind
    let count = mind.batchSelection.count
    let allSelected = !mind.visibleNodes.isEmpty && count == mind.visibleNodes.count

    HStack(spacing: 8) {
      Text("已选 \(count)")
        .font(.system(size: Metrics.meta, weight: .medium).monospacedDigit())
        .foregroundStyle(count > 0 ? Palette.wisteriaInk : Palette.ink3)
        .contentTransition(.numericText())

      Button(allSelected ? "全不选" : "全选") {
        if allSelected {
          mind.clearBatchSelection()
        } else {
          mind.selectAllVisibleForBatch()
        }
      }
      .buttonStyle(.plain)
      .font(.system(size: Metrics.meta))
      .foregroundStyle(Palette.ink3)
      .accessibilityIdentifier("mind.memory.batchSelectAll")

      Spacer(minLength: 4)

      Button("遗忘") {
        mind.requestForgetBatch()
      }
      .buttonStyle(DangerButton())
      .disabled(count == 0)
      .opacity(count == 0 ? 0.45 : 1)
      .accessibilityIdentifier("mind.memory.batchForget")
    }
    .padding(.horizontal, 11)
    .padding(.vertical, 7)
    .background(Palette.surface, in: .rect(cornerRadius: 10))
    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.line2, lineWidth: 0.5))
    .shadow(color: Palette.shadow.opacity(0.12), radius: 12, y: 4)
  }
}
