import AppKit
import SwiftUI
import WivynKit

/// Native Feature Map surface: interactive visual anatomy + shared UI vocabulary for the active project.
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
    .background { screenShortcuts }
    .onExitCommand { session.back() }
    .onAppear {
      if store.activeCwd == nil {
        store.load(cwd: session.activeProjectCwd)
      } else {
        store.load(cwd: store.activeCwd)
      }
    }
  }

  /// ⌘1…⌘9 jump across screens; ⌘R refreshes `.wivyn/feature-map.json`.
  private var screenShortcuts: some View {
    let screens = session.featureMap.screens
    return Group {
      ForEach(Array(screens.prefix(9).enumerated()), id: \.element.id) { index, screen in
        Button(screen.name) { session.featureMap.selectScreen(screen.id) }
          .keyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: .command)
          .opacity(0)
          .accessibilityHidden(true)
      }
      Button("刷新") { session.featureMap.load(force: true) }
        .keyboardShortcut("r", modifiers: .command)
        .opacity(0)
        .accessibilityHidden(true)
    }
  }
}

// MARK: - Header

private struct FeatureMapHeader: View {
  @Environment(Session.self) private var session

  var body: some View {
    @Bindable var store = session.featureMap
    let screens = store.screens

    HStack(spacing: 12) {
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
        ScrollView(.horizontal) {
          Choice(
            options: screens.map(\.id),
            selection: selection,
            identifier: { "featureMap.screen.\($0)" }
          ) { id in
            Text(screens.first(where: { $0.id == id })?.name ?? id)
          }
        }
        .scrollIndicators(.never)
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

      Spacer(minLength: 12)

      if store.document != nil {
        HStack(spacing: 6) {
          Image(systemName: "magnifyingglass")
            .font(Typeface.icon(Metrics.meta))
            .foregroundStyle(Palette.ink4)
          TextField("搜索术语、别名或文件", text: $store.query)
            .textFieldStyle(.plain)
            .font(Typeface.ui(Metrics.ui))
            .foregroundStyle(Palette.ink)
            .frame(width: 170)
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
    .padding(.vertical, 10)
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
          .frame(width: 320)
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
      Text("Feature Map 随项目存放在 .wivyn/feature-map.json 中。\n在侧栏打开或绑定项目后，就能在这里查看整套 UI 术语图鉴。")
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
        Text("给前端的每个区域定下统一的专业术语，以后沟通改界面不用再靠比划——\nWivyn 也会自动读取这份词典，直接定位到对应组件和源码。")
          .font(Typeface.ui(Metrics.ui))
          .foregroundStyle(Palette.ink3)
          .multilineTextAlignment(.center)
          .lineSpacing(3.5)
          .frame(maxWidth: 400)
      }

      Button {
        session.featureMap.launchFeatureMapSkill()
      } label: {
        HStack(spacing: 6) {
          Image(systemName: "sparkles")
            .font(Typeface.icon(Metrics.label, weight: .medium))
          Text("用 /feature-map 生成此项目图鉴")
            .font(Typeface.name(Metrics.ui, weight: .semibold))
        }
        .foregroundStyle(Palette.thumb)
        .padding(.horizontal, 16)
        .frame(height: 32)
        .background(Palette.wisteria, in: .rect(cornerRadius: 8))
        .contentShape(.rect)
      }
      .buttonStyle(Squish())
      .accessibilityIdentifier("featureMap.generate")

      Text("生成后将保存在项目根目录的 .wivyn/feature-map.json")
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
        .font(Typeface.icon(22, weight: .medium))
        .foregroundStyle(Palette.roseInk)
        .frame(width: 44, height: 44)
        .background(Palette.roseSoft, in: .rect(cornerRadius: Metrics.radius))

      VStack(spacing: 6) {
        Text("feature-map.json 无法解析")
          .font(Typeface.display(14))
          .foregroundStyle(Palette.ink)
        Text(error)
          .font(Typeface.mono(Metrics.meta))
          .foregroundStyle(Palette.roseInk)
          .multilineTextAlignment(.center)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(Palette.roseSoft.opacity(0.6), in: .rect(cornerRadius: 7))
          .frame(maxWidth: 480)
      }

      HStack(spacing: 10) {
        Button {
          session.featureMap.revealMapFile()
        } label: {
          Text("在访达中查看")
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
            .padding(.horizontal, 14)
            .frame(height: 30)
            .background(Palette.wisteria, in: .rect(cornerRadius: 7))
        }
        .buttonStyle(Squish())
      }
    }
    .padding(28)
  }
}

