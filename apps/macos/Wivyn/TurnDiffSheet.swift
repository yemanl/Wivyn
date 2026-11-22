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

  private var selectedFile: TurnFileDiff? {
    guard let files = diff?.files, !files.isEmpty else { return nil }
    if let selectedPath, let match = files.first(where: { $0.path == selectedPath }) {
      return match
    }
    return files.first
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header

      if loading {
        HStack(spacing: 8) {
          Spinner(size: 11)
          Text("正在加载改动详情…")
            .font(.system(size: Metrics.label))
            .foregroundStyle(Palette.ink3)
        }
        .frame(maxWidth: .infinity, minHeight: 260)
      } else if let error {
        VStack(alignment: .leading, spacing: 8) {
          Banner(symbol: "exclamationmark.triangle", text: error, tone: Palette.roseInk)
        }
        .frame(maxWidth: .infinity, minHeight: 200, alignment: .topLeading)
      } else if let diff {
        if diff.hasUnknownEffects {
          Banner(
            symbol: "exclamationmark.circle",
            text: "本轮执行过终端命令，未经过文件工具的外部改动未包含在此预览中。"
          )
          .padding(.bottom, 12)
        }

        if diff.files.isEmpty {
          Text("本轮没有可预览的文件改动。")
            .font(.system(size: Metrics.label))
            .foregroundStyle(Palette.ink3)
            .frame(maxWidth: .infinity, minHeight: 180)
        } else {
          HStack(alignment: .top, spacing: 12) {
            fileList(diff.files)
            if let file = selectedFile {
              fileDiffPane(file)
            }
          }
          .frame(height: 380)
        }
      }

      Hairline().padding(.top, 16).padding(.bottom, 12).padding(.horizontal, -22)
      HStack(spacing: 8) {
        Spacer()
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
    }
    .padding(.horizontal, 22)
    .padding(.top, 20)
    .padding(.bottom, 14)
    .frame(width: 760)
  }

  private var header: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .firstTextBaseline, spacing: 10) {
        Text("本轮文件改动")
          .font(Typeface.display(17))
          .tracking(0.5)
          .foregroundStyle(Palette.ink)
        if let files = diff?.files, !files.isEmpty {
          let totalAdded = files.reduce(0) { $0 + $1.addedLines }
          let totalRemoved = files.reduce(0) { $0 + $1.removedLines }
          HStack(spacing: 6) {
            Text("\(files.count) 个文件")
              .foregroundStyle(Palette.ink3)
            if totalAdded > 0 {
              Text("+\(totalAdded)")
                .foregroundStyle(Palette.moss)
            }
            if totalRemoved > 0 {
              Text("−\(totalRemoved)")
                .foregroundStyle(Palette.roseInk)
            }
          }
          .font(.system(size: Metrics.meta, weight: .medium).monospacedDigit())
        }
        Spacer(minLength: 0)
      }
      Text("按轮次快照对比改动前后的文本差异，不受后续编辑影响。")
        .font(.system(size: Metrics.label))
        .foregroundStyle(Palette.ink3)
    }
    .padding(.bottom, 14)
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
      .padding(6)
    }
    .frame(width: 230)
    .frame(maxHeight: .infinity)
    .background(Palette.paper, in: .rect(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.line, lineWidth: 0.5))
  }

  private func fileDiffPane(_ file: TurnFileDiff) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 8) {
        Text(file.displayPath)
          .font(.system(size: Metrics.meta, weight: .medium, design: .monospaced))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
          .truncationMode(.middle)
        Spacer(minLength: 6)
        actionTag(file.action)
        if file.viaSubagent {
          Tag(text: "子代理", tone: Palette.wisteriaInk, ground: Palette.wisteriaSoft)
        }
        if file.truncated {
          Tag(text: "已截断", tone: Palette.fog)
        }
        lineDeltaText(added: file.addedLines, removed: file.removedLines)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .background(Palette.well)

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
                  .padding(.horizontal, 12)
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
    .background(Palette.paper, in: .rect(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.line, lineWidth: 0.5))
    .clipShape(.rect(cornerRadius: 9))
  }

  private func statusPlaceholder(_ message: String) -> some View {
    Text(message)
      .font(.system(size: Metrics.label))
      .foregroundStyle(Palette.ink3)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .padding(20)
  }

  private func actionTag(_ action: TurnFileDiff.Action) -> some View {
    switch action {
    case .created:
      Tag(text: "新建", tone: Palette.moss)
    case .modified:
      Tag(text: "修改", tone: Palette.fog)
    case .deleted:
      Tag(text: "删除", tone: Palette.roseInk, ground: Palette.roseSoft)
    }
  }

  private func lineDeltaText(added: Int, removed: Int) -> some View {
    HStack(spacing: 4) {
      if added > 0 {
        Text("+\(added)").foregroundStyle(Palette.moss)
      }
      if removed > 0 {
        Text("−\(removed)").foregroundStyle(Palette.roseInk)
      }
    }
    .font(.system(size: Metrics.meta).monospacedDigit())
  }
}

private struct TurnDiffFileRow: View {
  let file: TurnFileDiff
  let selected: Bool
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      VStack(alignment: .leading, spacing: 4) {
        Text(file.displayPath)
          .font(.system(size: Metrics.meta, design: .monospaced))
          .foregroundStyle(selected ? Palette.ink : Palette.ink2)
          .lineLimit(1)
          .truncationMode(.middle)
        HStack(spacing: 6) {
          actionBadge(file.action)
          Spacer(minLength: 4)
          if file.addedLines > 0 {
            Text("+\(file.addedLines)")
              .font(.system(size: 10.5).monospacedDigit())
              .foregroundStyle(Palette.moss)
          }
          if file.removedLines > 0 {
            Text("−\(file.removedLines)")
              .font(.system(size: 10.5).monospacedDigit())
              .foregroundStyle(Palette.roseInk)
          }
        }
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
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private func actionBadge(_ action: TurnFileDiff.Action) -> some View {
    switch action {
    case .created:
      Tag(text: "新建", tone: Palette.moss)
    case .modified:
      Tag(text: "修改", tone: Palette.fog)
    case .deleted:
      Tag(text: "删除", tone: Palette.roseInk, ground: Palette.roseSoft)
    }
  }
}

/// Self-contained numbered diff renderer using `DiffLine.parse` inside `SidewaysScroll(fillsWidth: true)`.
struct NumberedDiffView: View {
  let diff: String

  var body: some View {
    let lines = DiffLine.parse(diff)
    SidewaysScroll(fillsWidth: true) {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
          HStack(spacing: 0) {
            Text(line.number.map(String.init) ?? "⋯")
              .foregroundStyle(Palette.ink4)
              .frame(width: 38, alignment: .trailing)
            Text(line.kind == .added ? "+" : line.kind == .removed ? "−" : " ")
              .foregroundStyle(signTint(line.kind))
              .frame(width: 18)
            Text(line.text.isEmpty ? " " : line.text)
              .foregroundStyle(line.kind == .context ? Palette.ink3 : Palette.ink)
              .fixedSize()
            Spacer(minLength: 12)
          }
          .frame(height: 19)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(rowFill(line.kind))
        }
      }
      .font(.system(size: Metrics.meta, design: .monospaced))
      .padding(.vertical, 6)
      .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
    }
    .textSelection(.enabled)
  }

  private func signTint(_ kind: DiffLine.Kind) -> Color {
    switch kind {
    case .added: Palette.moss
    case .removed: Palette.rose
    case .context, .gap: Palette.ink4
    }
  }

  private func rowFill(_ kind: DiffLine.Kind) -> Color {
    switch kind {
    case .added: Palette.moss.opacity(0.16)
    case .removed: Palette.rose.opacity(0.1)
    case .context, .gap: .clear
    }
  }
}
