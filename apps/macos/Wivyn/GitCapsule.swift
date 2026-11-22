import SwiftUI
import WivynKit

/// Compact capsule label for the composer bar showing current branch and dirty file count.
struct GitCapsuleButtonLabel: View {
  let status: GitStatus

  var body: some View {
    HStack(spacing: 5) {
      Image(systemName: "arrow.triangle.branch")
        .font(.system(size: 10.5, weight: .medium))
        .foregroundStyle(Palette.ink3)
      Text(status.branch ?? (status.detached ? "HEAD" : "Git"))
        .font(.system(size: Metrics.meta, weight: .medium))
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
        .truncationMode(.middle)
        .frame(maxWidth: 120, alignment: .leading)
      if status.dirtyCount > 0 {
        Text("\(status.dirtyCount)")
          .font(.system(size: 10, weight: .medium).monospacedDigit())
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.horizontal, 5)
          .padding(.vertical, 1)
          .background(Palette.wisteriaSoft, in: .capsule)
      }
    }
  }
}

/// Popover panel displaying workspace Git branch, ahead/behind, changed files, and quick prompt actions.
struct GitStatusPanel: View {
  let status: GitStatus
  var refreshing: Bool = false
  let onRefresh: () -> Void
  let onQuickPrompt: (String) -> Void

  @State private var filesHeight: CGFloat = 0

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 6) {
        Text("Git 状态")
          .font(.system(size: Metrics.meta, weight: .medium))
          .foregroundStyle(Palette.ink4)
        Spacer(minLength: 0)
        Button(action: onRefresh) {
          Group {
            if refreshing {
              Spinner(size: 10)
            } else {
              Image(systemName: "arrow.clockwise")
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(Palette.ink3)
            }
          }
          .frame(width: 20, height: 20)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(refreshing)
        .help("刷新 Git 状态")
        .accessibilityLabel("刷新 Git 状态")
      }
      .padding(.horizontal, 8)
      .padding(.top, 6)
      .padding(.bottom, 4)

      HStack(spacing: 6) {
        Image(systemName: "arrow.triangle.branch")
          .font(.system(size: 11, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
        Text(status.branch ?? "HEAD")
          .font(.system(size: Metrics.ui, weight: .medium, design: .monospaced))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
          .truncationMode(.middle)
        if status.detached {
          Tag(text: "分离", tone: Palette.fog)
        }
        Spacer(minLength: 6)
        if status.ahead > 0 {
          Text("↑\(status.ahead)")
            .font(.system(size: Metrics.meta, weight: .medium).monospacedDigit())
            .foregroundStyle(Palette.moss)
        }
        if status.behind > 0 {
          Text("↓\(status.behind)")
            .font(.system(size: Metrics.meta, weight: .medium).monospacedDigit())
            .foregroundStyle(Palette.roseInk)
        }
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 4)

      Hairline().padding(.vertical, 4)

      if status.files.isEmpty {
        Text("工作区干净，没有未提交的改动。")
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.ink4)
          .padding(.horizontal, 8)
          .padding(.vertical, 8)
      } else {
        HStack(spacing: 6) {
          Text("\(status.dirtyCount) 个改动文件")
            .font(.system(size: Metrics.meta, weight: .medium).monospacedDigit())
            .foregroundStyle(Palette.ink3)
          if status.truncated {
            Text("仅显示前 \(status.files.count) 项")
              .font(.system(size: 10.5))
              .foregroundStyle(Palette.ink4)
          }
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 8)
        .padding(.top, 2)
        .padding(.bottom, 4)

        ScrollView {
          VStack(alignment: .leading, spacing: 2) {
            ForEach(status.files, id: \.path) { file in
              HStack(spacing: 6) {
                statusBadge(file.status)
                Text(file.path)
                  .font(.system(size: Metrics.meta, design: .monospaced))
                  .foregroundStyle(Palette.ink2)
                  .lineLimit(1)
                  .truncationMode(.middle)
                Spacer(minLength: 4)
                if file.staged && !file.unstaged {
                  Text("暂存")
                    .font(.system(size: 9.5, weight: .medium))
                    .foregroundStyle(Palette.moss)
                }
              }
              .padding(.horizontal, 8)
              .padding(.vertical, 3)
            }
          }
          .onGeometryChange(for: CGFloat.self, of: \.size.height) { filesHeight = $0 }
        }
        .frame(height: min(max(filesHeight, 1), 200))
      }

      Hairline().padding(.vertical, 4)

      GitPanelActionRow(symbol: "doc.text.magnifyingglass", title: "Review 当前改动") {
        onQuickPrompt("Review 当前改动")
      }
      GitPanelActionRow(symbol: "checkmark.circle", title: "整理并提交改动") {
        onQuickPrompt("整理并提交改动")
      }
    }
    .padding(6)
    .frame(width: 300)
  }

  private func statusBadge(_ status: GitChangedFile.Status) -> some View {
    let (label, tone, ground): (String, Color, Color) = switch status {
    case .modified: ("M", Palette.fog, Palette.well)
    case .added: ("A", Palette.moss, Palette.well)
    case .deleted: ("D", Palette.roseInk, Palette.roseSoft)
    case .renamed: ("R", Palette.wisteriaInk, Palette.wisteriaSoft)
    case .untracked: ("?", Palette.ink3, Palette.well)
    case .conflicted: ("!", Palette.roseInk, Palette.roseSoft)
    }
    return Text(label)
      .font(.system(size: 10, weight: .semibold, design: .monospaced))
      .foregroundStyle(tone)
      .frame(width: 16, height: 16)
      .background(ground, in: .rect(cornerRadius: 4))
  }
}

private struct GitPanelActionRow: View {
  let symbol: String
  let title: String
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 8) {
        Image(systemName: symbol)
          .font(.system(size: 11))
          .foregroundStyle(Palette.ink3)
          .frame(width: 14)
        Text(title)
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.ink2)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 6)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(hovered ? Palette.hover : .clear, in: .rect(cornerRadius: 6))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
  }
}
