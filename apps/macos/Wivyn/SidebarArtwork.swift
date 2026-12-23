import AppKit
import SwiftUI
import WivynKit

extension View {
  /// Restrained architectural wisteria focus border for keyboard-navigable sidebar controls.
  func sidebarFocusRing(_ active: Bool, radius: CGFloat = 7) -> some View {
    overlay {
      if active {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
          .strokeBorder(Palette.wisteria.opacity(0.68), lineWidth: 1.5)
          .allowsHitTesting(false)
      }
    }
  }
}

/// A project section header in the sidebar: seal monogram, italic project name, disclosure chevron,
/// pinned/selected cues, collapsed work/count status, and non-overlapping hover actions.
struct ProjectHeaderRow: View {
  let project: SidebarProject
  let displayName: String
  let accessibilityKey: String
  let count: Int
  let expanded: Bool
  var hasSelected: Bool = false
  var hasWorking: Bool = false
  var hasFinished: Bool = false
  let onToggle: () -> Void
  @Environment(Session.self) private var session
  @Environment(\.sidebarInteractive) private var sidebarInteractive
  @State private var hovered = false
  private enum Control { case disclosure, menu, create }
  @FocusState private var focus: Control?

  private var folderName: String { URL(filePath: project.cwd).lastPathComponent }
  private var collapsedSelected: Bool { !expanded && hasSelected }
  private var controlsVisible: Bool { hovered || focus != nil }

  var body: some View {
    HStack(spacing: 4) {
      Button(action: onToggle) {
        HStack(spacing: 6) {
          Seal(name: folderName)

          Text(displayName)
            .font(Typeface.italic(13.5))
            .tracking(0.2)
            .foregroundStyle(collapsedSelected ? Palette.wisteriaInk : Palette.ink)
            .lineLimit(1)
            .truncationMode(.tail)
            .layoutPriority(1)

          if project.pinned {
            WivynIcon(
              .pin,
              size: 10.5,
              color: collapsedSelected ? Palette.wisteria : Palette.petal,
              emphasized: true,
              background: collapsedSelected ? Palette.slip : Palette.canvas
            )
            .fixedSize()
            .accessibilityHidden(true)
          }

          WivynIcon(
            .chevronRight,
            size: 11,
            color: controlsVisible ? Palette.ink2 : Palette.ink4.opacity(expanded ? 0.62 : 0.9),
            background: collapsedSelected ? Palette.slip : Palette.canvas,
            active: hovered
          )
          .fixedSize()
          .rotationEffect(.degrees(expanded ? 90 : 0))
          .animation(Motion.reveal ?? Motion.leave, value: expanded)

          Spacer(minLength: 0)

          if !expanded && !controlsVisible && (hasWorking || hasFinished) {
            SidebarWorkIndicator(open: !hasWorking, baselineOffset: 0)
              .padding(.trailing, count > 0 ? 4 : 0)
          }
        }
        .frame(maxHeight: .infinity)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .focusable(sidebarInteractive)
      .focused($focus, equals: .disclosure)
      .focusEffectDisabled()
      .accessibilityIdentifier("sidebar.project.\(accessibilityKey)")
      .accessibilityLabel(displayName)
      .accessibilityValue(
        (expanded ? "已展开" : "已收起")
          + (project.pinned ? "，已置顶" : "")
          + (collapsedSelected ? "，包含当前对话" : "")
      )
      .scrollSafeHelp(project.cwd)

      if controlsVisible {
        HStack(spacing: 2) {
          Menu { menu } label: {
            Color.clear
              .frame(width: Metrics.sidebarAccessory, height: Metrics.sidebarAccessory)
              .contentShape(.rect)
          }
          .menuStyle(.button)
          .buttonStyle(.plain)
          .menuIndicator(.hidden)
          .fixedSize()
          .overlay {
            WivynIcon(.moreHorizontal, size: 13, color: Palette.ink3, background: Palette.canvas, active: hovered)
              .allowsHitTesting(false)
          }
          .sidebarFocusRing(focus == .menu, radius: 5)
          .focused($focus, equals: .menu)
          .focusEffectDisabled()
          .accessibilityLabel("\(displayName) 的更多操作")

          Button {
            withAnimation(Motion.reveal ?? Motion.leave) {
              session.expandedProjects.insert(project.cwd)
            }
            session.newConversation(cwd: project.cwd)
          } label: {
            WivynIcon(.plus, size: 13, color: Palette.ink3, background: Palette.canvas)
              .frame(width: Metrics.sidebarAccessory, height: Metrics.sidebarAccessory)
              .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .sidebarFocusRing(focus == .create, radius: 5)
          .focused($focus, equals: .create)
          .focusEffectDisabled()
          .scrollSafeHelp("在 \(displayName) 中新建对话")
          .accessibilityLabel("在 \(displayName) 中新建对话")
        }
        .transition(.opacity)
      }

      // Keep the collapsed count anchored at the rightmost edge inside an expand button so hovering
      // to click the count never swaps `+` underneath the cursor.
      if !expanded && count > 0 {
        Button(action: onToggle) {
          Text("\(count)")
            .font(Typeface.italic(Metrics.ui))
            .foregroundStyle(collapsedSelected ? Palette.wisteriaInk : Palette.ink4)
            .baselineOffset(0.5)
            .frame(minWidth: 16, alignment: .trailing)
            .padding(.trailing, 4)
            .frame(maxHeight: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .focusable(false)
        .accessibilityHidden(true)
      }
    }
    .padding(.leading, 6)
    .padding(.trailing, 4)
    .frame(height: Metrics.sidebarRow)
    .overlay(alignment: .leading) {
      if collapsedSelected {
        RoundedRectangle(cornerRadius: 1, style: .continuous)
          .fill(Palette.wisteria)
          .frame(width: 2, height: 12)
          .padding(.leading, 1)
          .allowsHitTesting(false)
      }
    }
    .modifier(Haze(radius: 7, active: !collapsedSelected && sidebarInteractive, instant: true, onHoverChange: { hovered = $0 }))
    .slipMark(collapsedSelected ? "project:\(project.cwd)" : nil)
    .sidebarFocusRing(focus == .disclosure, radius: 7)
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
      Button("移除项目（保留对话）", systemImage: "xmark") { session.updateProject(.remove(.init(cwd: project.cwd))) }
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
struct Initial: Shape {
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

/// Smoothly reveals and collapses a vertical list inside `NativeScrollView` without detaching rows
/// mid-collapse (eliminating 150ms empty chasms and stretched tree hairlines) and without triggering
/// `NSHostingView` coordinate-system tearing across `Shape`/`Text`/`WivynIcon`/`Haze` layers.
struct SidebarDisclosure<Content: View>: View {
  let isExpanded: Bool
  let estimatedHeight: CGFloat
  @ViewBuilder let content: () -> Content

  @State private var measuredHeight: CGFloat
  @State private var fraction: CGFloat
  @State private var mounted: Bool
  @State private var transitionTask: Task<Void, Never>?

  init(isExpanded: Bool, estimatedHeight: CGFloat, @ViewBuilder content: @escaping () -> Content) {
    self.isExpanded = isExpanded
    self.estimatedHeight = estimatedHeight
    self.content = content
    self._measuredHeight = State(initialValue: estimatedHeight)
    self._fraction = State(initialValue: isExpanded ? 1 : 0)
    self._mounted = State(initialValue: isExpanded)
  }

  var body: some View {
    Group {
      if mounted {
        content()
          .fixedSize(horizontal: false, vertical: true)
          .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { _, newHeight in
            if newHeight > 0.5 {
              measuredHeight = newHeight
            }
          }
          .opacity(Double(min(1, max(0, fraction))))
          .modifier(DisclosureClipHeight(fraction: fraction, fullHeight: max(measuredHeight, estimatedHeight)))
          .allowsHitTesting(isExpanded)
          .accessibilityHidden(!isExpanded)
      }
    }
    .onChange(of: isExpanded) { _, expanded in
      transitionTask?.cancel()
      transitionTask = nil
      if expanded {
        if Motion.reduce {
          mounted = true
          fraction = 1
        } else if !mounted {
          measuredHeight = max(measuredHeight, estimatedHeight)
          fraction = 0
          mounted = true
          transitionTask = Task { @MainActor in
            await Task.yield()
            guard !Task.isCancelled, isExpanded else { return }
            withAnimation(Motion.reveal ?? Motion.leave) {
              fraction = 1
            }
          }
        } else {
          withAnimation(Motion.reveal ?? Motion.leave) {
            fraction = 1
          }
        }
      } else {
        if Motion.reduce {
          fraction = 0
          mounted = false
        } else {
          withAnimation(Motion.reveal ?? Motion.leave) {
            fraction = 0
          }
          transitionTask = Task { @MainActor in
            let waitMs = Int((340 * Motion.slow).rounded())
            try? await Task.sleep(for: .milliseconds(max(60, waitMs)))
            guard !Task.isCancelled, !isExpanded else { return }
            mounted = false
          }
        }
      }
    }
    .onDisappear {
      transitionTask?.cancel()
      transitionTask = nil
    }
  }
}

private struct DisclosureClipHeight: ViewModifier, @MainActor Animatable {
  var fraction: CGFloat
  var fullHeight: CGFloat

  var animatableData: CGFloat {
    get { fraction }
    set { fraction = newValue }
  }

  func body(content: Content) -> some View {
    let clamped = min(1, max(0, fraction))
    let height: CGFloat? = (clamped >= 0.999 || fullHeight <= 0.5) ? nil : max(0, fullHeight * clamped)
    content
      .frame(height: height, alignment: .top)
      .clipped()
  }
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
