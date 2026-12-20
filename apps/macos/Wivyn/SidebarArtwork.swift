import AppKit
import SwiftUI
import WivynKit

/// A project section header in the sidebar: seal monogram, italic project name, disclosure chevron,
/// collapsed work/count status, and hover-revealed actions for adding threads or managing the project.
struct ProjectHeaderRow: View {
  let project: SidebarProject
  let count: Int
  let expanded: Bool
  var hasWorking: Bool = false
  var hasFinished: Bool = false
  let onToggle: () -> Void
  @Environment(Session.self) private var session
  @State private var hovered = false
  private enum Control { case disclosure, menu, create }
  @FocusState private var focus: Control?

  private var name: String { URL(filePath: project.cwd).lastPathComponent }

  var body: some View {
    HStack(spacing: 6) {
      Button(action: onToggle) {
        HStack(spacing: 7) {
          Seal(name: name)
          Text(name)
            .font(Typeface.italic(13.5))
            .tracking(0.2)
            .foregroundStyle(Palette.ink)
            .lineLimit(1)

          Image(systemName: "chevron.right")
            .font(Typeface.icon(Metrics.sidebarChevron, weight: .semibold))
            .foregroundStyle(Palette.ink4)
            .rotationEffect(.degrees(expanded ? 90 : 0))
            .opacity(!expanded || hovered || focus != nil ? 1 : 0)

          Spacer(minLength: 4)

          if !expanded && !(hovered || focus != nil) {
            HStack(spacing: 2) {
              if hasWorking || hasFinished {
                SidebarWorkIndicator(open: !hasWorking)
              }
              if count > 0 {
                Text("\(count)")
                  .font(Typeface.italic(Metrics.ui))
                  .foregroundStyle(Palette.ink4)
                  .padding(.trailing, 4)
              }
            }
          }
        }
        .frame(maxHeight: .infinity)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .focused($focus, equals: .disclosure)
      .accessibilityIdentifier("sidebar.project.\(name)")
      .accessibilityLabel(name)
      .accessibilityValue(expanded ? "已展开" : "已收起")
      .scrollSafeHelp(project.cwd)

      if hovered || focus != nil {
        HStack(spacing: 2) {
          Menu { menu } label: {
            Image(systemName: "ellipsis")
              .font(Typeface.icon(Metrics.meta, weight: .medium))
              .foregroundStyle(Palette.ink3)
              .frame(width: Metrics.sidebarAccessory, height: Metrics.sidebarAccessory)
              .contentShape(.rect)
          }
          .menuStyle(.button)
          .buttonStyle(.plain)
          .menuIndicator(.hidden)
          .fixedSize()
          .focused($focus, equals: .menu)
          .accessibilityLabel("\(name) 的更多操作")

          Button {
            session.expandedProjects.insert(project.cwd)
            session.newConversation(cwd: project.cwd)
          } label: {
            Image(systemName: "plus")
              .font(Typeface.icon(Metrics.meta, weight: .medium))
              .foregroundStyle(Palette.ink3)
              .frame(width: Metrics.sidebarAccessory, height: Metrics.sidebarAccessory)
              .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .focused($focus, equals: .create)
          .scrollSafeHelp("在 \(name) 中新建对话")
          .accessibilityLabel("在 \(name) 中新建对话")
        }
        .transition(.opacity)
      }
    }
    .padding(.leading, 6)
    .padding(.trailing, 4)
    .frame(height: Metrics.sidebarRow)
    .modifier(Haze(radius: 7, active: true, instant: true, onHoverChange: { hovered = $0 }))
    .animation(Motion.hoverIn, value: hovered)
    .contentShape(.rect)
    .contextMenu { menu }
  }

  private var menu: some View {
    Group {
      Button("界面词汇图（Feature Map）", systemImage: "map") { session.openFeatureMap(cwd: project.cwd) }
      Button(project.pinned ? "取消置顶" : "置顶", systemImage: project.pinned ? "pin.slash" : "pin") {
        session.updateProject(.pin(.init(cwd: project.cwd, pinned: !project.pinned)))
      }
      Button("在访达中显示", systemImage: "folder") {
        NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: project.cwd)])
      }
      Divider()
      Button("添加项目…", systemImage: "plus") { pickProject(session) }
      Button("移除项目", systemImage: "xmark") { session.updateProject(.remove(.init(cwd: project.cwd))) }
        .scrollSafeHelp("只移除侧边栏入口，保留文件夹和对话")
    }
  }
}

struct Seal: View {
  let name: String
  var body: some View {
    let hue = Palette.seal(name)
    // A seal pressed lightly: the initial in the italic voice inside a hairline frame, the ink barely on the paper.
    Initial(letter: String(name.prefix(1).uppercased()), font: Typeface.italicFont(11.5))
      .fill(hue)
      .frame(width: 18, height: 18)
      .background(hue.opacity(0.1), in: .rect(cornerRadius: 5))
      .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(hue.opacity(0.55), lineWidth: 0.75))
      .accessibilityHidden(true)
  }
}

/// A letter drawn from its glyph's outline and centred on its ink. Set as text it is centred on its advance, and an
/// italic letter leans out past that to the right, so it would sit visibly off the middle of its seal.
private struct Initial: Shape {
  private let outline: Path

  @MainActor private static var outlineCache: [String: Path] = [:]

  @MainActor init(letter: String, font: NSFont) {
    let key = "\(letter)|\(font.fontName)|\(Int((font.pointSize * 2).rounded()))"
    if let cached = Self.outlineCache[key] {
      self.outline = cached
      return
    }
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: letter, attributes: [.font: font]))
    let glyphs = CGMutablePath()
    for run in CTLineGetGlyphRuns(line) as? [CTRun] ?? [] {
      guard let rawFont = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName],
            CFGetTypeID(rawFont as CFTypeRef) == CTFontGetTypeID()
      else { continue }
      let runFont = unsafeBitCast(rawFont as CFTypeRef, to: CTFont.self)
      let count = CTRunGetGlyphCount(run)
      var ids = [CGGlyph](repeating: 0, count: count)
      var positions = [CGPoint](repeating: .zero, count: count)
      CTRunGetGlyphs(run, CFRange(location: 0, length: count), &ids)
      CTRunGetPositions(run, CFRange(location: 0, length: count), &positions)
      for (glyph, position) in zip(ids, positions) {
        if let path = CTFontCreatePathForGlyph(runFont, glyph, nil) {
          glyphs.addPath(path, transform: CGAffineTransform(translationX: position.x, y: position.y))
        }
      }
    }
    let flipped = Path(glyphs).applying(CGAffineTransform(scaleX: 1, y: -1))
    let ink = flipped.boundingRect
    let centered = flipped.applying(CGAffineTransform(translationX: -ink.midX, y: -ink.midY))
    if Self.outlineCache.count >= 128 { Self.outlineCache.removeAll(keepingCapacity: true) }
    Self.outlineCache[key] = centered
    self.outline = centered
  }

  func path(in rect: CGRect) -> Path { outline.applying(CGAffineTransform(translationX: rect.midX, y: rect.midY)) }
}

@MainActor enum RelativeTime {
  private static var cachedDay: Int?
  private static var cache: [String: String] = [:]

  static func short(_ iso: String) -> String {
    let calendar = Calendar.current
    let day = calendar.ordinality(of: .day, in: .era, for: Date()) ?? 0
    if cachedDay != day {
      cachedDay = day
      cache.removeAll(keepingCapacity: true)
    }
    if let hit = cache[iso] { return hit }
    guard let date = try? Date(iso, strategy: .iso8601) else {
      cache[iso] = ""
      return ""
    }
    let formatted: String
    if calendar.isDateInToday(date) {
      formatted = date.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute())
    } else if calendar.isDateInYesterday(date) {
      formatted = "昨天"
    } else {
      formatted = date.formatted(.dateTime.month(.defaultDigits).day())
    }
    if cache.count >= 512 { cache.removeAll(keepingCapacity: true) }
    cache[iso] = formatted
    return formatted
  }
}
