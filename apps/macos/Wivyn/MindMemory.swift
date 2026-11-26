import AppKit
import SwiftUI
import WivynKit

/// 记忆: a high-density management workbench for hundreds of graph nodes.
/// Left pane pairs search, kind/scope/active filters, context menus and batch selection;
/// right pane (`MindMemoryDetail.swift`) keeps actions pinned above the Songti title, 书腰 obi band, links and evidence.
struct MemoryFacet: View {
  @Environment(Session.self) private var session

  var body: some View {
    let mind = session.mind
    if mind.nodes.isEmpty && !mind.hasMemoryFilters {
      MindColumn {
        EmptyNote(title: "她还没记住什么", note: "你和她说过的事、她看到和想通的事，会一条条出现在这里。\n每一条都能追到当时的原话。") { EmptyView() }
      }
    } else {
      HStack(spacing: 0) {
        NodeList()
          .frame(width: 316)

        MindPaneDivider()

        Group {
          if let detail = mind.detail {
            NodePane(detail: detail)
              .id(detail.node.id)
              .transition(.asymmetric(insertion: .mist(blur: 4, scale: 0.996), removal: .opacity.animation(Motion.leave)))
          } else {
            VStack(spacing: 8) {
              Image(systemName: "books.vertical")
                .font(Typeface.ui(20, weight: .light))
                .foregroundStyle(Palette.ink4)
              Text(mind.visibleNodes.isEmpty ? "当前筛选下没有记忆" : "从左侧挑一条记忆看看")
                .font(.system(size: Metrics.ui))
                .foregroundStyle(Palette.ink3)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(Motion.spring(0.28) ?? Motion.leave, value: mind.detail?.node.id)
      }
    }
  }
}

// MARK: Left Index & Batch Workbench

private struct NodeList: View {
  @Environment(Session.self) private var session
  @FocusState private var listFocused: Bool

  private var scopeButtonLabel: String {
    if let scope = session.mind.scope {
      return MindWords.scopeLabel(scope)
    }
    return "全部范围"
  }

  var body: some View {
    @Bindable var mind = session.mind
    let visible = mind.visibleNodes

    ZStack(alignment: .bottom) {
      VStack(alignment: .leading, spacing: 8) {
        MindSearchField(
          prompt: "搜她记得的事（⌘F）",
          text: $mind.query,
          focusNonce: mind.facet == .memory ? mind.searchFocusNonce : 0,
          accessibilityId: "mind.memory.search",
          onSubmit: { listFocused = true }
        )

        MemoryKindChoice(options: [NodeKind?.none] + NodeKind.allCases.map { $0 }, selection: $mind.kind)

        HStack(spacing: 5) {
          Menu {
            Button {
              mind.scope = nil
            } label: {
              HStack {
                Text("全部范围")
                if mind.scope == nil { Image(systemName: "checkmark") }
              }
            }
            if !mind.knownScopes.isEmpty {
              Divider()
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
          } label: {
            HStack(spacing: 4) {
              Image(systemName: "folder")
                .font(Typeface.ui(9.5, weight: .medium))
                .foregroundStyle(mind.scope != nil ? Palette.wisteriaInk : Palette.ink3)
              Text(scopeButtonLabel)
                .font(.system(size: Metrics.meta, weight: mind.scope != nil ? .medium : .regular))
                .foregroundStyle(mind.scope != nil ? Palette.wisteriaInk : Palette.ink2)
                .lineLimit(1)
              Image(systemName: "chevron.up.chevron.down")
                .font(Typeface.ui(7.5, weight: .semibold))
                .foregroundStyle(Palette.ink4)
            }
            .padding(.horizontal, 7.5)
            .frame(height: 22)
            .background(mind.scope != nil ? Palette.wisteriaSoft : Palette.well, in: .rect(cornerRadius: 6))
            .overlay(
              RoundedRectangle(cornerRadius: 6)
                .strokeBorder(mind.scope != nil ? Palette.wisteria.opacity(0.32) : Palette.lineSoft, lineWidth: 0.5)
            )
          }
          .menuStyle(.borderlessButton)
          .menuIndicator(.hidden)
          .fixedSize()
          .help("按项目范围筛选记忆")

          MindFilterChip(
            title: mind.activeOnly ? "仅活跃" : "含历史",
            active: !mind.activeOnly
          ) {
            withAnimation(Motion.spring(0.24) ?? Motion.leave) {
              mind.activeOnly.toggle()
            }
          }
          .help(mind.activeOnly ? "当前隐藏已改写与沉底记录；点击查看全部" : "当前显示包含已改写与沉底的全部记录")

          Spacer(minLength: 4)

          MindFilterChip(
            title: mind.batchMode ? "完成" : "整理",
            symbol: mind.batchMode ? "checkmark" : "checklist",
            active: mind.batchMode
          ) {
            WivynSoundEngine.shared.trigger(.pulseTap)
            withAnimation(Motion.responseSpring(response: 0.28, dampingFraction: 0.84) ?? Motion.leave) {
              mind.batchMode.toggle()
            }
          }
          .help(mind.batchMode ? "退出批量整理" : "多选批量清理记忆（支持 Shift 连选）")
        }

        HStack(spacing: 6) {
          let countText = mind.moreNodes != nil ? "已载入 \(visible.count)+ 条" : "\(visible.count) 条记忆"
          MindCountLabel(text: countText)
          let hiddenCount = mind.nodes.count - visible.count
          if hiddenCount > 0 {
            Button("· 另有 \(hiddenCount) 条历史") {
              withAnimation(Motion.spring(0.24) ?? Motion.leave) { mind.activeOnly = false }
            }
            .buttonStyle(.plain)
            .font(Typeface.ui(10.5))
            .foregroundStyle(Palette.ink4)
          }
          Spacer(minLength: 4)
          if mind.hasMemoryFilters || !mind.activeOnly {
            Button("重置筛选") {
              withAnimation(Motion.spring(0.24) ?? Motion.leave) { mind.clearMemoryFilters() }
            }
            .buttonStyle(.plain)
            .font(Typeface.ui(10.5, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
          }
        }
        .padding(.horizontal, 2)

        ScrollViewReader { proxy in
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 2) {
              ForEach(visible, id: \.id) { node in
                NodeRow(node: node)
                  .id(node.id)
                  .onAppear {
                    if node.id == visible.last?.id { mind.findMoreNodes() }
                  }
              }

              if visible.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                  Text(mind.hasHiddenInactiveNodes ? "这一筛选下只有已改写或沉底的旧记忆。" : "没有找到匹配的记忆，换个词或放宽筛选试试。")
                    .font(.system(size: Metrics.meta))
                    .foregroundStyle(Palette.ink3)
                    .lineSpacing(3)
                  if mind.hasHiddenInactiveNodes {
                    Button("显示已改写与沉底") {
                      mind.activeOnly = false
                    }
                    .buttonStyle(QuietButton())
                  } else if mind.hasMemoryFilters {
                    Button("清空全部筛选") {
                      mind.clearMemoryFilters()
                    }
                    .buttonStyle(QuietButton())
                  }
                }
                .padding(.horizontal, 8)
                .padding(.top, 12)
              }
            }
            .modifier(SlipTrack())
            .padding(.bottom, mind.batchMode ? 68 : 16)
            .animation(Motion.reveal, value: visible.map(\.id))
          }
          .scrollIndicators(.never)
          .onChange(of: mind.selected) { _, id in
            guard let id else { return }
            withAnimation(Motion.reveal) { proxy.scrollTo(id) }
          }
        }
        .focusable()
        .focused($listFocused)
        .focusEffectDisabled()
        .onKeyPress(.upArrow) { mind.step(-1); return .handled }
        .onKeyPress(.downArrow) { mind.step(1); return .handled }
        .onKeyPress(.escape) {
          if mind.batchMode {
            withAnimation(Motion.responseSpring(response: 0.26, dampingFraction: 0.86) ?? Motion.leave) {
              mind.batchMode = false
            }
            return .handled
          }
          return .ignored
        }
      }
      .padding(.horizontal, 12)
      .padding(.top, 12)

      if mind.batchMode {
        MemoryBatchDock()
          .padding(.horizontal, 10)
          .padding(.bottom, 10)
          .transition(.asymmetric(
            insertion: .mist(blur: 4, scale: 0.96, y: 14),
            removal: .mist(blur: 3, scale: 0.96, y: 10)
          ))
      }
    }
    .animation(Motion.responseSpring(response: 0.28, dampingFraction: 0.84) ?? Motion.leave, value: mind.batchMode)
  }
}

private struct MemoryKindChoice: View {
  let options: [NodeKind?]
  @Binding var selection: NodeKind?
  @State private var hovered: NodeKind??

  var body: some View {
    HStack(spacing: 1) {
      ForEach(options, id: \.self) { option in
        let active = option == selection
        let over = hovered == option
        Button { selection = option } label: {
          Text(option?.word ?? "全部")
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(active ? Palette.ink : over ? Palette.ink2 : Palette.ink3)
            .frame(maxWidth: .infinity)
            .frame(height: 22)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .slipMark(active ? option : nil)
        .onHover { hovered = $0 ? option : hovered == option ? nil : hovered }
        .accessibilityAddTraits(active ? .isSelected : [])
      }
    }
    .modifier(SlipTrack(axis: .horizontal))
    .padding(2)
    .background(Palette.well, in: .rect(cornerRadius: 8.5))
    .overlay(RoundedRectangle(cornerRadius: 8.5).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
    .animation(Motion.hoverOut, value: selection)
    .animation(Motion.hoverOut, value: hovered)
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
      HStack(alignment: .top, spacing: 8) {
        if mind.batchMode {
          ZStack {
            RoundedRectangle(cornerRadius: 4.5)
              .fill(checked ? Palette.wisteria : Palette.paper)
            RoundedRectangle(cornerRadius: 4.5)
              .strokeBorder(checked ? Palette.wisteria : Palette.line2, lineWidth: checked ? 1 : 0.75)
            if checked {
              Image(systemName: "checkmark")
                .font(Typeface.ui(8.5, weight: .bold))
                .foregroundStyle(Palette.paper)
                .transition(.mist(blur: 2, scale: 0.5))
            }
          }
          .frame(width: 15, height: 15)
          .padding(.top, 2)
          .transition(.mist(blur: 3, scale: 0.7))
        } else {
          Image(systemName: node.kind.symbol)
            .font(Typeface.ui(9.5, weight: .medium))
            .foregroundStyle(selected ? Palette.wisteriaInk : faded ? Palette.ink4 : Palette.ink3)
            .frame(width: 18, height: 18)
            .background(selected ? Palette.wisteriaSoft : Palette.well.opacity(0.85), in: .rect(cornerRadius: 5))
            .padding(.top, 1)
        }

        VStack(alignment: .leading, spacing: 3) {
          HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text(node.title)
              .font(.system(size: Metrics.ui, weight: selected ? .medium : .regular))
              .foregroundStyle(faded ? Palette.ink3 : Palette.ink)
              .lineLimit(1)
            Spacer(minLength: 4)
            if node.rewound {
              Image(systemName: "arrow.uturn.backward")
                .font(Typeface.ui(8.5, weight: .semibold))
                .foregroundStyle(Palette.fog)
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

          HStack(spacing: 6) {
            Text(node.whenToRecall)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
            if let scope = node.scope, !scope.isEmpty, mind.scope == nil {
              Spacer(minLength: 2)
              Text(MindWords.scopeLabel(scope))
                .font(Typeface.ui(9.5))
                .foregroundStyle(Palette.ink4)
                .padding(.horizontal, 4.5)
                .padding(.vertical, 1)
                .background(Palette.well, in: .rect(cornerRadius: 3.5))
                .lineLimit(1)
            }
          }
        }
      }
      .padding(.horizontal, 9)
      .padding(.vertical, 7.5)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(checked ? Palette.wisteriaSoft.opacity(0.65) : .clear, in: .rect(cornerRadius: 7))
      .modifier(Haze(active: !selected && !checked, instant: true))
      .slipMark(selected ? node.id : nil)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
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
      HStack(spacing: 4) {
        Text("已选")
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.ink3)
        Text("\(count)")
          .font(.system(size: Metrics.meta, weight: .semibold).monospacedDigit())
          .foregroundStyle(count > 0 ? Palette.wisteriaInk : Palette.ink3)
          .contentTransition(.numericText())
      }

      Button(allSelected ? "全不选" : "全选") {
        if allSelected {
          mind.clearBatchSelection()
        } else {
          mind.selectAllVisibleForBatch()
        }
      }
      .buttonStyle(.plain)
      .font(.system(size: Metrics.meta, weight: .medium))
      .foregroundStyle(Palette.ink2)

      Spacer(minLength: 4)

      Button("批量遗忘…") {
        mind.requestForgetBatch()
      }
      .buttonStyle(DangerButton())
      .disabled(count == 0)
      .opacity(count == 0 ? 0.45 : 1)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(Palette.surface, in: .rect(cornerRadius: 11))
    .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Palette.line2, lineWidth: 0.6))
    .shadow(color: Palette.shadow.opacity(0.14), radius: 14, y: 5)
  }
}
