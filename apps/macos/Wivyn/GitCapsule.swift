import SwiftUI
import WivynKit

/// Compact capsule label for the composer rail showing current branch and dirty file count.
/// Inherits `RailButton`'s font and tint so hover/active states match neighbouring rail items.
struct GitCapsuleButtonLabel: View {
  let status: GitStatus

  private var branchLabel: String {
    status.branch ?? (status.detached ? "HEAD" : "Git")
  }

  var body: some View {
    HStack(spacing: 4) {
      Image(systemName: "arrow.triangle.branch")
        .font(Typeface.ui(10.5))
      ViewThatFits(in: .horizontal) {
        Text(branchLabel)
          .fixedSize()
        Text(branchLabel)
          .lineLimit(1)
          .truncationMode(.middle)
          .frame(maxWidth: 112, alignment: .leading)
      }
      if status.dirtyCount > 0 {
        Text("\(status.dirtyCount)")
          .font(Typeface.ui(10, weight: .medium).monospacedDigit())
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.horizontal, 4.5)
          .padding(.vertical, 0.5)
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
        Image(systemName: "arrow.triangle.branch")
          .font(Typeface.ui(11, weight: .medium))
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
        Button(action: onRefresh) {
          Group {
            if refreshing {
              Spinner(size: 10)
            } else {
              Image(systemName: "arrow.clockwise")
                .font(Typeface.ui(10.5, weight: .medium))
                .foregroundStyle(Palette.ink3)
            }
          }
          .frame(width: 22, height: 22)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(refreshing)
        .help("刷新 Git 状态")
        .accessibilityLabel("刷新 Git 状态")
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 6)

      Hairline().padding(.vertical, 3)

      if status.files.isEmpty {
        HStack(spacing: 6) {
          Circle()
            .fill(Palette.moss)
            .frame(width: 5, height: 5)
          Text("工作区干净")
            .font(.system(size: Metrics.label))
            .foregroundStyle(Palette.ink3)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 8)
      } else {
        HStack(spacing: 6) {
          Text("\(status.dirtyCount) 个改动")
            .font(.system(size: Metrics.meta, weight: .medium).monospacedDigit())
            .foregroundStyle(Palette.ink3)
          if status.truncated {
            Text("仅显示前 \(status.files.count) 项")
              .font(Typeface.ui(10.5))
              .foregroundStyle(Palette.ink4)
          }
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 8)
        .padding(.top, 4)
        .padding(.bottom, 4)

        NativeScrollView(shrinkToFit: true, tag: "git-capsule") {
          VStack(alignment: .leading, spacing: 1) {
            ForEach(status.files, id: \.path) { file in
              HStack(spacing: 6) {
                statusLetter(file.status)
                Text(file.path)
                  .font(.system(size: Metrics.meta, design: .monospaced))
                  .foregroundStyle(Palette.ink2)
                  .lineLimit(1)
                  .truncationMode(.middle)
                Spacer(minLength: 4)
                if file.staged && !file.unstaged {
                  Text("已暂存")
                    .font(Typeface.ui(9.5, weight: .medium))
                    .foregroundStyle(Palette.moss)
                }
              }
              .padding(.horizontal, 8)
              .padding(.vertical, 3.5)
            }
          }
          .onGeometryChange(for: CGFloat.self, of: \.size.height) { filesHeight = $0 }
        }
        .frame(height: min(max(filesHeight, 1), 192))
      }

      Hairline().padding(.vertical, 3)

      GitPanelActionRow(symbol: "doc.text.magnifyingglass", title: "Review 当前改动") {
        onQuickPrompt("Review 当前改动")
      }
      GitPanelActionRow(symbol: "checkmark.circle", title: "整理并提交改动") {
        onQuickPrompt("整理并提交改动")
      }
    }
    .padding(6)
    .frame(width: 284)
  }

  private func statusLetter(_ status: GitChangedFile.Status) -> some View {
    let (label, tone): (String, Color) = switch status {
    case .modified: ("M", Palette.wisteriaInk)
    case .added: ("A", Palette.moss)
    case .deleted: ("D", Palette.roseInk)
    case .renamed: ("R", Palette.wisteriaInk)
    case .untracked: ("?", Palette.ink4)
    case .conflicted: ("!", Palette.roseInk)
    }
    return Text(label)
      .font(Typeface.mono(10, weight: .semibold))
      .foregroundStyle(tone)
      .frame(width: 13, alignment: .center)
  }
}

private struct GitPanelActionRow: View {
  let symbol: String
  let title: String
  let action: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 7) {
        Image(systemName: symbol)
          .font(Typeface.ui(11))
          .foregroundStyle(hovered ? Palette.wisteriaInk : Palette.ink3)
          .frame(width: 14)
        Text(title)
          .font(.system(size: Metrics.label))
          .foregroundStyle(hovered ? Palette.ink : Palette.ink2)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 5.5)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(hovered ? Palette.hover : .clear, in: .rect(cornerRadius: 6))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
  }
}
