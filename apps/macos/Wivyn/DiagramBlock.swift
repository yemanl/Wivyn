import AppKit
import SwiftUI
import WebKit

/// Inline Mermaid diagram block powered by offline `pele` SVG rendering.
///
/// Layout philosophy:
/// - Small & medium diagrams render at crisp 1:1 (or gently down to 0.82x) with zero scrolling.
/// - Large architecture / wide sequence diagrams NEVER shrink into unreadable ant-sized text:
///   they keep a comfortable readable scale (>= 0.86x) inside a scrollable viewport capped in height,
///   with a persistent "展开全景" control and double-click launch into `DiagramInspector`.
struct DiagramBlock: View {
  let source: String
  let paintedSource: AttributedString
  @Binding var showSource: Bool
  var measuring: Bool = false
  var onLayoutChange: (() -> Void)? = nil

  @Environment(\.colorScheme) private var colorScheme
  @State private var hovered = false
  @State private var copied = false
  @State private var lastValid: PeleDiagram?

  private static let inlineColumnWidth: CGFloat = Metrics.column - 32
  private static let maxInlineHeight: CGFloat = 420
  private static let minInlineHeight: CGFloat = 112
  private static let minReadableScale: CGFloat = 0.82
  private static let overflowScaleFloor: CGFloat = 0.88

  private struct InlineMetrics {
    let displayScale: CGFloat
    let viewportHeight: CGFloat
    let contentWidth: CGFloat
    let contentHeight: CGFloat
    let overflows: Bool
  }

  private func computeMetrics(for diagram: PeleDiagram) -> InlineMetrics {
    let availableW = Self.inlineColumnWidth
    let fitScaleW = availableW / max(1, diagram.width)

    if diagram.width <= availableW && diagram.height <= Self.maxInlineHeight {
      // Fits comfortably at crisp 1:1.
      return InlineMetrics(
        displayScale: 1.0,
        viewportHeight: max(Self.minInlineHeight, ceil(diagram.height + 24)),
        contentWidth: diagram.width,
        contentHeight: diagram.height,
        overflows: false
      )
    }

    if fitScaleW >= Self.minReadableScale {
      let scaledH = diagram.height * min(1.0, fitScaleW)
      if scaledH <= Self.maxInlineHeight {
        // Gentle scale that keeps every label >= 10.6pt and fully visible without scrolling.
        let scale = min(1.0, fitScaleW)
        return InlineMetrics(
          displayScale: scale,
          viewportHeight: max(Self.minInlineHeight, ceil(scaledH + 24)),
          contentWidth: diagram.width * scale,
          contentHeight: scaledH,
          overflows: false
        )
      }
    }

    // Large diagram: protect legibility instead of crushing the whole chart into tiny unreadable labels.
    let scale = max(Self.overflowScaleFloor, min(1.0, fitScaleW))
    let contentW = ceil(diagram.width * scale)
    let contentH = ceil(diagram.height * scale)
    let viewportH = min(Self.maxInlineHeight, max(200, contentH + 28))
    return InlineMetrics(
      displayScale: scale,
      viewportHeight: viewportH,
      contentWidth: contentW,
      contentHeight: contentH,
      overflows: true
    )
  }

  var body: some View {
    let outcome = PeleRenderer.shared.render(
      source,
      maxWidth: Self.inlineColumnWidth,
      fontSize: 13,
      autoDirection: true
    )

    let activeDiagram: PeleDiagram? = switch outcome {
    case .success(let diagram): diagram
    case .failure: lastValid
    }

    let failure: PeleRenderFailure? = switch outcome {
    case .success: nil
    case .failure(let err): err
    }

    Group {
      if let diagram = activeDiagram, !showSource {
        let metrics = computeMetrics(for: diagram)
        diagramCard(diagram: diagram, metrics: metrics)
      } else {
        sourceCard(diagram: activeDiagram, failure: activeDiagram == nil ? failure : nil)
      }
    }
    .onAppear {
      if case .success(let diagram) = outcome, lastValid != diagram {
        lastValid = diagram
      }
    }
    .onChange(of: source) { _, _ in
      if case .success(let diagram) = PeleRenderer.shared.render(
        source,
        maxWidth: Self.inlineColumnWidth,
        fontSize: 13,
        autoDirection: true
      ) {
        if lastValid != diagram {
          lastValid = diagram
          onLayoutChange?()
        }
      }
    }
  }

  // MARK: - Diagram Card

  private func diagramCard(diagram: PeleDiagram, metrics: InlineMetrics) -> some View {
    VStack(spacing: 0) {
      // Quiet top header bar: type badge on the left, compact controls on the right.
      HStack(spacing: 8) {
        HStack(spacing: 6) {
          Circle()
            .fill(Palette.wisteria.opacity(0.85))
            .frame(width: 5.5, height: 5.5)
          Text(PeleRenderer.displayLabel(for: diagram.diagramType))
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.ink3)
          if metrics.overflows {
            Text("· 局部预览")
              .font(.system(size: Metrics.meta - 0.5))
              .foregroundStyle(Palette.ink4)
          }
        }

        Spacer(minLength: 8)

        HStack(spacing: 4) {
          headerIconButton(
            title: "源码",
            icon: "chevron.left.forwardslash.chevron.right",
            emphasized: false
          ) {
            showSource = true
          }
          .opacity(hovered ? 1 : 0)

          headerIconButton(
            title: copied ? "已复制" : "复制",
            icon: copied ? "checkmark" : "doc.on.doc",
            emphasized: false
          ) {
            copySource()
          }
          .opacity(hovered || copied ? 1 : 0)

          headerIconButton(
            title: metrics.overflows ? "展开全景" : "全景",
            icon: "arrow.up.left.and.arrow.down.right",
            emphasized: metrics.overflows
          ) {
            DiagramInspector.shared.open(source: source, diagramType: diagram.diagramType)
          }
          .help("在全景画布中无损缩放与拖拽查看（双击图表也可打开）")
          .opacity(hovered || metrics.overflows ? 1 : 0)
        }
        .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
      }
      .padding(.horizontal, 12)
      .frame(height: 30)

      Rectangle()
        .fill(Palette.lineSoft)
        .frame(height: 0.5)

      // Vector SVG viewport (lightweight spacer during offscreen TextKit height measurement)
      ZStack(alignment: .bottomTrailing) {
        if measuring {
          Color.clear
            .frame(maxWidth: .infinity)
            .frame(height: metrics.viewportHeight)
        } else {
          InlineDiagramWebView(
            svgMarkup: diagram.svg,
            displayScale: metrics.displayScale,
            contentWidth: metrics.contentWidth,
            contentHeight: metrics.contentHeight,
            overflows: metrics.overflows,
            dark: colorScheme == .dark,
            onDoubleClick: {
              DiagramInspector.shared.open(source: source, diagramType: diagram.diagramType)
            }
          )
          .frame(maxWidth: .infinity)
          .frame(height: metrics.viewportHeight)
        }

        // Soft edge fade when a large diagram overflows the inline column (zero label occlusion).
        if metrics.overflows {
          if metrics.contentHeight > metrics.viewportHeight - 16 {
            LinearGradient(
              colors: [.clear, Palette.well.opacity(0.82)],
              startPoint: .top,
              endPoint: .bottom
            )
            .frame(height: 24)
            .frame(maxWidth: .infinity)
            .allowsHitTesting(false)
          }
          if metrics.contentWidth > Self.inlineColumnWidth {
            HStack {
              Spacer(minLength: 0)
              LinearGradient(
                colors: [.clear, Palette.well.opacity(0.82)],
                startPoint: .leading,
                endPoint: .trailing
              )
              .frame(width: 22)
            }
            .frame(height: metrics.viewportHeight)
            .allowsHitTesting(false)
          }
        }
      }
    }
    .frame(maxWidth: .infinity)
    .background(Palette.well.opacity(0.45), in: .rect(cornerRadius: Metrics.smallRadius))
    .overlay(
      RoundedRectangle(cornerRadius: Metrics.smallRadius)
        .strokeBorder(Palette.line, lineWidth: 0.5)
    )
    .clipShape(RoundedRectangle(cornerRadius: Metrics.smallRadius))
    .onHover { hovered = $0 && !ScrollActivity.isScrolling }
  }

  // MARK: - Source Fallback / Toggle Card

  private func sourceCard(diagram: PeleDiagram?, failure: PeleRenderFailure?) -> some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        HStack(spacing: 6) {
          Circle()
            .fill(diagram != nil ? Palette.wisteria.opacity(0.85) : Palette.ink4)
            .frame(width: 5.5, height: 5.5)
          Text(diagram != nil ? "\(PeleRenderer.displayLabel(for: diagram?.diagramType)) · 源码" : "mermaid")
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.ink3)
        }
        Spacer(minLength: 8)
        HStack(spacing: 4) {
          if diagram != nil {
            headerIconButton(title: "查看图表", icon: "chart.bar.doc.horizontal", emphasized: true) {
              showSource = false
            }
          }
          headerIconButton(
            title: copied ? "已复制" : "复制",
            icon: copied ? "checkmark" : "doc.on.doc",
            emphasized: false
          ) {
            copySource()
          }
        }
      }
      .padding(.horizontal, 12)
      .frame(height: 30)

      Rectangle()
        .fill(Palette.lineSoft)
        .frame(height: 0.5)

      if let failure, failure.code != "empty" {
        HStack(spacing: 6) {
          Image(systemName: "info.circle")
            .font(Typeface.ui(Metrics.meta - 0.5))
            .foregroundStyle(Palette.ink3)
          Text(failureSummary(failure))
            .font(.system(size: Metrics.meta - 0.5))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
            .truncationMode(.tail)
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 5)
        .background(Palette.well.opacity(0.65))
      }

      SidewaysScroll {
        Text(paintedSource)
          .font(.system(size: Metrics.body - 1.5, design: .monospaced))
          .lineSpacing(4.5)
          .foregroundStyle(Palette.inkBody)
          .textSelection(.enabled)
          .fixedSize()
          .padding(.horizontal, 12)
          .padding(.vertical, 10)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.well, in: .rect(cornerRadius: Metrics.smallRadius))
    .overlay(
      RoundedRectangle(cornerRadius: Metrics.smallRadius)
        .strokeBorder(Palette.line, lineWidth: 0.5)
    )
    .clipShape(RoundedRectangle(cornerRadius: Metrics.smallRadius))
    .onHover { hovered = $0 && !ScrollActivity.isScrolling }
  }

  private func failureSummary(_ failure: PeleRenderFailure) -> String {
    if failure.line > 0 {
      return "第 \(failure.line) 行语法未完整或暂不支持：\(failure.message)"
    }
    return "暂以源码显示：\(failure.message)"
  }

  private func headerIconButton(
    title: String,
    icon: String,
    emphasized: Bool,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 3.5) {
        Image(systemName: icon)
          .font(Typeface.ui(Metrics.meta - 1.5, weight: .medium))
        Text(title)
          .font(.system(size: Metrics.meta - 0.5, weight: emphasized ? .medium : .regular))
      }
      .foregroundStyle(emphasized ? Palette.wisteriaInk : Palette.ink2)
      .padding(.horizontal, 7)
      .frame(height: 20)
      .background(
        emphasized ? Palette.wisteriaSoft : Palette.surface.opacity(0.85),
        in: .rect(cornerRadius: 5)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 5)
          .strokeBorder(emphasized ? Palette.wisteria.opacity(0.28) : Palette.lineSoft, lineWidth: 0.5)
      )
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }

  private func copySource() {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(source, forType: .string)
    copied = true
    Task {
      try? await Task.sleep(for: .seconds(1.4))
      copied = false
    }
  }
}

// MARK: - Inline Vector WebView

/// Custom WKWebView that forwards vertical scroll wheel events straight to the outer transcript `NSScrollView`
/// so inline diagrams never trap page scrolling, while still allowing smooth horizontal scroll / drag on large diagrams.
private final class PassthroughDiagramWebView: WKWebView {
  var allowsHorizontalPan = false
  var onDoubleClick: (() -> Void)?

  override func scrollWheel(with event: NSEvent) {
    let dx = abs(event.scrollingDeltaX)
    let dy = abs(event.scrollingDeltaY)
    if allowsHorizontalPan && dx > dy * 1.15 {
      super.scrollWheel(with: event)
      return
    }
    var ancestor = superview
    while let view = ancestor {
      if let scroll = view as? NSScrollView {
        scroll.scrollWheel(with: event)
        return
      }
      ancestor = view.superview
    }
    super.scrollWheel(with: event)
  }

  override func mouseDown(with event: NSEvent) {
    if event.clickCount == 2 {
      onDoubleClick?()
      return
    }
    super.mouseDown(with: event)
  }
}

private struct InlineDiagramWebView: NSViewRepresentable {
  let svgMarkup: String
  let displayScale: CGFloat
  let contentWidth: CGFloat
  let contentHeight: CGFloat
  let overflows: Bool
  let dark: Bool
  let onDoubleClick: () -> Void

  final class Coordinator {
    var lastSvg = ""
    var lastScale: CGFloat = 0
    var lastOverflows = false
    var lastDark = false
  }

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeNSView(context: Context) -> PassthroughDiagramWebView {
    let config = WKWebViewConfiguration()
    config.suppressesIncrementalRendering = true
    let webView = PassthroughDiagramWebView(frame: .zero, configuration: config)
    webView.setValue(false, forKey: "drawsBackground")
    webView.allowsMagnification = false
    webView.allowsHorizontalPan = overflows
    webView.onDoubleClick = onDoubleClick
    return webView
  }

  func updateNSView(_ webView: PassthroughDiagramWebView, context: Context) {
    webView.allowsHorizontalPan = overflows
    webView.onDoubleClick = onDoubleClick

    let coord = context.coordinator
    let geometryChanged = coord.lastSvg != svgMarkup
      || abs(coord.lastScale - displayScale) > 0.001
      || coord.lastOverflows != overflows

    if geometryChanged {
      coord.lastSvg = svgMarkup
      coord.lastScale = displayScale
      coord.lastOverflows = overflows
      coord.lastDark = dark
      let html = buildInlineHTML(
        svg: svgMarkup,
        scale: displayScale,
        width: contentWidth,
        height: contentHeight,
        overflows: overflows,
        themeCSS: PeleThemeCSS.cssVariables(dark: dark)
      )
      webView.loadHTMLString(html, baseURL: nil)
    } else if coord.lastDark != dark {
      // Theme switched: swap CSS variables in-place with zero reload flicker.
      coord.lastDark = dark
      let css = PeleThemeCSS.cssVariables(dark: dark)
      let escaped = css
        .replacingOccurrences(of: "\\", with: "\\\\")
        .replacingOccurrences(of: "`", with: "\\`")
      webView.evaluateJavaScript("document.getElementById('wivyn-theme').textContent = `\(escaped)`;", completionHandler: nil)
    }
  }

  private func buildInlineHTML(
    svg: String,
    scale: CGFloat,
    width: CGFloat,
    height: CGFloat,
    overflows: Bool,
    themeCSS: String
  ) -> String {
    let overflowX = overflows ? "auto" : "hidden"
    let align = overflows ? "flex-start" : "center"
    let cursor = overflows ? "grab" : "default"
    return """
    <!doctype html><html><head><meta charset="utf-8">
    <style id="wivyn-theme">\(themeCSS)</style>
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body { width: 100%; height: 100%; background: transparent; overflow-x: \(overflowX); overflow-y: hidden; -webkit-font-smoothing: antialiased; user-select: none; cursor: \(cursor); }
      body::-webkit-scrollbar { height: 6px; width: 6px; }
      body::-webkit-scrollbar-track { background: transparent; }
      body::-webkit-scrollbar-thumb { background: rgba(128, 120, 150, 0.28); border-radius: 99px; }
      #stage { min-width: 100%; min-height: 100%; display: flex; align-items: \(align); justify-content: \(align); padding: 12px 14px; }
      #box { width: \(String(format: "%.2f", width))px; height: \(String(format: "%.2f", height))px; flex: 0 0 auto; overflow: visible; }
      #box > svg { display: block; width: \(String(format: "%.2f", width))px !important; height: \(String(format: "%.2f", height))px !important; max-width: none !important; }
    </style></head>
    <body>
      <div id="stage"><div id="box">\(svg)</div></div>
      <script>
        (function() {
          if (!\(overflows ? "true" : "false")) return;
          var dragging = false, startX = 0, startScrollLeft = 0;
          window.addEventListener('mousedown', function(e) {
            if (e.button !== 0) return;
            dragging = true;
            startX = e.clientX;
            startScrollLeft = document.documentElement.scrollLeft || document.body.scrollLeft;
            document.body.style.cursor = 'grabbing';
          });
          window.addEventListener('mousemove', function(e) {
            if (!dragging) return;
            var dx = e.clientX - startX;
            window.scrollTo(startScrollLeft - dx, 0);
          });
          window.addEventListener('mouseup', function() {
            dragging = false;
            document.body.style.cursor = 'grab';
          });
        })();
      </script>
    </body>
    </html>
    """
  }
}
