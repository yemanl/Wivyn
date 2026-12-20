import AppKit
import SwiftUI
import UniformTypeIdentifiers
import WebKit

// MARK: - Full-Window Interactive Panoramic Inspector

/// Native floating inspector window for exploring large or complex Mermaid diagrams at full fidelity:
/// infinite crisp vector zoom (25%–500%), cursor-anchored pinch/wheel zoom, smooth drag panning,
/// one-click fit/100% toggle, and SVG / Retina PNG export.
@MainActor final class DiagramInspector: NSObject, NSWindowDelegate {
  static let shared = DiagramInspector()

  private var panel: DiagramInspectorPanel?

  func open(source: String, diagramType: String? = nil) {
    panel?.close()

    // Render at natural topology without narrow column reflow so wide architecture charts breathe freely.
    let outcome = PeleRenderer.shared.render(
      source,
      maxWidth: nil,
      fontSize: 14,
      autoDirection: false
    )
    guard case .success(let diagram) = outcome else { return }

    let title = "\(PeleRenderer.displayLabel(for: diagram.diagramType ?? diagramType)) · 全景检视"
    let view = DiagramInspectorContent(diagram: diagram, title: title) { [weak self] in
      self?.panel?.close()
    }
    let host = NSHostingView(rootView: view)

    let screenFrame = (NSApp.keyWindow?.screen ?? NSScreen.main)?.visibleFrame
      ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    let defaultSize = NSSize(
      width: min(1240, max(760, screenFrame.width * 0.84)),
      height: min(860, max(540, screenFrame.height * 0.82))
    )

    let window = DiagramInspectorPanel(
      contentRect: NSRect(origin: .zero, size: defaultSize),
      styleMask: [.titled, .closable, .resizable, .miniaturizable, .fullSizeContentView],
      backing: .buffered,
      defer: false
    )
    window.title = title
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.isMovableByWindowBackground = false
    window.isReleasedWhenClosed = false
    window.minSize = NSSize(width: 600, height: 420)
    window.backgroundColor = NSColor(Palette.canvas)
    window.contentView = host
    window.delegate = self
    window.center()
    window.makeKeyAndOrderFront(nil)
    panel = window
  }

  func windowWillClose(_ notification: Notification) {
    if (notification.object as? NSWindow) === panel {
      panel = nil
    }
  }
}

private final class DiagramInspectorPanel: NSPanel {
  override func cancelOperation(_ sender: Any?) {
    close()
  }
}

@MainActor @Observable private final class InspectorController {
  var zoomPercent: Int = 100
  weak var webView: WKWebView?

  func zoomIn() {
    webView?.evaluateJavaScript("window.__wivynCanvas && window.__wivynCanvas.stepZoom(1.25);", completionHandler: nil)
  }

  func zoomOut() {
    webView?.evaluateJavaScript("window.__wivynCanvas && window.__wivynCanvas.stepZoom(0.8);", completionHandler: nil)
  }

  func resetOneToOne() {
    webView?.evaluateJavaScript("window.__wivynCanvas && window.__wivynCanvas.setScale(1.0);", completionHandler: nil)
  }

  func fitToWindow() {
    webView?.evaluateJavaScript("window.__wivynCanvas && window.__wivynCanvas.fit();", completionHandler: nil)
  }

  func exportSVG(diagram: PeleDiagram, dark: Bool) {
    let panel = NSSavePanel()
    panel.allowedContentTypes = [.svg]
    panel.nameFieldStringValue = "\(PeleRenderer.displayLabel(for: diagram.diagramType).lowercased().replacingOccurrences(of: " ", with: "-")).svg"
    panel.begin { response in
      guard response == .OK, let url = panel.url else { return }
      let css = PeleThemeCSS.cssVariables(dark: dark)
      let themedSvg: String
      if let idx = diagram.svg.firstIndex(of: ">") {
        let insertIdx = diagram.svg.index(after: idx)
        var copy = diagram.svg
        copy.insert(contentsOf: "<style>\(css)</style>", at: insertIdx)
        themedSvg = copy
      } else {
        themedSvg = diagram.svg
      }
      try? themedSvg.write(to: url, atomically: true, encoding: .utf8)
    }
  }

  func exportPNG(diagram: PeleDiagram) {
    guard let webView else { return }
    let panel = NSSavePanel()
    panel.allowedContentTypes = [.png]
    panel.nameFieldStringValue = "\(PeleRenderer.displayLabel(for: diagram.diagramType).lowercased().replacingOccurrences(of: " ", with: "-")).png"
    panel.begin { [weak webView] response in
      guard response == .OK, let url = panel.url, let webView else { return }
      let config = WKSnapshotConfiguration()
      config.afterScreenUpdates = true
      webView.takeSnapshot(with: config) { image, _ in
        guard let image,
              let tiff = image.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:])
        else { return }
        try? png.write(to: url)
      }
    }
  }
}

private struct DiagramInspectorContent: View {
  let diagram: PeleDiagram
  let title: String
  let onClose: () -> Void

  @Environment(\.colorScheme) private var colorScheme
  @State private var controller = InspectorController()
  @State private var copied = false

  var body: some View {
    ZStack(alignment: .bottom) {
      Palette.canvas.ignoresSafeArea()

      PanoramicDiagramWebView(
        diagram: diagram,
        dark: colorScheme == .dark,
        controller: controller
      )
      .ignoresSafeArea()

      // Top-left quiet title pill (clear of macOS traffic lights)
      VStack {
        HStack {
          HStack(spacing: 7) {
            Circle()
              .fill(Palette.wisteria)
              .frame(width: 6, height: 6)
            Text(PeleRenderer.displayLabel(for: diagram.diagramType))
              .font(.system(size: Metrics.label, weight: .medium))
              .foregroundStyle(Palette.ink)
            Text("\(Int(diagram.width.rounded())) × \(Int(diagram.height.rounded()))")
              .font(.system(size: Metrics.meta).monospacedDigit())
              .foregroundStyle(Palette.ink4)
          }
          .padding(.horizontal, 11)
          .padding(.vertical, 6)
          .background(Palette.paper.opacity(0.90), in: Capsule())
          .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 0.5))
          .shadow(color: Palette.shadow.opacity(0.08), radius: 8, y: 2)
          .padding(.leading, 82)
          .padding(.top, 12)

          Spacer()
        }
        Spacer()
      }
      .allowsHitTesting(false)

      // Bottom floating precision toolbar capsule
      HStack(spacing: 6) {
        toolbarButton(icon: "minus", help: "缩小 (⌘-)") { controller.zoomOut() }
          .keyboardShortcut("-", modifiers: .command)

        Button {
          controller.resetOneToOne()
        } label: {
          Text("\(controller.zoomPercent)%")
            .font(.system(size: Metrics.label, weight: .medium).monospacedDigit())
            .foregroundStyle(Palette.ink)
            .frame(minWidth: 46, minHeight: 24)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help("重置为 100% 原始尺寸 (⌘1)")
        .keyboardShortcut("1", modifiers: .command)

        toolbarButton(icon: "plus", help: "放大 (⌘+)") { controller.zoomIn() }
          .keyboardShortcut("+", modifiers: .command)

        toolbarDivider

        toolbarLabelButton(title: "适配全景", icon: "arrow.up.left.and.arrow.down.right") {
          controller.fitToWindow()
        }
        .keyboardShortcut("0", modifiers: .command)

        toolbarDivider

        toolbarLabelButton(title: copied ? "已复制" : "源码", icon: copied ? "checkmark" : "doc.on.doc") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(diagram.source, forType: .string)
          copied = true
          Task {
            try? await Task.sleep(for: .seconds(1.4))
            copied = false
          }
        }

        toolbarLabelButton(title: "SVG", icon: "square.and.arrow.down") {
          controller.exportSVG(diagram: diagram, dark: colorScheme == .dark)
        }

        toolbarLabelButton(title: "PNG", icon: "photo") {
          controller.exportPNG(diagram: diagram)
        }

        toolbarDivider

        toolbarLabelButton(title: "关闭", icon: "xmark") {
          onClose()
        }
        .keyboardShortcut(.cancelAction)
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 6)
      .background(Palette.paper.opacity(0.94), in: Capsule())
      .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 0.5))
      .shadow(color: Palette.shadow.opacity(0.14), radius: 14, y: 4)
      .padding(.bottom, 18)
    }
  }

  private var toolbarDivider: some View {
    Rectangle()
      .fill(Palette.line)
      .frame(width: 0.5, height: 15)
      .padding(.horizontal, 2)
  }

  private func toolbarButton(icon: String, help: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      WivynIcon(WivynIconMapper.lineName(for: icon), size: 13.5, color: Palette.ink2, background: Palette.surface)
        .frame(width: 24, height: 24)
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .help(help)
  }

  private func toolbarLabelButton(title: String, icon: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack(spacing: 4) {
        WivynIcon(WivynIconMapper.lineName(for: icon), size: 12.5, color: Palette.ink2, background: Palette.surface)
        Text(title)
          .font(.system(size: Metrics.meta, weight: .medium))
      }
      .foregroundStyle(Palette.ink2)
      .padding(.horizontal, 8)
      .frame(height: 24)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }
}

private struct PanoramicDiagramWebView: NSViewRepresentable {
  let diagram: PeleDiagram
  let dark: Bool
  let controller: InspectorController

  final class Coordinator: NSObject, WKScriptMessageHandler {
    var lastSvg = ""
    var lastDark = false
    weak var controller: InspectorController?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
      if message.name == "zoomChanged", let pct = message.body as? NSNumber {
        let value = pct.intValue
        Task { @MainActor [weak self] in
          self?.controller?.zoomPercent = value
        }
      }
    }
  }

  func makeCoordinator() -> Coordinator {
    let coord = Coordinator()
    coord.controller = controller
    return coord
  }

  func makeNSView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.suppressesIncrementalRendering = true
    config.userContentController.add(context.coordinator, name: "zoomChanged")
    let webView = WKWebView(frame: .zero, configuration: config)
    webView.setValue(false, forKey: "drawsBackground")
    webView.allowsMagnification = false
    controller.webView = webView
    return webView
  }

  func updateNSView(_ webView: WKWebView, context: Context) {
    let coord = context.coordinator
    coord.controller = controller
    controller.webView = webView

    if coord.lastSvg != diagram.svg {
      coord.lastSvg = diagram.svg
      coord.lastDark = dark
      let html = buildPanoramicHTML(
        svg: diagram.svg,
        width: diagram.width,
        height: diagram.height,
        dark: dark,
        themeCSS: PeleThemeCSS.cssVariables(dark: dark)
      )
      webView.loadHTMLString(html, baseURL: nil)
    } else if coord.lastDark != dark {
      coord.lastDark = dark
      let css = PeleThemeCSS.cssVariables(dark: dark)
      let escaped = css
        .replacingOccurrences(of: "\\", with: "\\\\")
        .replacingOccurrences(of: "`", with: "\\`")
      let dotColor = dark ? "rgba(180,170,210,0.09)" : "rgba(110,95,150,0.10)"
      webView.evaluateJavaScript("""
        document.getElementById('wivyn-theme').textContent = `\(escaped)`;
        document.body.style.setProperty('--grid-dot', '\(dotColor)');
      """, completionHandler: nil)
    }
  }

  private func buildPanoramicHTML(
    svg: String,
    width: CGFloat,
    height: CGFloat,
    dark: Bool,
    themeCSS: String
  ) -> String {
    let dotColor = dark ? "rgba(180,170,210,0.09)" : "rgba(110,95,150,0.10)"
    return """
    <!doctype html>
    <html>
    <head>
    <meta charset="utf-8">
    <style id="wivyn-theme">\(themeCSS)</style>
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body {
        width: 100%;
        height: 100%;
        overflow: hidden;
        background-color: transparent;
        --grid-dot: \(dotColor);
        background-image: radial-gradient(circle, var(--grid-dot) 1px, transparent 1px);
        background-size: 22px 22px;
        user-select: none;
        cursor: grab;
        -webkit-font-smoothing: antialiased;
      }
      body.grabbing { cursor: grabbing; }
      #viewport {
        position: fixed;
        inset: 0;
        overflow: hidden;
      }
      #canvas {
        position: absolute;
        left: 0;
        top: 0;
        transform-origin: 0 0;
        will-change: transform;
      }
      #canvas > svg {
        display: block;
        width: \(String(format: "%.2f", width))px !important;
        height: \(String(format: "%.2f", height))px !important;
        max-width: none !important;
      }
    </style>
    </head>
    <body>
      <div id="viewport">
        <div id="canvas">\(svg)</div>
      </div>
      <script>
        (function() {
          var W = \(String(format: "%.2f", width));
          var H = \(String(format: "%.2f", height));
          var canvas = document.getElementById('canvas');
          var scale = 1, tx = 0, ty = 0;
          var MIN_S = 0.25, MAX_S = 5.0;

          function notify() {
            try {
              window.webkit.messageHandlers.zoomChanged.postMessage(Math.round(scale * 100));
            } catch (_) {}
          }

          function apply() {
            canvas.style.transform = 'translate3d(' + tx.toFixed(2) + 'px,' + ty.toFixed(2) + 'px,0) scale(' + scale.toFixed(4) + ')';
            notify();
          }

          function fit() {
            var vw = window.innerWidth;
            var vh = window.innerHeight;
            var padX = 88, padY = 128;
            var fitScale = Math.min((vw - padX) / W, (vh - padY) / H);
            scale = Math.max(MIN_S, Math.min(1.0, fitScale));
            tx = (vw - W * scale) / 2;
            ty = (vh - H * scale) / 2 - 10;
            apply();
          }

          function setScale(nextScale, anchorX, anchorY) {
            var clamped = Math.max(MIN_S, Math.min(MAX_S, nextScale));
            var ax = (typeof anchorX === 'number') ? anchorX : window.innerWidth / 2;
            var ay = (typeof anchorY === 'number') ? anchorY : window.innerHeight / 2;
            var ratio = clamped / scale;
            tx = ax - (ax - tx) * ratio;
            ty = ay - (ay - ty) * ratio;
            scale = clamped;
            apply();
          }

          function stepZoom(factor) {
            setScale(scale * factor);
          }

          // Mouse drag panning
          var dragging = false, lx = 0, ly = 0;
          window.addEventListener('mousedown', function(e) {
            if (e.button !== 0) return;
            dragging = true;
            lx = e.clientX;
            ly = e.clientY;
            document.body.classList.add('grabbing');
          });
          window.addEventListener('mousemove', function(e) {
            if (!dragging) return;
            tx += (e.clientX - lx);
            ty += (e.clientY - ly);
            lx = e.clientX;
            ly = e.clientY;
            apply();
          });
          window.addEventListener('mouseup', function() {
            dragging = false;
            document.body.classList.remove('grabbing');
          });

          // Trackpad pinch (ctrlKey wheel) & 2-finger pan
          window.addEventListener('wheel', function(e) {
            e.preventDefault();
            if (e.ctrlKey || e.metaKey) {
              var factor = Math.exp(-e.deltaY * 0.008);
              setScale(scale * factor, e.clientX, e.clientY);
            } else {
              tx -= e.deltaX;
              ty -= e.deltaY;
              apply();
            }
          }, { passive: false });

          // Double click toggles between fit-to-window and 100% centered on cursor
          window.addEventListener('dblclick', function(e) {
            if (Math.abs(scale - 1.0) > 0.05) {
              setScale(1.0, e.clientX, e.clientY);
            } else {
              fit();
            }
          });

          window.addEventListener('resize', function() {
            // Keep centered feel gently when resizing window
            apply();
          });

          window.__wivynCanvas = { fit: fit, setScale: setScale, stepZoom: stepZoom };
          fit();
        })();
      </script>
    </body>
    </html>
    """
  }
}
