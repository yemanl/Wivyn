import SwiftUI
import WivynKit

/// Unified context & prompt cache inspector anchored above the composer's context gauge.
/// Designed for high information density in a compact footprint: occupancy and active breakdown
/// share the upper zone, prompt cache continuity lives directly below on a bare hairline baseline,
/// and heavy tool outputs fold behind a single-line progressive disclosure row.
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

  private var actionableWarnings: [ObservabilityDiagnostic] {
    (activeInspection?.diagnostics ?? []).filter { $0.level == .warn }
  }

  private var topToolOutputs: [TopToolOutput] {
    Array((activeInspection?.topToolOutputs ?? []).prefix(5))
  }

  private var hasFooterZone: Bool {
    !topToolOutputs.isEmpty || !actionableWarnings.isEmpty
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      occupancyAndBreakdownZone

      if hasCacheZone {
        panelDivider.padding(.vertical, 12)
        cacheZone
      }

      if hasFooterZone {
        panelDivider.padding(.top, 12).padding(.bottom, 8)
        footerZone
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 14)
    .padding(.bottom, (hasFooterZone && actionableWarnings.isEmpty && !showToolOutputs) ? 10 : 14)
    .frame(width: 292, alignment: .leading)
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
      .fill(Palette.line.opacity(0.65))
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

  // MARK: Zone 1 — Occupancy & Active Breakdown

  private var occupancyAccent: Color {
    if context.tokens >= context.compaction.blockingAt { return Palette.roseInk }
    if let folding = context.compaction.backgroundAt, context.compaction.enabled, context.tokens >= folding {
      return Palette.fog
    }
    return Palette.wisteriaInk
  }

  private var occupancyBarColor: Color {
    context.tone == Palette.ink3 ? Palette.wisteria : context.tone
  }

  private var occupancyAndBreakdownZone: some View {
    let items = activeInspection.map { breakdownSegments(for: $0.breakdown) } ?? []
    let breakdownTotal = items.reduce(0) { $0 + $1.tokens }
    let hoveredSeg = hoveredSegmentId.flatMap { id in items.first { $0.id == id } }

    return VStack(alignment: .leading, spacing: 0) {
      // Header: title + percentage on left, exact usage / window on right.
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Text("上下文")
          .font(.system(size: Metrics.label, weight: .medium))
          .foregroundStyle(Palette.ink2)
        Text(context.fraction.formatted(.percent.precision(.fractionLength(0))))
          .font(.system(size: Metrics.label, weight: .semibold).monospacedDigit())
          .foregroundStyle(occupancyAccent)
          .contentTransition(.numericText(value: context.fraction))
          .animation(Motion.reveal ?? Motion.leave, value: context.tokens)
        Spacer(minLength: 8)
        HStack(alignment: .firstTextBaseline, spacing: 3) {
          Text(compact(context.tokens))
            .font(.system(size: Metrics.label, weight: .medium).monospacedDigit())
            .foregroundStyle(Palette.ink)
            .contentTransition(.numericText(value: Double(context.tokens)))
          Text("/ \(compact(context.limit))")
            .font(.system(size: Metrics.meta).monospacedDigit())
            .foregroundStyle(Palette.ink4)
        }
        .animation(Motion.reveal ?? Motion.leave, value: context.tokens)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(compact(context.tokens)) / \(compact(context.limit))")
      }

      // Occupancy track: locked 4pt height with centered 8pt auto-compaction threshold mark.
      GeometryReader { geometry in
        let width = max(geometry.size.width, 0)
        let fillWidth = context.tokens > 0 ? max(width * context.fraction, 4) : 0
        ZStack(alignment: .leading) {
          Capsule()
            .fill(Palette.line.opacity(0.85))
            .frame(height: 4)
          Capsule()
            .fill(occupancyBarColor)
            .frame(width: min(fillWidth, width), height: 4)
          if let folding = context.compaction.backgroundAt, context.compaction.enabled, context.limit > 0 {
            let tickX = min(max(width * Double(folding) / Double(context.limit), 2), max(width - 2, 2))
            Capsule()
              .fill(Palette.ink3.opacity(0.75))
              .frame(width: 1.5, height: 8)
              .offset(x: tickX - 0.75)
          }
        }
        .frame(maxHeight: .infinity, alignment: .center)
      }
      .frame(height: 8)
      .padding(.top, 7)
      .animation(Motion.reveal ?? Motion.leave, value: context.tokens)

      // Quiet single-line meta row: compaction threshold on left; active inventory (or hovered breakdown detail) on right.
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        compactionCaption
        Spacer(minLength: 6)
        breakdownRightCaption(hovered: hoveredSeg, breakdownTotal: breakdownTotal)
      }
      .padding(.top, 5)
      .animation(Motion.hoverOut, value: hoveredSegmentId)

      // Active token composition: 5pt segmented bar + balanced 4-column micro-legend.
      if breakdownTotal > 0 {
        segmentedBar(items: items, total: breakdownTotal)
          .padding(.top, 11)

        HStack(alignment: .top, spacing: 8) {
          ForEach(items) { item in
            breakdownColumn(item)
          }
        }
        .padding(.top, 8)
      }
    }
  }

  @ViewBuilder
  private var compactionCaption: some View {
    if context.compacting {
      HStack(spacing: 5) {
        Spinner(size: 8.5)
        Text("正在摘要…")
          .font(Typeface.ui(10.5))
          .foregroundStyle(Palette.wisteriaInk)
      }
    } else if let folding = context.compaction.backgroundAt, context.compaction.enabled {
      let count = activeInspection?.compactionCount ?? 0
      let suffix = count > 0 ? " · 已压 \(count) 次" : ""
      Text("摘要线 \(compact(folding))\(suffix)")
        .font(Typeface.ui(10.5).monospacedDigit())
        .foregroundStyle(Palette.ink4)
        .lineLimit(1)
    } else {
      Text("上限 \(compact(context.compaction.blockingAt))")
        .font(Typeface.ui(10.5).monospacedDigit())
        .foregroundStyle(Palette.ink4)
        .lineLimit(1)
    }
  }

  @ViewBuilder
  private func breakdownRightCaption(hovered: BreakdownSegment?, breakdownTotal: Int) -> some View {
    if let hovered, let insp = activeInspection {
      let share = breakdownTotal > 0 ? Int((Double(hovered.tokens) / Double(breakdownTotal) * 100).rounded()) : 0
      Text(segmentDetail(hovered, breakdown: insp.breakdown, share: share))
        .font(Typeface.ui(10.5).monospacedDigit())
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
        .truncationMode(.tail)
    } else if let insp = activeInspection {
      let toolCount = insp.breakdown.builtinToolsCount + insp.breakdown.mcpToolsCount
      Text(toolCount > 0 ? "\(toolCount) 工具 · \(insp.activeEntryCount) 条" : "\(insp.activeEntryCount) 条")
        .font(Typeface.ui(10.5).monospacedDigit())
        .foregroundStyle(Palette.ink4)
        .lineLimit(1)
    } else if loading {
      HStack(spacing: 4) {
        Spinner(size: 8)
        Text("分析中")
          .font(Typeface.ui(10.5))
          .foregroundStyle(Palette.ink4)
      }
    } else if loadFailed {
      Button("重试") {
        Task { await reload() }
      }
      .buttonStyle(.plain)
      .font(Typeface.ui(10.5, weight: .medium))
      .foregroundStyle(Palette.wisteriaInk)
    }
  }

  private struct BreakdownSegment: Identifiable {
    let id: String
    let label: String
    let tokens: Int
    let color: Color
  }

  private func breakdownSegments(for breakdown: ContextBreakdown) -> [BreakdownSegment] {
    [
      BreakdownSegment(id: "system", label: "系统", tokens: max(0, breakdown.systemAndTools), color: Palette.fog),
      BreakdownSegment(id: "tools", label: "工具", tokens: max(0, breakdown.toolCalls + breakdown.toolResults), color: Palette.wisteria),
      BreakdownSegment(id: "dialogue", label: "对话", tokens: max(0, breakdown.userMessages + breakdown.assistantText), color: Palette.moss),
      BreakdownSegment(id: "reasoning", label: "思考", tokens: max(0, breakdown.assistantReasoning), color: Palette.ink4),
    ]
  }

  private func segmentDetail(_ segment: BreakdownSegment, breakdown: ContextBreakdown, share: Int) -> String {
    switch segment.id {
    case "system":
      let toolCount = breakdown.builtinToolsCount + breakdown.mcpToolsCount
      return toolCount > 0 ? "含 \(toolCount) 工具定义 · \(share)%" : "系统提示 · \(share)%"
    case "tools":
      if breakdown.toolCalls > 0, breakdown.toolResults > 0 {
        return "调用 \(compact(breakdown.toolCalls)) · 输出 \(compact(breakdown.toolResults)) · \(share)%"
      }
      return "工具输出 · \(share)%"
    case "dialogue":
      return "用户 \(compact(breakdown.userMessages)) · 助手 \(compact(breakdown.assistantText)) · \(share)%"
    case "reasoning":
      return "推理思考 · \(share)%"
    default:
      return "\(share)%"
    }
  }

  private func segmentedBar(items: [BreakdownSegment], total: Int) -> some View {
    let nonZero = items.filter { $0.tokens > 0 }
    return GeometryReader { proxy in
      let gap: CGFloat = 1.5
      let totalGap = CGFloat(max(nonZero.count - 1, 0)) * gap
      let usable = max(proxy.size.width - totalGap, 0)
      HStack(spacing: gap) {
        ForEach(nonZero) { item in
          let rawWidth = usable * CGFloat(item.tokens) / CGFloat(max(total, 1))
          let dimmed = hoveredSegmentId != nil && hoveredSegmentId != item.id
          Rectangle()
            .fill(item.color)
            .opacity(dimmed ? 0.25 : 0.92)
            .frame(width: max(2.5, rawWidth), height: 5)
            .frame(maxHeight: .infinity)
            .contentShape(.rect)
            .onHover { over in
              if over {
                hoveredSegmentId = item.id
              } else if hoveredSegmentId == item.id {
                hoveredSegmentId = nil
              }
            }
        }
      }
      .frame(height: 5)
      .clipShape(Capsule())
      .frame(maxHeight: .infinity, alignment: .center)
    }
    .frame(height: 11)
    .animation(Motion.hoverOut, value: hoveredSegmentId)
  }

  private func breakdownColumn(_ item: BreakdownSegment) -> some View {
    let isHovered = hoveredSegmentId == item.id
    let isDimmed = hoveredSegmentId != nil && !isHovered
    return VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 4) {
        Circle()
          .fill(item.color)
          .opacity(item.tokens > 0 ? (isDimmed ? 0.3 : 1) : 0.35)
          .frame(width: 5, height: 5)
        Text(item.label)
          .font(Typeface.ui(10.5))
          .foregroundStyle(isDimmed ? Palette.ink4 : (isHovered ? Palette.ink : Palette.ink3))
          .lineLimit(1)
      }
      Text(item.tokens > 0 ? compact(item.tokens) : "–")
        .font(.system(size: Metrics.label, weight: .medium).monospacedDigit())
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

  // MARK: Zone 2 — Prompt Cache

  private var cacheZone: some View {
    let turns = activeInspection?.turns ?? []
    let recentTurns = Array(turns.suffix(28))
    let rate = min(max(activeInspection?.overallCacheHitRate ?? 0, 0), 1)
    let percent = Int((rate * 100).rounded())
    let breakCount = turns.filter(\.cacheBroke).count
    let inspectedTurn = activeTurnIndex.flatMap { idx in recentTurns.first { $0.turnIndex == idx } }

    return VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Text("缓存")
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.ink3)
        if !turns.isEmpty {
          Text("\(percent)%")
            .font(.system(size: Metrics.label, weight: .semibold).monospacedDigit())
            .foregroundStyle(cacheRateTone(rate))
        }
        Spacer(minLength: 6)
        cacheRightReadout(inspectedTurn: inspectedTurn, breakCount: breakCount)
      }
      .animation(Motion.hoverOut, value: activeTurnIndex)

      if !recentTurns.isEmpty {
        cacheSparkline(recentTurns)
      }
    }
  }

  @ViewBuilder
  private func cacheRightReadout(inspectedTurn: TurnCacheMetric?, breakCount: Int) -> some View {
    if let turn = inspectedTurn {
      let pct = Int((min(max(turn.hitRate, 0), 1) * 100).rounded())
      HStack(alignment: .firstTextBaseline, spacing: 4) {
        Text("#\(turn.turnIndex)")
          .foregroundStyle(Palette.ink3)
        Text("\(pct)%")
          .foregroundStyle(turn.cacheBroke ? Palette.roseInk : Palette.ink2)
        if let reason = turn.breakReason {
          Text("· \(breakReasonLabel(reason))")
            .foregroundStyle(Palette.roseInk)
        } else if turn.cacheReadTokens > 0 {
          Text("· 读 \(compact(turn.cacheReadTokens))")
            .foregroundStyle(Palette.ink4)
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

  private func cacheSparkline(_ turns: [TurnCacheMetric]) -> some View {
    let dense = turns.count > 24
    let barWidth: CGFloat = dense ? 3.5 : 4.5
    let spacing: CGFloat = dense ? 2.5 : 3

    return VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .bottom, spacing: spacing) {
        ForEach(turns, id: \.entryId) { turn in
          sparkBar(turn, width: barWidth)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .frame(height: 15, alignment: .bottom)

      Rectangle()
        .fill(Palette.line.opacity(0.65))
        .frame(height: 0.5)
    }
  }

  private func sparkBar(_ turn: TurnCacheMetric, width: CGFloat) -> some View {
    let clamped = min(max(turn.hitRate, 0), 1)
    let height = max(2.5, CGFloat(clamped) * 14)
    let isActive = activeTurnIndex == turn.turnIndex
    let isDimmed = activeTurnIndex != nil && !isActive
    let color: Color = turn.cacheBroke
      ? Palette.rose
      : clamped >= 0.7 ? Palette.moss : Palette.wisteria

    return Button {
      pinnedTurnIndex = pinnedTurnIndex == turn.turnIndex ? nil : turn.turnIndex
    } label: {
      VStack(spacing: 0) {
        Spacer(minLength: 0)
        UnevenRoundedRectangle(
          topLeadingRadius: 1.5,
          bottomLeadingRadius: 0.5,
          bottomTrailingRadius: 0.5,
          topTrailingRadius: 1.5
        )
        .fill(color)
        .opacity(isDimmed ? 0.25 : (isActive ? 1 : 0.80))
        .frame(width: width, height: height)
      }
      .frame(width: width + 2, height: 15, alignment: .bottom)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { over in
      if over {
        hoveredTurnIndex = turn.turnIndex
      } else if hoveredTurnIndex == turn.turnIndex {
        hoveredTurnIndex = nil
      }
    }
    .help(turnTooltip(turn))
  }

  private func cacheRateTone(_ rate: Double) -> Color {
    if rate >= 0.7 { return Palette.moss }
    if rate >= 0.35 { return Palette.wisteriaInk }
    return Palette.roseInk
  }

  private func breakReasonLabel(_ reason: CacheBreakReason) -> String {
    switch reason {
    case .modelSwitch: "切换模型"
    case .compaction: "触发压缩"
    case .prefixDrift: "前缀漂移"
    case .coldStart: "冷启动"
    }
  }

  private func turnTooltip(_ turn: TurnCacheMetric) -> String {
    let pct = Int((min(max(turn.hitRate, 0), 1) * 100).rounded())
    var parts = ["第 \(turn.turnIndex) 轮", "命中 \(pct)%"]
    let shortModel = turn.model.split(separator: "/").last.map(String.init) ?? turn.model
    if !shortModel.isEmpty { parts.append(shortModel) }
    if turn.cacheReadTokens > 0 { parts.append("读回 \(compact(turn.cacheReadTokens))") }
    if turn.inputTokens > 0 { parts.append("输入 \(compact(turn.inputTokens))") }
    if let reason = turn.breakReason { parts.append("失效：\(breakReasonLabel(reason))") }
    return parts.joined(separator: " · ")
  }

  // MARK: Zone 3 — Tool Offenders & Concise Localized Warnings

  private var footerZone: some View {
    let maxNameLen = topToolOutputs.map(\.toolName.count).max() ?? 4
    let toolColumnWidth = min(max(CGFloat(maxNameLen) * 6.5, 30), 66)

    return VStack(alignment: .leading, spacing: 0) {
      if let top = topToolOutputs.first {
        Button {
          withAnimation(Motion.reveal ?? Motion.leave) {
            showToolOutputs.toggle()
          }
        } label: {
          HStack(spacing: 6) {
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
          VStack(alignment: .leading, spacing: 2) {
            ForEach(topToolOutputs, id: \.entryId) { output in
              let cleaned = sanitizedPreview(output.preview)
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
                    .foregroundStyle(Palette.ink4)
                    .lineLimit(1)
                    .truncationMode(.tail)
                }
                Spacer(minLength: 4)
                Text(compact(output.estimatedTokens))
                  .font(Typeface.ui(10.5).monospacedDigit())
                  .foregroundStyle(Palette.ink2)
                  .fixedSize(horizontal: true, vertical: false)
              }
              .frame(height: 19)
              .help(cleaned.isEmpty ? output.toolName : "\(output.toolName) · \(cleaned)")
            }
          }
          .padding(.top, 4)
          .padding(.bottom, 2)
          .transition(.mist(blur: 2, y: -2))
        }
      }

      if !actionableWarnings.isEmpty {
        VStack(alignment: .leading, spacing: 4) {
          ForEach(Array(actionableWarnings.enumerated()), id: \.offset) { _, diagnostic in
            HStack(alignment: .firstTextBaseline, spacing: 5) {
              Image(systemName: "exclamationmark.triangle.fill")
                .font(Typeface.ui(9.5))
                .foregroundStyle(Palette.rose)
              Text(localizedWarning(diagnostic))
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

  private func localizedWarning(_ diagnostic: ObservabilityDiagnostic) -> String {
    guard let insp = activeInspection else { return diagnostic.message }
    switch diagnostic.code {
    case "high_context_occupancy":
      let pct = Int(((insp.occupancyRatio ?? context.fraction) * 100).rounded())
      return "上下文已达 \(pct)%，建议压缩或开新对话"
    case "low_cache_hit_rate":
      let pct = Int((min(max(insp.overallCacheHitRate, 0), 1) * 100).rounded())
      return "缓存命中仅 \(pct)%，留意模型切换或前缀变化"
    case "model_switch_cache_break":
      let switches = insp.turns.filter { $0.cacheBroke && $0.breakReason == .modelSwitch }.count
      return switches > 0 ? "切模型致缓存失效 \(switches) 次" : "切模型导致缓存失效"
    case "large_tool_results":
      let total = max(insp.breakdown.totalEstimatedTokens, 1)
      let pct = Int((Double(insp.breakdown.toolResults) / Double(total) * 100).rounded())
      if topToolOutputs.isEmpty, let top = insp.topToolOutputs.first {
        return "工具输出占 \(pct)%（最大 \(top.toolName) \(compact(top.estimatedTokens))）"
      }
      return "工具输出占 \(pct)%"
    default:
      return diagnostic.message
    }
  }

  /// Cleans literal escape sequences (`\n`, `\t`, `\r`) and collapses whitespace for scannable 1-line previews.
  private func sanitizedPreview(_ raw: String) -> String {
    raw
      .replacingOccurrences(of: "\\r\\n", with: " ")
      .replacingOccurrences(of: "\\n", with: " ")
      .replacingOccurrences(of: "\\t", with: " ")
      .replacingOccurrences(of: "\\r", with: " ")
      .replacingOccurrences(of: "\r\n", with: " ")
      .replacingOccurrences(of: "\n", with: " ")
      .replacingOccurrences(of: "\t", with: " ")
      .replacingOccurrences(of: "\r", with: " ")
      .split(whereSeparator: \.isWhitespace)
      .joined(separator: " ")
  }
}
