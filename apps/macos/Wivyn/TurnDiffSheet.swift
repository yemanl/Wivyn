import SwiftUI
import WivynKit

/// Modal sheet previewing the per-turn file diffs recorded by `changes.diff`.
struct TurnDiffSheet: View {
  let diff: TurnChangesDiff?
  let loading: Bool
  let error: String?
  var onRewind: (() -> Void)? = nil
  let onClose: () -> Void

  @State private var selectedPath: String?

  private var files: [TurnFileDiff] { diff?.files ?? [] }
  private var showSidebar: Bool { files.count > 1 }

  private var selectedFile: TurnFileDiff? {
    guard !files.isEmpty else { return nil }
    if let selectedPath, let match = files.first(where: { $0.path == selectedPath }) {
      return match
    }
    return files.first
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Hairline()
      content
      Hairline()
      footer
    }
    .frame(width: showSidebar ? 740 : 640)
    .background(Palette.surface)
  }

  // MARK: Header

  private var header: some View {
    HStack(alignment: .center, spacing: 10) {
      Text("本轮文件改动")
        .font(Typeface.display(15))
        .tracking(0.3)
        .foregroundStyle(Palette.ink)

      Spacer(minLength: 8)

      if !files.isEmpty {
        let totalAdded = files.reduce(0) { $0 + $1.addedLines }
        let totalRemoved = files.reduce(0) { $0 + $1.removedLines }
        HStack(spacing: 8) {
          if files.count > 1 {
            Text("\(files.count) 个文件")
              .foregroundStyle(Palette.ink3)
          }
          lineDeltaText(added: totalAdded, removed: totalRemoved)
        }
        .font(.system(size: Metrics.meta, weight: .medium).monospacedDigit())
      }
    }
    .padding(.horizontal, 18)
    .frame(height: 46)
  }

  // MARK: Body

  @ViewBuilder
  private var content: some View {
    if loading {
      HStack(spacing: 8) {
        Spinner(size: 11)
        Text("正在加载改动详情…")
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.ink3)
      }
      .frame(maxWidth: .infinity, minHeight: 260)
      .background(Palette.paper)
    } else if let error {
      VStack(alignment: .leading, spacing: 8) {
        Banner(symbol: "exclamationmark.triangle", text: error, tone: Palette.roseInk)
      }
      .padding(18)
      .frame(maxWidth: .infinity, minHeight: 200, alignment: .topLeading)
      .background(Palette.paper)
    } else if diff != nil {
      if files.isEmpty {
        Text("本轮没有可预览的文件改动。")
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.ink3)
          .frame(maxWidth: .infinity, minHeight: 180)
          .background(Palette.paper)
      } else {
        HStack(alignment: .top, spacing: 0) {
          if showSidebar {
            fileList(files)
            Rectangle()
              .fill(Palette.line)
              .frame(width: 0.5)
          }
          if let file = selectedFile {
            fileDiffPane(file)
          }
        }
        .frame(height: 380)
      }
    }
  }

  private func fileList(_ files: [TurnFileDiff]) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 2) {
        ForEach(files, id: \.path) { file in
          let isSelected = file.path == selectedFile?.path
          TurnDiffFileRow(file: file, selected: isSelected) {
            selectedPath = file.path
          }
        }
      }
      .padding(8)
    }
    .frame(width: 216)
    .frame(maxHeight: .infinity)
    .background(Palette.well.opacity(0.45))
  }

  private func fileDiffPane(_ file: TurnFileDiff) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 7) {
        actionGlyph(file.action)
        Text(file.displayPath)
          .font(.system(size: Metrics.meta, weight: .medium, design: .monospaced))
          .foregroundStyle(Palette.ink2)
          .lineLimit(1)
          .truncationMode(.middle)
        Spacer(minLength: 8)
        if file.viaSubagent {
          Tag(text: "子代理", tone: Palette.wisteriaInk, ground: Palette.wisteriaSoft)
        }
        if file.truncated {
          Tag(text: "已截断", tone: Palette.fog)
        }
        if showSidebar {
          lineDeltaText(added: file.addedLines, removed: file.removedLines)
        }
      }
      .padding(.horizontal, 14)
      .frame(height: 32)
      .background(Palette.well.opacity(0.6))

      Hairline()

      switch file.status {
      case .ok:
        if let text = file.diff, !text.isEmpty {
          ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: 0) {
              NumberedDiffView(diff: text)
              if file.truncated {
                Text("差异内容超过预览上限，仅显示前 800 行 / 128 KB。")
                  .font(.system(size: Metrics.meta))
                  .foregroundStyle(Palette.ink4)
                  .padding(.horizontal, 14)
                  .padding(.vertical, 8)
              }
            }
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        } else {
          statusPlaceholder("文件内容无文本差异（仅权限或元数据变更）。")
        }
      case .binary:
        statusPlaceholder("二进制文件，无法显示文本差异。")
      case .tooLarge:
        statusPlaceholder("文件超过快照大小上限，无法显示差异。")
      case .unavailable:
        statusPlaceholder("快照已不可用，无法还原此文件的差异内容。")
      case .untrackable:
        statusPlaceholder("该路径不受追踪（如符号链接、硬链接或受保护路径），无法显示差异。")
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(Palette.paper)
  }

  // MARK: Footer

  private var footer: some View {
    HStack(spacing: 8) {
      if diff?.hasUnknownEffects == true {
        HStack(spacing: 5) {
          Image(systemName: "info.circle")
            .font(.system(size: 10.5))
          Text("含终端命令，未跟踪的外部改动不在此列")
            .font(.system(size: Metrics.meta))
            .lineLimit(1)
        }
        .foregroundStyle(Palette.ink4)
        .help("本轮执行过终端命令，未经过文件工具的外部改动未包含在此预览中。")
      }
      Spacer(minLength: 8)
      if let onRewind {
        Button("回退") { onRewind() }
          .buttonStyle(QuietButton())
          .accessibilityIdentifier("turnDiff.rewind")
      }
      Button("关闭") { onClose() }
        .buttonStyle(PrimaryButton())
        .keyboardShortcut(.cancelAction)
        .accessibilityIdentifier("turnDiff.close")
    }
    .padding(.horizontal, 18)
    .frame(height: 48)
  }

  // MARK: Helpers

  private func statusPlaceholder(_ message: String) -> some View {
    Text(message)
      .font(.system(size: Metrics.label))
      .foregroundStyle(Palette.ink3)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .padding(20)
  }

  private func actionGlyph(_ action: TurnFileDiff.Action) -> some View {
    let (letter, tone): (String, Color) = switch action {
    case .created: ("A", Palette.moss)
    case .modified: ("M", Palette.wisteriaInk)
    case .deleted: ("D", Palette.roseInk)
    }
    return Text(letter)
      .font(.system(size: 10, weight: .semibold, design: .monospaced))
      .foregroundStyle(tone)
      .frame(width: 14, alignment: .center)
      .accessibilityLabel(action.accessibilityLabel)
  }

  private func lineDeltaText(added: Int, removed: Int) -> some View {
    HStack(spacing: 5) {
      if added > 0 {
        Text("+\(added)").foregroundStyle(Palette.moss)
      }
      if removed > 0 {
        Text("−\(removed)").foregroundStyle(Palette.roseInk)
      }
    }
    .font(.system(size: Metrics.meta, weight: .medium).monospacedDigit())
  }
}

private extension TurnFileDiff.Action {
  var accessibilityLabel: String {
    switch self {
    case .created: "新建"
    case .modified: "修改"
    case .deleted: "删除"
    }
  }
}

private struct TurnDiffFileRow: View {
  let file: TurnFileDiff
  let selected: Bool
  let action: () -> Void
  @State private var hovered = false

  private var fileName: String {
    URL(filePath: file.displayPath).lastPathComponent
  }

  private var parentPath: String? {
    let dir = (file.displayPath as NSString).deletingLastPathComponent
    return (dir.isEmpty || dir == ".") ? nil : dir
  }

  var body: some View {
    Button(action: action) {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        statusLetter(file.action)
        VStack(alignment: .leading, spacing: 1.5) {
          Text(fileName)
            .font(.system(size: Metrics.meta, weight: selected ? .medium : .regular, design: .monospaced))
            .foregroundStyle(selected ? Palette.ink : Palette.ink2)
            .lineLimit(1)
            .truncationMode(.middle)
          if let parentPath {
            Text(parentPath)
              .font(.system(size: 10, design: .monospaced))
              .foregroundStyle(Palette.ink4)
              .lineLimit(1)
              .truncationMode(.head)
          }
        }
        Spacer(minLength: 4)
        HStack(spacing: 3.5) {
          if file.addedLines > 0 {
            Text("+\(file.addedLines)").foregroundStyle(Palette.moss)
          }
          if file.removedLines > 0 {
            Text("−\(file.removedLines)").foregroundStyle(Palette.roseInk)
          }
        }
        .font(.system(size: 10, weight: .medium).monospacedDigit())
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 6)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(
        selected ? Palette.select : hovered ? Palette.hover : .clear,
        in: .rect(cornerRadius: 6)
      )
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private func statusLetter(_ action: TurnFileDiff.Action) -> some View {
    let (letter, tone): (String, Color) = switch action {
    case .created: ("A", Palette.moss)
    case .modified: ("M", Palette.wisteriaInk)
    case .deleted: ("D", Palette.roseInk)
    }
    return Text(letter)
      .font(.system(size: 10, weight: .semibold, design: .monospaced))
      .foregroundStyle(tone)
      .frame(width: 12, alignment: .center)
  }
}

/// Crisp, full-bleed numbered diff renderer using `DiffLine.parse` inside `SidewaysScroll(fillsWidth: true)`.
struct NumberedDiffView: View {
  let diff: String

  var body: some View {
    let lines = DiffLine.parse(diff)
    SidewaysScroll(fillsWidth: true) {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
          if line.kind == .gap {
            HStack(spacing: 0) {
              Text("⋯")
                .foregroundStyle(Palette.ink4)
                .frame(width: 44, alignment: .trailing)
                .padding(.trailing, 8)
              Rectangle()
                .fill(Palette.lineSoft)
                .frame(width: 0.5)
              Spacer(minLength: 16)
            }
            .frame(height: 20)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.well.opacity(0.65), in: Rectangle())
          } else {
            HStack(spacing: 0) {
              Text(line.number.map(String.init) ?? "")
                .foregroundStyle(gutterInk(line.kind))
                .monospacedDigit()
                .frame(width: 44, alignment: .trailing)
                .padding(.trailing, 8)
                .frame(maxHeight: .infinity)
                .background(gutterFill(line.kind), in: Rectangle())

              Rectangle()
                .fill(Palette.lineSoft)
                .frame(width: 0.5)

              Text(line.kind == .added ? "+" : line.kind == .removed ? "−" : " ")
                .fontWeight(line.kind == .context ? .regular : .semibold)
                .foregroundStyle(signTint(line.kind))
                .frame(width: 22, alignment: .center)

              Text(line.text.isEmpty ? " " : line.text)
                .foregroundStyle(line.kind == .context ? Palette.ink2 : Palette.ink)
                .fixedSize()

              Spacer(minLength: 16)
            }
            .frame(height: 22)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(rowFill(line.kind), in: Rectangle())
          }
        }
      }
      .font(.system(size: 11.5, design: .monospaced))
      .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
    }
    .textSelection(.enabled)
  }

  private func gutterInk(_ kind: DiffLine.Kind) -> Color {
    switch kind {
    case .added: Palette.moss.opacity(0.85)
    case .removed: Palette.roseInk.opacity(0.8)
    case .context, .gap: Palette.ink4
    }
  }

  private func gutterFill(_ kind: DiffLine.Kind) -> Color {
    switch kind {
    case .added: Palette.moss.opacity(0.18)
    case .removed: Palette.rose.opacity(0.14)
    case .context, .gap: Palette.well.opacity(0.35)
    }
  }

  private func signTint(_ kind: DiffLine.Kind) -> Color {
    switch kind {
    case .added: Palette.moss
    case .removed: Palette.roseInk
    case .context, .gap: Palette.ink4
    }
  }

  private func rowFill(_ kind: DiffLine.Kind) -> Color {
    switch kind {
    case .added: Palette.moss.opacity(0.10)
    case .removed: Palette.rose.opacity(0.08)
    case .context, .gap: .clear
    }
  }
}
