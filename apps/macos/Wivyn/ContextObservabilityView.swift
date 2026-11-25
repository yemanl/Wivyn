import SwiftUI
import WivynKit

/// Bespoke context & prompt cache instrument anchored above the composer's context gauge.
/// Mirrors `ContextGauge`'s 270° open-arc motif as a dual-concentric dial paired with an asymmetric
/// editorial ledger, a full-width continuous prompt-cache trace curve with break knots, and a
/// progressive-disclosure tool-output table with proportional wisteria mist bars.
struct ContextPanelWithObservability: View {
  let context: ComposerContext
  let conversationId: ConversationId?
  let core: Core?
  var sampleInspection: ContextInspection? = nil

  @State private var inspection: ContextInspection?
  @State private var loading = false
  @State private var loadFailed = false
  @State private var hoveredSegmentId: String?
  @State private var hoveredTurnIndex: Int?
  @State private var pinnedTurnIndex: Int?
  @State private var showToolOutputs = false

  private var activeInspection: ContextInspection? {
    inspection ?? sampleInspection
  }

  private var activeTurnIndex: Int? {
    hoveredTurnIndex ?? pinnedTurnIndex
  }

  private var hasCacheZone: Bool {
    if let insp = activeInspection, !insp.turns.isEmpty { return true }
    return (context.cacheRead ?? 0) > 0
  }

  private var topToolOutputs: [TopToolOutput] {
    Array((activeInspection?.topToolOutputs ?? []).prefix(5))
  }

  private var actionableWarnings: [ObservabilityDiagnostic] {
    (activeInspection?.diagnostics ?? []).filter { $0.level == .warn }
  }

  /// Fold `large_tool_results` directly into the footer trigger row when top outputs are shown.
  private var foldedToolSharePercent: Int? {
    guard !topToolOutputs.isEmpty,
      let insp = activeInspection,
      actionableWarnings.contains(where: { $0.code == "large_tool_results" })
    else { return nil }
    let total = max(insp.breakdown.totalEstimatedTokens, 1)
    return Int((Double(insp.breakdown.toolResults) / Double(total) * 100).rounded())
  }

  private var standaloneWarnings: [ObservabilityDiagnostic] {
    guard foldedToolSharePercent != nil else { return actionableWarnings }
    return actionableWarnings.filter { $0.code != "large_tool_results" }
  }

  private var hasFooterZone: Bool {
    !topToolOutputs.isEmpty || !standaloneWarnings.isEmpty
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      instrumentHeaderZone

      if hasCacheZone {
        panelDivider.padding(.top, 13).padding(.bottom, 11)
        cacheTraceZone
      }

      if hasFooterZone {
        panelDivider.padding(.top, 11).padding(.bottom, 7)
        footerZone
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 15)
    .padding(.bottom, (hasFooterZone && standaloneWarnings.isEmpty && !showToolOutputs) ? 10 : 14)
    .frame(width: 312, alignment: .leading)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("context.observability")
    .onAppear {
      #if DEBUG
      if UserDefaults.standard.bool(forKey: "contextExpanded") {
        showToolOutputs = true
      }
      #endif
    }
    .task(id: conversationId) {
      await reload()
    }
  }

  private var panelDivider: some View {
    Rectangle()
      .fill(Palette.line.opacity(0.6))
      .frame(height: 0.5)
  }

  private func reload() async {
    guard sampleInspection == nil else {
      inspection = sampleInspection
      loading = false
      loadFailed = false
      return
    }
    guard let conversationId, let core else {
      inspection = nil
      loadFailed = false
      loading = false
      return
    }
    loading = true
    loadFailed = false
    defer { loading = false }

    do {
      let result = try await core.call(
        Modules.Observability.Inspect.self,
        .init(conversationId: conversationId)
      )
      guard !Task.isCancelled else { return }
      inspection = result
      hoveredTurnIndex = nil
      pinnedTurnIndex = nil
    } catch {
      guard !Task.isCancelled else { return }
      loadFailed = true
    }
  }

  // MARK: Zone 1 — Dual-Concentric Instrument Dial + Editorial Ledger

  private var occupancyBarColor: Color {
    context.tone == Palette.ink3 ? Palette.wisteria : context.tone
  }

  private var compactionFraction: Double? {
    guard context.compaction.enabled,
      let folding = context.compaction.backgroundAt,
      context.limit > 0
    else { return nil }
    return min(max(Double(folding) / Double(context.limit), 0.04), 0.98)
  }

  private var instrumentHeaderZone: some View {
    let items = activeInspection.map { breakdownSegments(for: $0.breakdown) } ?? []
    let breakdownTotal = items.reduce(0) { $0 + $1.tokens }
    let hoveredSeg = hoveredSegmentId.flatMap { id in items.first { $0.id == id } }

    return HStack(alignment: .center, spacing: 16) {
      ContextInstrumentDial(
        occupancyFraction: context.fraction,
        occupancyColor: occupancyBarColor,
        thresholdFraction: compactionFraction,
        segments: items,
        breakdownTotal: breakdownTotal,
        hoveredSegmentId: hoveredSegmentId
      )

      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
          Text(compact(context.tokens))
            .font(Typeface.ui(16, weight: .semibold).monospacedDigit())
            .foregroundStyle(Palette.ink)
            .contentTransition(.numericText(value: Double(context.tokens)))
          Text("/ \(compact(context.limit))")
            .font(Typeface.ui(11.5).monospacedDigit())
            .foregroundStyle(Palette.ink4)
        }
        .animation(Motion.reveal ?? Motion.leave, value: context.tokens)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(compact(context.tokens)) / \(compact(context.limit))")

        ledgerSubtitle(hovered: hoveredSeg, breakdownTotal: breakdownTotal)
          .padding(.top, 3)
          .animation(Motion.hoverOut, value: hoveredSegmentId)

        if breakdownTotal > 0 {
          VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 24) {
              ledgerCell(items[0])
              ledgerCell(items[1])
            }
            HStack(spacing: 24) {
              ledgerCell(items[2])
              ledgerCell(items[3])
            }
          }
          .padding(.top, 11)
        } else if loading {
          HStack(spacing: 5) {
            Spinner(size: 8.5)
            Text("分析上下文构成…")
              .font(Typeface.ui(10.5))
              .foregroundStyle(Palette.ink4)
          }
          .padding(.top, 12)
        } else if loadFailed {
          Button("重试分析") {
            Task { await reload() }
          }
          .buttonStyle(.plain)
          .font(Typeface.ui(10.5, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.top, 12)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  @ViewBuilder
  private func ledgerSubtitle(hovered: ContextBreakdownSegment?, breakdownTotal: Int) -> some View {
    if let hovered, let insp = activeInspection {
      let share = breakdownTotal > 0 ? Int((Double(hovered.tokens) / Double(breakdownTotal) * 100).rounded()) : 0
      Text(segmentDetail(hovered, breakdown: insp.breakdown, share: share))
        .font(Typeface.ui(10.5).monospacedDigit())
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
        .truncationMode(.tail)
    } else if context.compacting {
      HStack(spacing: 5) {
        Spinner(size: 8)
        Text("正在收成摘要…")
          .font(Typeface.ui(10.5))
          .foregroundStyle(Palette.wisteriaInk)
      }
    } else {
      let toolCount = activeInspection.map { $0.breakdown.builtinToolsCount + $0.breakdown.mcpToolsCount } ?? 0
      let compactCount = activeInspection?.compactionCount ?? 0
      let left: String = {
        if let folding = context.compaction.backgroundAt, context.compaction.enabled {
          return compactCount > 0 ? "摘要 \(compact(folding)) · 已压 \(compactCount)" : "摘要 \(compact(folding))"
        }
        return "上限 \(compact(context.compaction.blockingAt))"
      }()
      let right = toolCount > 0 ? " · \(toolCount) 工具" : (activeInspection.map { " · \($0.activeEntryCount) 条" } ?? "")
      Text(left + right)
        .font(Typeface.ui(10.5).monospacedDigit())
        .foregroundStyle(Palette.ink4)
        .lineLimit(1)
        .truncationMode(.tail)
    }
  }

  private func breakdownSegments(for breakdown: ContextBreakdown) -> [ContextBreakdownSegment] {
    [
      ContextBreakdownSegment(id: "tools", label: "工具", tokens: max(0, breakdown.toolCalls + breakdown.toolResults), color: Palette.wisteria),
      ContextBreakdownSegment(id: "system", label: "系统", tokens: max(0, breakdown.systemAndTools), color: Palette.fog),
      ContextBreakdownSegment(id: "dialogue", label: "对话", tokens: max(0, breakdown.userMessages + breakdown.assistantText), color: Palette.moss),
      ContextBreakdownSegment(id: "reasoning", label: "思考", tokens: max(0, breakdown.assistantReasoning), color: Palette.ink4),
    ]
  }

  private func segmentDetail(_ segment: ContextBreakdownSegment, breakdown: ContextBreakdown, share: Int) -> String {
    switch segment.id {
    case "system":
      let toolCount = breakdown.builtinToolsCount + breakdown.mcpToolsCount
      return toolCount > 0 ? "含 \(toolCount) 工具定义 · \(share)%" : "系统提示 · \(share)%"
    case "tools":
      if breakdown.toolCalls > 0, breakdown.toolResults > 0 {
        return "调用 \(compact(breakdown.toolCalls)) · 输出 \(compact(breakdown.toolResults))"
      }
      return "工具调用与输出 · \(share)%"
    case "dialogue":
      return "用户 \(compact(breakdown.userMessages)) · 助手 \(compact(breakdown.assistantText))"
    case "reasoning":
      return "模型推理思考 · \(share)%"
    default:
      return "\(share)%"
    }
  }

  private func ledgerCell(_ item: ContextBreakdownSegment) -> some View {
    let isHovered = hoveredSegmentId == item.id
    let isDimmed = hoveredSegmentId != nil && !isHovered

    return HStack(spacing: 4) {
      Circle()
        .fill(item.color)
        .opacity(item.tokens > 0 ? (isDimmed ? 0.25 : 1) : 0.35)
        .frame(width: 5, height: 5)
      Text(item.label)
        .font(Typeface.ui(10.5))
        .foregroundStyle(isDimmed ? Palette.ink4 : (isHovered ? Palette.ink : Palette.ink3))
        .lineLimit(1)
      Spacer(minLength: 2)
      Text(item.tokens > 0 ? compact(item.tokens) : "–")
        .font(Typeface.ui(11, weight: .medium).monospacedDigit())
        .foregroundStyle(item.tokens == 0 || isDimmed ? Palette.ink4 : Palette.ink)
        .lineLimit(1)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(.rect)
    .onHover { over in
      if over {
        hoveredSegmentId = item.id
      } else if hoveredSegmentId == item.id {
        hoveredSegmentId = nil
      }
    }
    .animation(Motion.hoverOut, value: hoveredSegmentId)
  }

  // MARK: Zone 2 — Prompt Cache Continuity Curve

  private var cacheTraceZone: some View {
    let turns = activeInspection?.turns ?? []
    let recentTurns = Array(turns.suffix(28))
    let rate = min(max(activeInspection?.overallCacheHitRate ?? 0, 0), 1)
    let percent = Int((rate * 100).rounded())
    let breakCount = turns.filter(\.cacheBroke).count
    let inspectedTurn = activeTurnIndex.flatMap { idx in recentTurns.first { $0.turnIndex == idx } }

    return VStack(alignment: .leading, spacing: 7) {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Text("缓存")
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.ink3)
        if !turns.isEmpty {
          Text("\(percent)%")
            .font(Typeface.ui(12, weight: .semibold).monospacedDigit())
            .foregroundStyle(cacheRateTone(rate))
        }
        Spacer(minLength: 6)
        cacheRightReadout(inspectedTurn: inspectedTurn, breakCount: breakCount)
      }
      .animation(Motion.hoverOut, value: activeTurnIndex)

      if !recentTurns.isEmpty {
        CacheTraceCurve(
          turns: recentTurns,
          overallTone: cacheRateTone(rate),
          activeTurnIndex: activeTurnIndex,
          onHoverTurn: { hoveredTurnIndex = $0 },
          onPinTurn: { idx in
            pinnedTurnIndex = pinnedTurnIndex == idx ? nil : idx
          }
        )
        .help(inspectedTurn.map(ContextObservabilityCopy.turnTooltip) ?? "悬停查看每轮缓存命中，点击可固定")
      }
    }
  }

  @ViewBuilder
  private func cacheRightReadout(inspectedTurn: TurnCacheMetric?, breakCount: Int) -> some View {
    if let turn = inspectedTurn {
      let pct = Int((min(max(turn.hitRate, 0), 1) * 100).rounded())
      HStack(alignment: .firstTextBaseline, spacing: 4) {
        Text("#\(turn.turnIndex)").foregroundStyle(Palette.ink3)
        Text("\(pct)%").foregroundStyle(turn.cacheBroke ? Palette.roseInk : Palette.ink2)
        if let reason = turn.breakReason {
          Text("· \(ContextObservabilityCopy.breakReasonLabel(reason))").foregroundStyle(Palette.roseInk)
        } else if turn.cacheReadTokens > 0 {
          Text("· 读 \(compact(turn.cacheReadTokens))").foregroundStyle(Palette.ink4)
        }
      }
      .font(Typeface.ui(10.5).monospacedDigit())
      .lineLimit(1)
    } else {
      let readTokens = (context.cacheRead ?? 0) > 0
        ? (context.cacheRead ?? 0)
        : (activeInspection?.totalCacheReadTokens ?? 0)
      let writeTokens = (context.cacheWrite ?? 0) > 0 ? (context.cacheWrite ?? 0) : 0
      let axWriteSuffix = writeTokens > 0 ? " · 新写入 \(compact(writeTokens))" : ""

      HStack(alignment: .firstTextBaseline, spacing: 4) {
        if readTokens > 0 {
          let visualWrite = writeTokens > 0 ? " · 写 \(compact(writeTokens))" : ""
          Text("读回 \(compact(readTokens))\(visualWrite)")
            .foregroundStyle(Palette.ink4)
            .accessibilityLabel("缓存读回 \(compact(readTokens))\(axWriteSuffix)")
        }
        if breakCount > 0 {
          Text(readTokens > 0 ? "· \(breakCount) 失效" : "\(breakCount) 次失效")
            .foregroundStyle(Palette.roseInk)
        }
      }
      .font(Typeface.ui(10.5).monospacedDigit())
      .lineLimit(1)
    }
  }

  private func cacheRateTone(_ rate: Double) -> Color {
    if rate >= 0.7 { return Palette.moss }
    if rate >= 0.35 { return Palette.wisteriaInk }
    return Palette.roseInk
  }

  // MARK: Zone 3 — Unified Smart Footer & Proportional Mist-Bar Table

  private var footerZone: some View {
    let maxNameLen = topToolOutputs.map(\.toolName.count).max() ?? 4
    let toolColumnWidth = min(max(CGFloat(maxNameLen) * 6.4, 30), 66)
    let maxTokens = max(topToolOutputs.map(\.estimatedTokens).max() ?? 1, 1)

    return VStack(alignment: .leading, spacing: 0) {
      if let top = topToolOutputs.first {
        Button {
          withAnimation(Motion.reveal ?? Motion.leave) {
            showToolOutputs.toggle()
          }
        } label: {
          HStack(spacing: 5) {
            Text("最大输出")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
            if !showToolOutputs {
              Text(top.toolName)
                .font(Typeface.mono(10.5, weight: .medium))
                .foregroundStyle(Palette.codeInk)
                .lineLimit(1)
              Text(compact(top.estimatedTokens))
                .font(.system(size: Metrics.meta).monospacedDigit())
                .foregroundStyle(Palette.ink2)
            }
            if let share = foldedToolSharePercent {
              Text(showToolOutputs ? "占 \(share)%" : "· 占 \(share)%")
                .font(Typeface.ui(10.5, weight: .medium).monospacedDigit())
                .foregroundStyle(Palette.roseInk)
            }
            Spacer(minLength: 4)
            if topToolOutputs.count > 1 {
              Text("\(topToolOutputs.count) 项")
                .font(Typeface.ui(10.5).monospacedDigit())
                .foregroundStyle(Palette.ink4)
            }
            Image(systemName: "chevron.down")
              .font(Typeface.ui(8.5, weight: .semibold))
              .foregroundStyle(Palette.ink4)
              .rotationEffect(.degrees(showToolOutputs ? 180 : 0))
          }
          .padding(.horizontal, 6)
          .frame(height: 24)
          .frame(maxWidth: .infinity, alignment: .leading)
          .modifier(Haze(radius: 6, instant: true))
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, -6)

        if showToolOutputs {
          VStack(alignment: .leading, spacing: 3) {
            ForEach(topToolOutputs, id: \.entryId) { output in
              let cleaned = ContextObservabilityCopy.sanitizedPreview(output.preview)
              let weight = min(max(Double(output.estimatedTokens) / Double(maxTokens), 0.06), 1.0)
              ZStack(alignment: .leading) {
                GeometryReader { geo in
                  RoundedRectangle(cornerRadius: 4.5, style: .continuous)
                    .fill(Palette.wisteriaSoft.opacity(0.85))
                    .frame(width: max(12, geo.size.width * weight), height: geo.size.height)
                }
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                  Text(output.toolName)
                    .font(Typeface.mono(10.5, weight: .medium))
                    .foregroundStyle(Palette.codeInk)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(width: toolColumnWidth, alignment: .leading)
                  if !cleaned.isEmpty {
                    Text(cleaned)
                      .font(Typeface.ui(10.5))
                      .foregroundStyle(Palette.ink3)
                      .lineLimit(1)
                      .truncationMode(.tail)
                  }
                  Spacer(minLength: 4)
                  Text(compact(output.estimatedTokens))
                    .font(Typeface.ui(10.5, weight: .medium).monospacedDigit())
                    .foregroundStyle(Palette.ink2)
                    .fixedSize(horizontal: true, vertical: false)
                }
                .padding(.horizontal, 6)
              }
              .frame(height: 21)
              .help(cleaned.isEmpty ? output.toolName : "\(output.toolName) · \(cleaned)")
            }
          }
          .padding(.horizontal, -6)
          .padding(.top, 5)
          .padding(.bottom, 2)
          .transition(.mist(blur: 2, y: -2))
        }
      }

      if !standaloneWarnings.isEmpty {
        VStack(alignment: .leading, spacing: 4) {
          ForEach(Array(standaloneWarnings.enumerated()), id: \.offset) { _, diagnostic in
            HStack(alignment: .firstTextBaseline, spacing: 5) {
              Image(systemName: "exclamationmark.triangle.fill")
                .font(Typeface.ui(9.5))
                .foregroundStyle(Palette.rose)
              Text(ContextObservabilityCopy.localizedWarning(
                diagnostic,
                inspection: activeInspection,
                contextFraction: context.fraction
              ))
              .font(Typeface.ui(10.5))
              .foregroundStyle(Palette.roseInk)
              .lineSpacing(1.5)
              .fixedSize(horizontal: false, vertical: true)
            }
          }
        }
        .padding(.top, topToolOutputs.isEmpty ? 2 : 7)
      }
    }
  }
}
