import AppKit
import JavaScriptCore
import SwiftUI

/// Result of rendering a Mermaid diagram through the bundled `pele` engine.
struct PeleDiagram: Equatable {
  let svg: String
  let width: CGFloat
  let height: CGFloat
  let diagramType: String?
  let source: String
}

/// Structured syntax or semantic failure returned by Pele.
struct PeleRenderFailure: Equatable {
  let code: String
  let message: String
  let line: Int
  let column: Int
}

enum PeleRenderOutcome: Equatable {
  case success(PeleDiagram)
  case failure(PeleRenderFailure)
}

/// Offline Mermaid-to-SVG renderer backed by `obsidianmd/pele` (v1.13.0, MIT) running inside
/// macOS's native `JavaScriptCore` with `NSFont` text measurement for accurate CJK + Latin layout.
@MainActor final class PeleRenderer {
  static let shared = PeleRenderer()

  private var context: JSContext?
  private var loadFailed = false
  private var fontCache: [UInt64: NSFont] = [:]

  private struct CacheKey: Hashable {
    let source: String
    let maxWidthKey: Int
    let fontSizeKey: Int
    let autoDirection: Bool
  }

  private var cache: [CacheKey: PeleRenderOutcome] = [:]
  private let cacheLimit = 128

  private init() {}

  /// Renders Mermaid source synchronously into pure SVG.
  /// - Parameters:
  ///   - source: Raw Mermaid syntax (without markdown fences).
  ///   - maxWidth: Optional layout width constraint for responsive auto-direction in narrow columns.
  ///   - fontSize: Base label font size in points.
  ///   - autoDirection: Allows Pele to reflow wide flowcharts vertically when narrower than `maxWidth`.
  func render(
    _ source: String,
    maxWidth: CGFloat? = nil,
    fontSize: CGFloat = 13,
    autoDirection: Bool = true
  ) -> PeleRenderOutcome {
    let trimmed = source.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      return .failure(PeleRenderFailure(code: "empty", message: "图表源码为空", line: 0, column: 0))
    }

    let key = CacheKey(
      source: trimmed,
      maxWidthKey: maxWidth.map { Int($0.rounded()) } ?? 0,
      fontSizeKey: Int((fontSize * 10).rounded()),
      autoDirection: autoDirection
    )
    if let hit = cache[key] { return hit }

    guard let ctx = ensureContext() else {
      return .failure(PeleRenderFailure(code: "engine", message: "未能加载 Pele 图表引擎", line: 0, column: 0))
    }

    guard let renderFn = ctx.objectForKeyedSubscript("__wivynRenderPele") else {
      return .failure(PeleRenderFailure(code: "engine", message: "Pele 渲染入口不可用", line: 0, column: 0))
    }

    let maxWArg: Any = maxWidth.map { Double($0) } ?? NSNull()
    let args: [Any] = [trimmed, maxWArg, Double(fontSize), autoDirection]
    let outcome: PeleRenderOutcome

    if let result = renderFn.call(withArguments: args) {
      let ok = result.forProperty("ok")?.toBool() ?? false
      if ok {
        let svg = result.forProperty("svg")?.toString() ?? ""
        let width = CGFloat(result.forProperty("width")?.toDouble() ?? 0)
        let height = CGFloat(result.forProperty("height")?.toDouble() ?? 0)
        let typeVal = result.forProperty("type")
        let diagramType = (typeVal?.isNull == false && typeVal?.isUndefined == false) ? typeVal?.toString() : nil
        if !svg.isEmpty, width > 0, height > 0 {
          outcome = .success(PeleDiagram(
            svg: svg,
            width: width,
            height: height,
            diagramType: diagramType,
            source: trimmed
          ))
        } else {
          outcome = .failure(PeleRenderFailure(code: "empty-svg", message: "未能生成有效的矢量图", line: 0, column: 0))
        }
      } else {
        let code = result.forProperty("code")?.toString() ?? "syntax"
        let message = result.forProperty("message")?.toString() ?? "图表语法解析失败"
        let line = Int(result.forProperty("line")?.toInt32() ?? 0)
        let column = Int(result.forProperty("column")?.toInt32() ?? 0)
        outcome = .failure(PeleRenderFailure(code: code, message: message, line: line, column: column))
      }
    } else {
      outcome = .failure(PeleRenderFailure(code: "unknown", message: "图表渲染未返回结果", line: 0, column: 0))
    }

    if cache.count >= cacheLimit { cache.removeAll(keepingCapacity: true) }
    cache[key] = outcome
    return outcome
  }

  /// Human-friendly display label for a detected Mermaid diagram type.
  static func displayLabel(for diagramType: String?) -> String {
    guard let raw = diagramType?.lowercased(), !raw.isEmpty else { return "Mermaid" }
    switch raw {
    case "flowchart", "graph": return "Flowchart"
    case "sequence": return "Sequence"
    case "class": return "Class"
    case "state": return "State"
    case "er": return "ER Diagram"
    case "gantt": return "Gantt"
    case "pie": return "Pie Chart"
    case "mindmap": return "Mindmap"
    case "timeline": return "Timeline"
    case "gitgraph": return "Git Graph"
    case "quadrant": return "Quadrant"
    case "xychart": return "XY Chart"
    case "sankey": return "Sankey"
    case "architecture": return "Architecture"
    case "c4": return "C4"
    case "block": return "Block"
    case "kanban": return "Kanban"
    case "journey": return "Journey"
    case "requirement": return "Requirement"
    case "swimlane": return "Swimlane"
    default: return raw.prefix(1).uppercased() + raw.dropFirst()
    }
  }

  // MARK: - Private JavaScriptCore Bootstrap

  private func ensureContext() -> JSContext? {
    if let context { return context }
    if loadFailed { return nil }

    guard let url = Bundle.main.url(forResource: "pele.global", withExtension: "js"),
          let script = try? String(contentsOf: url, encoding: .utf8)
    else {
      loadFailed = true
      return nil
    }

    guard let ctx = JSContext() else {
      loadFailed = true
      return nil
    }

    ctx.exceptionHandler = { _, _ in }

    // Bridge native NSFont text width measurement so CJK (PingFang SC) and SF Pro labels fit tightly.
    let measureBlock: @convention(block) (String, Double, Int32) -> Double = { [weak self] text, size, style in
      guard let self else { return Double(text.count) * size * 0.6 }
      return self.measureTextWidth(text, size: CGFloat(size), styleFlags: style)
    }
    ctx.setObject(measureBlock, forKeyedSubscript: "__wivynMeasureWidth" as NSString)

    ctx.evaluateScript(script)

    // Install a clean JS wrapper that normalizes render output and catches PeleError without leaking exceptions.
    ctx.evaluateScript("""
      globalThis.__wivynRenderPele = function(source, maxWidth, fontSize, autoDirection) {
        try {
          var opts = {
            fontSize: fontSize || 13,
            fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif',
            fontFamilyMono: 'ui-monospace, "SF Mono", Menlo, monospace',
            responsive: false,
            padding: 16,
            autoDirection: Boolean(autoDirection),
            measurer: {
              width: function(text, size, style) {
                return globalThis.__wivynMeasureWidth(String(text || ''), Number(size || 13), Number(style || 0));
              }
            }
          };
          if (typeof maxWidth === 'number' && maxWidth > 0) {
            opts.maxWidth = maxWidth;
          }
          var res = globalThis.pele.render(source, opts);
          var detected = null;
          try {
            if (typeof globalThis.pele.detect === 'function') {
              detected = globalThis.pele.detect(source);
            }
          } catch (_) {}
          return {
            ok: true,
            svg: res.svg,
            width: res.width,
            height: res.height,
            type: res.type || detected || null
          };
        } catch (err) {
          return {
            ok: false,
            code: (err && err.code) ? String(err.code) : 'syntax',
            message: (err && err.message) ? String(err.message) : String(err),
            line: (err && typeof err.line === 'number') ? err.line : 0,
            column: (err && typeof err.column === 'number') ? err.column : 0
          };
        }
      };
    """)

    if ctx.objectForKeyedSubscript("pele")?.isUndefined != false {
      loadFailed = true
      return nil
    }

    context = ctx
    return ctx
  }

  /// Measures a single text run using native macOS system fonts matching WebKit's rendering.
  /// Pele style bitflags: 1 = bold, 2 = italic, 4 = monospace.
  private func measureTextWidth(_ text: String, size: CGFloat, styleFlags: Int32) -> Double {
    guard !text.isEmpty else { return 0 }
    let clampedSize = max(6, min(size, 96))
    let cacheKey = (UInt64((clampedSize * 10).rounded()) << 8) | UInt64(styleFlags & 0xFF)
    let font: NSFont
    if let cached = fontCache[cacheKey] {
      font = cached
    } else {
      let isBold = (styleFlags & 1) != 0
      let isItalic = (styleFlags & 2) != 0
      let isMono = (styleFlags & 4) != 0
      let weight: NSFont.Weight = isBold ? .semibold : .regular
      var base = isMono
        ? NSFont.monospacedSystemFont(ofSize: clampedSize, weight: weight)
        : NSFont.systemFont(ofSize: clampedSize, weight: weight)
      if isItalic {
        base = NSFontManager.shared.convert(base, toHaveTrait: .italicFontMask)
      }
      fontCache[cacheKey] = base
      font = base
    }
    let measured = (text as NSString).size(withAttributes: [.font: font]).width
    // Tiny 3% breathing margin compensates for WebKit kerning/subpixel differences so text never clips node borders.
    return Double(measured * 1.03)
  }
}

/// Generates `.pele` CSS variables directly from Wivyn's `Palette` tokens so diagrams live natively
/// inside Wisteria Mist (Light) and Lacquer Night (Dark) without harsh contrast or off-hue clutter.
@MainActor enum PeleThemeCSS {
  static func cssVariables(dark: Bool) -> String {
    let appearance = NSAppearance(named: dark ? .darkAqua : .aqua)

    func hex(_ color: Color) -> String {
      var resolved = NSColor(color)
      appearance?.performAsCurrentDrawingAppearance {
        resolved = NSColor(color).usingColorSpace(.sRGB) ?? NSColor(color)
      }
      let r = Int(round(max(0, min(1, resolved.redComponent)) * 255))
      let g = Int(round(max(0, min(1, resolved.greenComponent)) * 255))
      let b = Int(round(max(0, min(1, resolved.blueComponent)) * 255))
      return String(format: "#%02x%02x%02x", r, g, b)
    }

    // Harmonized low-chroma OKLCH series palette tuned for Wivyn's wisteria family.
    let series: [String] = dark
      ? ["#9b82d6", "#6ea8c9", "#6fb596", "#cfa467", "#cf7f8e", "#8795d1", "#b48bc7", "#99a68b"]
      : ["#7858c2", "#3e7fa6", "#3f8c6c", "#b57c33", "#b85568", "#5868b0", "#8f5ca8", "#6d8259"]

    let bg = hex(Palette.paper)
    let fg = hex(Palette.inkBody)
    let fgOnLight = "#211d2b"
    let fgOnDark = "#ddd8e8"
    let muted = hex(Palette.ink3)
    let line = hex(dark ? Palette.ink3 : Palette.ink2)
    let surface = hex(Palette.surface)
    let surfaceAlt = hex(Palette.well)
    let border = hex(Palette.line2)
    let accent = hex(Palette.wisteria)
    let critical = hex(Palette.rose)

    return """
    :root {
      --pele-bg: \(bg);
      --pele-fg: \(fg);
      --pele-fg-on-light: \(fgOnLight);
      --pele-fg-on-dark: \(fgOnDark);
      --pele-muted: \(muted);
      --pele-line: \(line);
      --pele-surface: \(surface);
      --pele-surface-alt: \(surfaceAlt);
      --pele-border: \(border);
      --pele-accent: \(accent);
      --pele-critical: \(critical);
      --pele-error: \(critical);
      --pele-font: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif;
      --pele-font-mono: ui-monospace, "SF Mono", Menlo, monospace;
      --pele-title-weight: 600;
      --pele-heading-weight: 600;
      --pele-bold-weight: 600;
      --pele-radius: 8px;
      --pele-series-1: \(series[0]);
      --pele-series-2: \(series[1]);
      --pele-series-3: \(series[2]);
      --pele-series-4: \(series[3]);
      --pele-series-5: \(series[4]);
      --pele-series-6: \(series[5]);
      --pele-series-7: \(series[6]);
      --pele-series-8: \(series[7]);
    }
    """
  }
}
