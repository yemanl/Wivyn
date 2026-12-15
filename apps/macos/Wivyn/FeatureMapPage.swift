import AppKit
import SwiftUI
import WivynKit

/// Native Feature Map surface: interactive Apple-style visual anatomy + shared UI vocabulary for the active project.
struct FeatureMapPage: View {
  @Environment(Session.self) private var session

  var body: some View {
    let store = session.featureMap
    VStack(spacing: 0) {
      FeatureMapHeader()
      Rectangle().fill(Palette.lineSoft).frame(height: 0.5)

      ZStack {
        if store.activeCwd == nil {
          FeatureMapNoProjectEmpty()
        } else if store.loading && store.result == nil {
          FeatureMapLoadingState()
        } else if let error = store.result?.error {
          FeatureMapErrorState(error: error, path: store.result?.path ?? "")
        } else if let doc = store.document, !doc.screens.isEmpty {
          FeatureMapWorkspace(document: doc)
        } else {
          FeatureMapMissingState(projectName: store.projectDisplayName)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .background { keyboardShortcuts }
    .onExitCommand {
      if !session.featureMap.drillUp() {
        session.back()
      }
    }
    .onAppear {
      if store.activeCwd == nil {
        store.load(cwd: session.activeProjectCwd)
      } else {
        store.load(cwd: store.activeCwd)
      }
    }
  }

  /// ⌘1…⌘9 jump across screens; ⌘R refreshes; ⌘+/⌘-/⌘0 control plate zoom.
  private var keyboardShortcuts: some View {
    let store = session.featureMap
    let screens = store.screens
    return Group {
      ForEach(Array(screens.prefix(9).enumerated()), id: \.element.id) { index, screen in
        Button(screen.name) { store.selectScreen(screen.id) }
          .keyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: .command)
          .opacity(0)
          .accessibilityHidden(true)
      }
      Button("刷新") { store.load(force: true) }
        .keyboardShortcut("r", modifiers: .command)
        .opacity(0)
        .accessibilityHidden(true)
      Button("放大") {
        withAnimation(Motion.spring(0.22) ?? Motion.leave) { store.adjustZoom(by: 0.25) }
      }
      .keyboardShortcut("=", modifiers: .command)
      .opacity(0)
      .accessibilityHidden(true)
      Button("缩小") {
        withAnimation(Motion.spring(0.22) ?? Motion.leave) { store.adjustZoom(by: -0.25) }
      }
      .keyboardShortcut("-", modifiers: .command)
      .opacity(0)
      .accessibilityHidden(true)
      Button("重置缩放") {
        withAnimation(Motion.spring(0.24) ?? Motion.leave) { store.resetViewport() }
      }
      .keyboardShortcut("0", modifiers: .command)
      .opacity(0)
      .accessibilityHidden(true)
    }
  }
}

// MARK: - Header

private struct FeatureMapHeader: View {
  @Environment(Session.self) private var session
  @State private var showDiagnostics = false

  var body: some View {
    @Bindable var store = session.featureMap
    let screens = store.screens

    HStack(spacing: 10) {
      Button {
        session.back()
      } label: {
        HStack(spacing: 5) {
          Image(systemName: "chevron.left").font(Typeface.icon(Metrics.meta, weight: .semibold))
          Text("对话").font(Typeface.name(Metrics.ui))
        }
        .foregroundStyle(Palette.ink2)
        .padding(.horizontal, 8)
        .frame(height: 26)
        .background(Palette.well, in: .rect(cornerRadius: 6))
        .contentShape(.rect)
      }
      .buttonStyle(Squish())
      .help("返回对话（Esc）")
      .accessibilityIdentifier("featureMap.back")

      if screens.count > 1 {
        let selection = Binding<String>(
          get: { store.activeScreen?.id ?? screens.first?.id ?? "" },
          set: { store.selectScreen($0) }
        )
        NativeScrollView(.horizontal, showsIndicators: false, tag: "feature-map-screens") {
          Choice(
            options: screens.map(\.id),
            selection: selection,
            identifier: { "featureMap.screen.\($0)" }
          ) { id in
            Text(screens.first(where: { $0.id == id })?.name ?? id)
          }
        }
      } else if let screen = store.activeScreen {
        HStack(spacing: 8) {
          Text(screen.name)
            .font(Typeface.name(Metrics.body, weight: .semibold))
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
          if let summary = screen.summary, !summary.isEmpty {
            Text(summary)
              .font(Typeface.ui(Metrics.label))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
          }
        }
      } else {
        Text(store.projectDisplayName)
          .font(Typeface.name(Metrics.body, weight: .semibold))
          .foregroundStyle(Palette.ink)
      }

      Spacer(minLength: 8)

      if store.document != nil {
        DiagnosticsStatusPill(showPopover: $showDiagnostics)

        HStack(spacing: 6) {
          Image(systemName: "magnifyingglass")
            .font(Typeface.icon(Metrics.meta))
            .foregroundStyle(Palette.ink4)
          TextField("搜索术语、符号或文件", text: $store.query)
            .textFieldStyle(.plain)
            .font(Typeface.ui(Metrics.ui))
            .foregroundStyle(Palette.ink)
            .frame(width: 164)
            .accessibilityIdentifier("featureMap.search")
          if !store.query.isEmpty {
            Button {
              store.query = ""
            } label: {
              Image(systemName: "xmark.circle.fill")
                .font(Typeface.icon(Metrics.meta))
                .foregroundStyle(Palette.ink4)
            }
            .buttonStyle(.plain)
            .help("清空搜索")
          }
        }
        .padding(.horizontal, 9)
        .frame(height: 26)
        .background(Palette.well, in: .rect(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Palette.line, lineWidth: 0.5))
      }

      HStack(spacing: 4) {
        Button {
          store.load(force: true)
        } label: {
          Image(systemName: "arrow.clockwise").font(Typeface.icon(Metrics.ui))
        }
        .buttonStyle(KeyButton())
        .help("重新读取 .wivyn/feature-map.json（⌘R）")

        Button {
          store.revealMapFile()
        } label: {
          Image(systemName: "folder").font(Typeface.icon(Metrics.ui))
        }
        .buttonStyle(KeyButton())
        .help("在访达中显示 .wivyn/feature-map.json")
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 9)
  }
}

private struct DiagnosticsStatusPill: View {
  @Environment(Session.self) private var session
  @Binding var showPopover: Bool

  var body: some View {
    let store = session.featureMap
    let issues = store.totalIssueCount

    if issues > 0 {
      Button {
        showPopover.toggle()
      } label: {
        HStack(spacing: 5) {
          Circle().fill(Palette.rose).frame(width: 6, height: 6)
          Text("\(issues) 处漂移")
            .font(Typeface.ui(Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.roseInk)
        }
        .padding(.horizontal, 8)
        .frame(height: 24)
        .background(Palette.roseSoft, in: .rect(cornerRadius: 6))
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("featureMap.diagnostics")
      .popover(isPresented: $showPopover, arrowEdge: .bottom) {
        DiagnosticsPopoverContent(close: { showPopover = false })
      }
    } else {
      HStack(spacing: 4) {
        Circle().fill(Palette.moss).frame(width: 5.5, height: 5.5)
        Text("已核验")
          .font(Typeface.ui(10.5))
          .foregroundStyle(Palette.ink4)
      }
      .padding(.horizontal, 7)
      .frame(height: 24)
      .help("所有源码路径、矢量蓝图与层级关系均已实时校验通过")
    }
  }
}

private struct DiagnosticsPopoverContent: View {
  @Environment(Session.self) private var session
  let close: () -> Void

  var body: some View {
    let store = session.featureMap
    let diag = store.result?.diagnostics

    VStack(alignment: .leading, spacing: 10) {
      Text("实时漂移校验")
        .font(Typeface.display(13))
        .foregroundStyle(Palette.ink)

      if let missingFiles = diag?.missingFiles, !missingFiles.isEmpty {
        issueGroup(title: "缺失源码文件（\(missingFiles.count)）", items: missingFiles)
      }
      if let missingAssets = diag?.missingAssets, !missingAssets.isEmpty {
        issueGroup(title: "缺失关联资产（\(missingAssets.count)）", items: missingAssets)
      }
      if let orphans = diag?.orphanParents, !orphans.isEmpty {
        issueGroup(title: "悬空父级引用（\(orphans.count)）", items: orphans)
      }

      Button {
        close()
        store.launchFeatureMapSkill(repairError: "存在 \(store.totalIssueCount) 处源码/蓝图/层级漂移")
      } label: {
        HStack(spacing: 5) {
          Image(systemName: "wand.and.stars").font(Typeface.icon(11))
          Text("通过 /feature-map 自动修复").font(Typeface.name(Metrics.label, weight: .semibold))
        }
        .foregroundStyle(Palette.thumb)
        .frame(maxWidth: .infinity)
        .frame(height: 28)
        .background(Palette.wisteria, in: .rect(cornerRadius: 6))
      }
      .buttonStyle(Squish())
    }
    .padding(14)
    .frame(width: 300)
    .background(Palette.surface)
  }

  private func issueGroup(title: String, items: [String]) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(title)
        .font(Typeface.label(10.5))
        .foregroundStyle(Palette.roseInk)
      ForEach(items.prefix(5), id: \.self) { item in
        Text(item)
          .font(Typeface.mono(10.5))
          .foregroundStyle(Palette.ink2)
          .lineLimit(1)
          .truncationMode(.middle)
      }
      if items.count > 5 {
        Text("另有 \(items.count - 5) 项…")
          .font(Typeface.ui(10))
          .foregroundStyle(Palette.ink4)
      }
    }
  }
}

// MARK: - Workspace Split (Canvas + Inspector)

private struct FeatureMapWorkspace: View {
  @Environment(Session.self) private var session
  let document: FeatureMapDocument

  var body: some View {
    if let screen = session.featureMap.activeScreen {
      HStack(spacing: 0) {
        FeatureMapCanvas(screen: screen)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
        Rectangle().fill(Palette.line).frame(width: 0.5)
        FeatureMapInspector(screen: screen)
          .frame(width: 324)
          .frame(maxHeight: .infinity)
      }
      .id(screen.id)
      .transition(.asymmetric(insertion: .mist(blur: 5, scale: 0.992), removal: .opacity.animation(Motion.leave)))
      .animation(Motion.spring(0.28) ?? Motion.leave, value: screen.id)
    }
  }
}

// MARK: - Empty, Loading & Error States

private struct FeatureMapLoadingState: View {
  var body: some View {
    VStack(spacing: 10) {
      Spinner()
      Text("正在读取 Feature Map…")
        .font(Typeface.ui(Metrics.ui))
        .foregroundStyle(Palette.ink3)
    }
  }
}

private struct FeatureMapNoProjectEmpty: View {
  var body: some View {
    VStack(spacing: 10) {
      Image(systemName: "map")
        .font(Typeface.icon(24, weight: .light))
        .foregroundStyle(Palette.ink4)
      Text("先选择一个项目")
        .font(Typeface.display(14))
        .foregroundStyle(Palette.ink)
      Text("Feature Map 随项目存放在 .wivyn/feature-map.json 中。\n在侧栏打开或绑定项目后，就能在这里查看整套 UI 解剖图鉴。")
        .font(Typeface.ui(Metrics.ui))
        .foregroundStyle(Palette.ink3)
        .multilineTextAlignment(.center)
        .lineSpacing(3)
        .frame(maxWidth: 340)
    }
    .padding(24)
  }
}

private struct FeatureMapMissingState: View {
  @Environment(Session.self) private var session
  let projectName: String

  var body: some View {
    VStack(spacing: 14) {
      Image(systemName: "map")
        .font(Typeface.icon(26, weight: .light))
        .foregroundStyle(Palette.wisteria)
        .frame(width: 48, height: 48)
        .background(Palette.wisteriaSoft, in: .rect(cornerRadius: Metrics.radius))

      VStack(spacing: 6) {
        Text("\(projectName) 还没有 Feature Map")
          .font(Typeface.display(15))
          .foregroundStyle(Palette.ink)
        Text("以硬件解剖图的精细度给前端每个区域与子控件建档——\n纯矢量蓝图带引线标注、支持无限缩放与逐层拆解，Wivyn 也会自动读取这份术语词典。")
          .font(Typeface.ui(Metrics.ui))
          .foregroundStyle(Palette.ink3)
          .multilineTextAlignment(.center)
          .lineSpacing(3.5)
          .frame(maxWidth: 420)
      }

      Button {
        session.featureMap.launchFeatureMapSkill()
      } label: {
        HStack(spacing: 6) {
          Image(systemName: "sparkles").font(Typeface.icon(Metrics.label, weight: .medium))
          Text("用 /feature-map 生成").font(Typeface.name(Metrics.ui, weight: .semibold))
        }
        .foregroundStyle(Palette.thumb)
        .padding(.horizontal, 14)
        .frame(height: 32)
        .background(Palette.wisteria, in: .rect(cornerRadius: 8))
      }
      .buttonStyle(Squish())

      Text("配置路径：.wivyn/feature-map.json")
        .font(Typeface.mono(Metrics.meta))
        .foregroundStyle(Palette.ink4)
    }
    .padding(28)
  }
}

private struct FeatureMapErrorState: View {
  @Environment(Session.self) private var session
  let error: String
  let path: String

  var body: some View {
    VStack(spacing: 14) {
      Image(systemName: "exclamationmark.triangle")
        .font(Typeface.icon(24, weight: .light))
        .foregroundStyle(Palette.rose)
        .frame(width: 46, height: 46)
        .background(Palette.roseSoft, in: .rect(cornerRadius: Metrics.radius))

      VStack(spacing: 6) {
        Text("Feature Map 解析失败")
          .font(Typeface.display(15))
          .foregroundStyle(Palette.ink)
        Text(error)
          .font(Typeface.mono(Metrics.meta))
          .foregroundStyle(Palette.roseInk)
          .multilineTextAlignment(.center)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(Palette.roseSoft, in: .rect(cornerRadius: 7))
          .frame(maxWidth: 480)
      }

      HStack(spacing: 8) {
        Button {
          session.featureMap.revealMapFile()
        } label: {
          Text("在访达中打开")
            .font(Typeface.name(Metrics.ui))
            .foregroundStyle(Palette.ink2)
            .padding(.horizontal, 12)
            .frame(height: 30)
            .background(Palette.well, in: .rect(cornerRadius: 7))
        }
        .buttonStyle(Squish())

        Button {
          session.featureMap.launchFeatureMapSkill(repairError: error)
        } label: {
          Text("让 Wivyn 修复")
            .font(Typeface.name(Metrics.ui, weight: .semibold))
            .foregroundStyle(Palette.thumb)
            .padding(.horizontal, 12)
            .frame(height: 30)
            .background(Palette.wisteria, in: .rect(cornerRadius: 7))
        }
        .buttonStyle(Squish())
      }

      if !path.isEmpty {
        Text(path)
          .font(Typeface.mono(10.5))
          .foregroundStyle(Palette.ink4)
          .lineLimit(1)
          .truncationMode(.middle)
          .frame(maxWidth: 460)
      }
    }
    .padding(28)
  }
}
