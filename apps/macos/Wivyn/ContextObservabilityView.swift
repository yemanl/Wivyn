import SwiftUI
import WivynKit

/// Composite context popover combining occupancy progress with live breakdown & prompt cache diagnostics.
struct ContextPanelWithObservability: View {
  let context: ComposerContext
  let conversationId: ConversationId?
  let core: Core?

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        ContextPanel(context: context)
        if conversationId != nil, core != nil {
          ContextObservabilitySection(conversationId: conversationId, core: core)
            .padding(.horizontal, 14)
            .padding(.bottom, 14)
        }
      }
    }
    .scrollIndicators(.never)
    .frame(width: 304)
    .frame(maxHeight: 460)
  }
}

/// Embeddable context observability section for `ContextPanel`: token breakdown, prompt cache
/// hit timeline with break causes, heaviest tool outputs, and actionable diagnostics.
struct ContextObservabilitySection: View {
  let conversationId: ConversationId?
  let core: Core?

  @State private var inspection: ContextInspection?
  @State private var loading = false
  @State private var loadFailed = false
  @State private var selectedTurnIndex: Int?
  @State private var showAllTools = false

  var body: some View {
    Group {
      if conversationId != nil, core != nil {
        VStack(alignment: .leading, spacing: 10) {
          Hairline()

          if let inspection {
            breakdownSection(inspection.breakdown, activeEntries: inspection.activeEntryCount)
            cacheSection(inspection)
            if !inspection.topToolOutputs.isEmpty {
              topToolOutputsSection(Array(inspection.topToolOutputs.prefix(5)))
            }
            if !inspection.diagnostics.isEmpty {
              diagnosticsSection(inspection.diagnostics)
            }
          } else if loading {
            HStack(spacing: 6) {
              Spinner(size: 10)
              Text("正在分析上下文构成…")
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink3)
            }
            .padding(.vertical, 2)
          } else if loadFailed {
            HStack(spacing: 8) {
              Text("暂时读不到上下文分析。")
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink3)
              Spacer(minLength: 4)
              Button("重试") {
                Task { await reload() }
              }
              .buttonStyle(QuietButton())
            }
          }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("context.observability")
      }
    }
    .task(id: conversationId) {
      await reload()
    }
  }

  private func reload() async {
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
      selectedTurnIndex = nil
    } catch {
      guard !Task.isCancelled else { return }
      loadFailed = true
    }
  }

  // MARK: Breakdown

  private struct Segment: Identifiable {
    let id: String
    let label: String
    let tokens: Int
    let color: Color
  }

  private func segments(for breakdown: ContextBreakdown) -> [Segment] {
    [
      Segment(id: "system", label: "系统与工具", tokens: max(0, breakdown.systemAndTools), color: Palette.fog),
      Segment(id: "user", label: "用户", tokens: max(0, breakdown.userMessages), color: Palette.wisteria),
      Segment(id: "assistant", label: "助手", tokens: max(0, breakdown.assistantText), color: Palette.petal),
      Segment(id: "reasoning", label: "思考", tokens: max(0, breakdown.assistantReasoning), color: Palette.ink3),
      Segment(id: "tools", label: "工具结果", tokens: max(0, breakdown.toolCalls + breakdown.toolResults), color: Palette.moss),
    ]
  }

  private func breakdownSection(_ breakdown: ContextBreakdown, activeEntries: Int) -> some View {
    let items = segments(for: breakdown)
    let sum = max(items.reduce(0) { $0 + $1.tokens }, 1)
    let toolCount = breakdown.builtinToolsCount + breakdown.mcpToolsCount

    return VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Text("上下文构成")
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.ink2)
        Spacer(minLength: 4)
        Text(toolCount > 0 ? "\(toolCount) 个工具 · \(activeEntries) 条" : "\(activeEntries) 条活跃")
          .font(.system(size: Metrics.meta).monospacedDigit())
          .foregroundStyle(Palette.ink4)
      }

      GeometryReader { proxy in
        let nonZero = items.filter { $0.tokens > 0 }
        let totalGap = CGFloat(max(nonZero.count - 1, 0))
        let usable = max(proxy.size.width - totalGap, 0)
        HStack(spacing: 1) {
          if nonZero.isEmpty {
            Capsule().fill(Palette.line)
          } else {
            ForEach(nonZero) { item in
              let width = max(2, usable * CGFloat(item.tokens) / CGFloat(sum))
              Rectangle()
                .fill(item.color)
                .frame(width: width)
            }
          }
        }
        .clipShape(Capsule())
      }
      .frame(height: 6)

      LazyVGrid(
        columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)],
        alignment: .leading,
        spacing: 4
      ) {
        ForEach(items) { item in
          HStack(spacing: 5) {
            Circle()
              .fill(item.color)
              .frame(width: 6, height: 6)
            Text(item.label)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
            Spacer(minLength: 2)
            Text(compact(item.tokens))
              .font(.system(size: Metrics.meta).monospacedDigit())
              .foregroundStyle(item.tokens > 0 ? Palette.ink2 : Palette.ink4)
          }
        }
      }
    }
  }

  // MARK: Prompt Cache

  private func cacheSection(_ inspection: ContextInspection) -> some View {
    let rate = min(max(inspection.overallCacheHitRate, 0), 1)
    let percent = Int((rate * 100).rounded())
    let pillStyle = cacheRateStyle(rate)
    let recentTurns = Array(inspection.turns.suffix(18))
    let breakSummary = breakReasonCounts(in: inspection.turns)
    let activeTurn = selectedTurnIndex.flatMap { idx in recentTurns.first { $0.turnIndex == idx } }

    return VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        Text("Prompt Cache")
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.ink2)
        Spacer(minLength: 4)
        Tag(
          text: inspection.turns.isEmpty ? "暂无缓存数据" : "命中 \(percent)%",
          tone: inspection.turns.isEmpty ? Palette.ink3 : pillStyle.tone,
          ground: inspection.turns.isEmpty ? Palette.well : pillStyle.ground
        )
      }

      if !recentTurns.isEmpty {
        HStack(alignment: .bottom, spacing: 3) {
          ForEach(recentTurns, id: \.entryId) { turn in
            turnBar(turn, selected: selectedTurnIndex == turn.turnIndex)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 6)
        .padding(.vertical, 6)
        .background(Palette.well, in: .rect(cornerRadius: 7))

        if let activeTurn {
          turnDetailLine(activeTurn)
        } else if !breakSummary.isEmpty {
          HStack(spacing: 5) {
            ForEach(breakSummary, id: \.reason) { item in
              let label = breakReasonLabel(item.reason)
              let text = item.count > 1 ? "\(label) ×\(item.count)" : label
              Tag(text: text, tone: Palette.roseInk, ground: Palette.roseSoft)
            }
          }
        }
      }
    }
  }

  private func turnBar(_ turn: TurnCacheMetric, selected: Bool) -> some View {
    let clamped = min(max(turn.hitRate, 0), 1)
    let barHeight = max(3, CGFloat(clamped) * 16)
    let barColor: Color = turn.cacheBroke
      ? Palette.rose
      : clamped >= 0.7 ? Palette.moss : Palette.wisteria

    return Button {
      selectedTurnIndex = selected ? nil : turn.turnIndex
    } label: {
      VStack(spacing: 2) {
        RoundedRectangle(cornerRadius: 1.5)
          .fill(barColor.opacity(selected ? 1 : 0.82))
          .frame(width: 6, height: barHeight)
        Circle()
          .fill(turn.cacheBroke ? Palette.rose : (selected ? Palette.ink3 : Palette.line))
          .frame(width: 3, height: 3)
      }
      .frame(width: 8, height: 22, alignment: .bottom)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovering in
      if hovering {
        selectedTurnIndex = turn.turnIndex
      } else if selectedTurnIndex == turn.turnIndex {
        selectedTurnIndex = nil
      }
    }
    .help(turnTooltip(turn))
  }

  private func turnDetailLine(_ turn: TurnCacheMetric) -> some View {
    let pct = Int((min(max(turn.hitRate, 0), 1) * 100).rounded())
    let reason = turn.breakReason.map(breakReasonLabel)
    let shortModel = turn.model.split(separator: "/").last.map(String.init)
    return VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 5) {
        Text("第 \(turn.turnIndex + 1) 轮 · 命中 \(pct)%")
          .font(.system(size: Metrics.meta).monospacedDigit())
          .foregroundStyle(Palette.ink2)
        if let reason {
          Tag(text: reason, tone: Palette.roseInk, ground: Palette.roseSoft)
        }
        Spacer(minLength: 0)
      }
      HStack(spacing: 6) {
        if let shortModel, !shortModel.isEmpty {
          Text(shortModel)
            .font(Typeface.mono(Metrics.meta))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
        }
        Text("读回 \(compact(turn.cacheReadTokens)) · 输入 \(compact(turn.inputTokens))")
          .font(.system(size: Metrics.meta).monospacedDigit())
          .foregroundStyle(Palette.ink4)
      }
    }
  }

  private func turnTooltip(_ turn: TurnCacheMetric) -> String {
    let pct = Int((min(max(turn.hitRate, 0), 1) * 100).rounded())
    var parts = ["第 \(turn.turnIndex + 1) 轮", "命中 \(pct)%"]
    if turn.cacheReadTokens > 0 { parts.append("读回 \(compact(turn.cacheReadTokens))") }
    if let reason = turn.breakReason { parts.append("缓存失效：\(breakReasonLabel(reason))") }
    return parts.joined(separator: " · ")
  }

  private func cacheRateStyle(_ rate: Double) -> (tone: Color, ground: Color) {
    if rate >= 0.7 { return (Palette.moss, Palette.well) }
    if rate >= 0.35 { return (Palette.wisteriaInk, Palette.wisteriaSoft) }
    return (Palette.roseInk, Palette.roseSoft)
  }

  private func breakReasonCounts(in turns: [TurnCacheMetric]) -> [(reason: CacheBreakReason, count: Int)] {
    var counts: [CacheBreakReason: Int] = [:]
    var order: [CacheBreakReason] = []
    for turn in turns where turn.cacheBroke {
      guard let reason = turn.breakReason else { continue }
      if counts[reason] == nil { order.append(reason) }
      counts[reason, default: 0] += 1
    }
    return order.compactMap { reason in counts[reason].map { (reason, $0) } }
  }

  private func breakReasonLabel(_ reason: CacheBreakReason) -> String {
    switch reason {
    case .modelSwitch: "切换模型"
    case .compaction: "触发压缩"
    case .prefixDrift: "前缀漂移"
    case .coldStart: "冷启动"
    }
  }

  // MARK: Heaviest Tool Outputs

  private func topToolOutputsSection(_ outputs: [TopToolOutput]) -> some View {
    let visible = showAllTools ? outputs : Array(outputs.prefix(3))
    let hiddenCount = max(0, outputs.count - visible.count)

    return VStack(alignment: .leading, spacing: 5) {
      HStack(alignment: .firstTextBaseline) {
        Text("最重工具输出")
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.ink2)
        Spacer(minLength: 4)
        if outputs.count > 3 {
          Button(showAllTools ? "收起" : "其余 \(hiddenCount) 项") {
            withAnimation(Motion.leave) { showAllTools.toggle() }
          }
          .buttonStyle(.plain)
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.wisteriaInk)
        }
      }

      VStack(alignment: .leading, spacing: 4) {
        ForEach(visible, id: \.entryId) { output in
          let singleLine = output.preview
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
          VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
              Text(output.toolName)
                .font(Typeface.mono(Metrics.meta, weight: .medium))
                .foregroundStyle(Palette.codeInk)
                .lineLimit(1)
              Spacer(minLength: 4)
              Text(compact(output.estimatedTokens))
                .font(.system(size: Metrics.meta).monospacedDigit())
                .foregroundStyle(Palette.ink2)
            }
            if !singleLine.isEmpty {
              Text(singleLine)
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink3)
                .lineLimit(1)
                .truncationMode(.tail)
            }
          }
          .padding(.horizontal, 7)
          .padding(.vertical, 5)
          .background(Palette.well, in: .rect(cornerRadius: 6))
        }
      }
    }
  }

  // MARK: Diagnostics

  private func diagnosticsSection(_ diagnostics: [ObservabilityDiagnostic]) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      ForEach(Array(diagnostics.enumerated()), id: \.offset) { _, diagnostic in
        let isWarn = diagnostic.level == .warn
        HStack(alignment: .top, spacing: 6) {
          Image(systemName: isWarn ? "exclamationmark.triangle" : "info.circle")
            .font(Typeface.ui(Metrics.meta, weight: .medium))
            .foregroundStyle(isWarn ? Palette.roseInk : Palette.fog)
            .padding(.top, 1)
          Text(diagnostic.message)
            .font(.system(size: Metrics.meta))
            .foregroundStyle(isWarn ? Palette.roseInk : Palette.ink2)
            .lineSpacing(2)
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .background(isWarn ? Palette.roseSoft : Palette.well, in: .rect(cornerRadius: 7))
        .overlay(
          RoundedRectangle(cornerRadius: 7)
            .strokeBorder(isWarn ? Palette.rose.opacity(0.28) : Palette.line, lineWidth: 0.5)
        )
      }
    }
  }
}
