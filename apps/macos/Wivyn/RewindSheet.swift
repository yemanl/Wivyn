import SwiftUI
import WivynKit

struct RewindSheet: View {
  @Environment(Session.self) private var session

  private func stageHeight(for preview: RewindPreview) -> CGFloat {
    guard !preview.files.isEmpty else { return 52 }
    let rowsHeight = preview.files.reduce(CGFloat(0)) { acc, file in
      acc + (file.status == .conflict ? 42 : 34)
    }
    let listHeight = min(max(rowsHeight + 4, 52), 176)
    let warningHeight: CGFloat = (preview.hasRunningProcesses || preview.hasUnknownEffects) ? 26 : 0
    return listHeight + warningHeight
  }

  var body: some View {
    if let current = session.rewindSheet {
      let modeBinding = Binding<RewindMode>(
        get: { session.rewindSheet?.mode ?? current.mode },
        set: { next in
          withAnimation(Motion.responseSpring(response: 0.28, dampingFraction: 0.88)) {
            session.rewindSheet?.mode = next
          }
        }
      )
      VStack(alignment: .leading, spacing: 0) {
        // Minimal clear header: single title + concise metadata
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text("回退到此处")
            .font(Typeface.ui(16, weight: .semibold))
            .foregroundStyle(Palette.ink)
          Spacer(minLength: 8)
          if let preview = current.preview {
            Text("撤回 \(preview.undoneTurns) 轮 · 原对话保留")
              .font(Typeface.ui(11.5))
              .foregroundStyle(Palette.ink3)
          }
        }
        .padding(.bottom, 14)

        if current.loading {
          HStack(spacing: 8) {
            Spinner(size: 11)
            Text("核对变更中…")
              .font(.system(size: Metrics.label))
              .foregroundStyle(Palette.ink3)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .frame(height: 68)
        } else if let preview = current.preview {
          VStack(alignment: .leading, spacing: 12) {
            RewindSegmentBar(selection: modeBinding)

            // Constant-height crossfade stage so toggling the segment slider never causes layout jank.
            let fixedHeight = stageHeight(for: preview)
            ZStack {
              // Mode 1: Conversation + Files
              VStack(alignment: .leading, spacing: 8) {
                if preview.files.isEmpty {
                  HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle")
                      .font(Typeface.ui(11.5))
                      .foregroundStyle(Palette.ink4)
                    Text("这 \(preview.undoneTurns) 轮未改动文件，直接分叉对话")
                      .font(Typeface.ui(12))
                      .foregroundStyle(Palette.ink3)
                  }
                  .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                  NativeScrollView(.vertical, showsIndicators: preview.files.count > 5, tag: "rewind-files") {
                    VStack(alignment: .leading, spacing: 0) {
                      ForEach(Array(preview.files.enumerated()), id: \.element.path) { idx, file in
                        if idx > 0 {
                          Rectangle()
                            .fill(Palette.line.opacity(0.65))
                            .frame(height: 0.5)
                            .padding(.horizontal, 10)
                        }
                        rewindFileRow(file)
                      }
                    }
                    .padding(.vertical, 2)
                  }
                  .frame(maxHeight: .infinity)

                  if preview.hasRunningProcesses || preview.hasUnknownEffects {
                    HStack(spacing: 5) {
                      Image(systemName: "exclamationmark.circle")
                        .font(Typeface.ui(10.5))
                        .foregroundStyle(Palette.roseInk)
                      Text(
                        preview.hasRunningProcesses
                          ? "后台进程运行中，回退后可能被再次写入"
                          : "终端命令产生的外部改动不会自动撤回"
                      )
                      .font(Typeface.ui(11))
                      .foregroundStyle(Palette.ink3)
                      .lineLimit(1)
                    }
                    .padding(.horizontal, 10)
                    .padding(.bottom, 7)
                  }
                }
              }
              .opacity(current.mode == .conversationAndFiles ? 1 : 0)
              .scaleEffect(current.mode == .conversationAndFiles ? 1 : 0.985)
              .allowsHitTesting(current.mode == .conversationAndFiles)

              // Mode 2: Conversation Only
              HStack(spacing: 6) {
                Image(systemName: "doc.text")
                  .font(Typeface.ui(11.5))
                  .foregroundStyle(Palette.ink4)
                Text("保留磁盘文件现状，仅分叉出新对话")
                  .font(Typeface.ui(12))
                  .foregroundStyle(Palette.ink3)
              }
              .frame(maxWidth: .infinity, maxHeight: .infinity)
              .opacity(current.mode == .conversationOnly ? 1 : 0)
              .scaleEffect(current.mode == .conversationOnly ? 1 : 0.985)
              .allowsHitTesting(current.mode == .conversationOnly)
            }
            .frame(maxWidth: .infinity)
            .frame(height: fixedHeight)
            .background(Palette.well.opacity(0.45), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(Palette.line.opacity(0.75), lineWidth: 0.5)
            )
            .clipped()
            .animation(Motion.fade(0.18), value: current.mode)

            EraseMindRow(
              erase: Binding(
                get: { session.rewindSheet?.eraseMind ?? false },
                set: { session.rewindSheet?.eraseMind = $0 }
              )
            )
          }
        }

        if let error = current.error {
          Text(error)
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.roseInk)
            .padding(.top, 10)
        }

        HStack(spacing: 8) {
          Spacer()
          Button("取消") { session.closeRewind() }
            .buttonStyle(QuietButton())
            .disabled(current.applying)
          Button {
            session.confirmRewind()
          } label: {
            HStack(spacing: 6) {
              if current.applying { Spinner(size: 10) }
              Text(current.applying ? "回退中…" : "确认回退")
            }
          }
          .buttonStyle(PrimaryButton())
          .keyboardShortcut(.defaultAction)
          .disabled(current.loading || current.applying || current.preview == nil)
          .opacity(current.loading || current.applying || current.preview == nil ? 0.45 : 1)
          .accessibilityIdentifier("rewind.confirm")
        }
        .padding(.top, 16)
      }
      .padding(.horizontal, 20)
      .padding(.top, 18)
      .padding(.bottom, 16)
      .frame(width: 420)
    }
  }

  @ViewBuilder
  private func rewindFileRow(_ file: RewindPreviewFile) -> some View {
    let decisionBinding = Binding<RewindConflictDecision>(
      get: { session.rewindSheet?.decisions[file.path] ?? .skip },
      set: { session.rewindSheet?.decisions[file.path] = $0 }
    )
    HStack(spacing: 8) {
      Circle()
        .fill(
          file.status == .conflict
            ? Palette.roseInk
            : (file.action == .delete ? Palette.roseInk.opacity(0.75) : Palette.moss)
        )
        .frame(width: 5, height: 5)
      Text(file.displayPath)
        .font(Typeface.mono(11.5))
        .foregroundStyle(Palette.ink)
        .lineLimit(1)
        .truncationMode(.middle)
      Spacer(minLength: 8)
      switch file.status {
      case .clean:
        Text(file.action == .delete ? "删除" : "还原")
          .font(Typeface.ui(11, weight: .medium))
          .foregroundStyle(file.action == .delete ? Palette.roseInk : Palette.ink3)
      case .conflict:
        HStack(spacing: 2) {
          ForEach(RewindConflictDecision.allCases) { opt in
            let active = decisionBinding.wrappedValue == opt
            Button {
              withAnimation(Motion.fade(0.14)) {
                decisionBinding.wrappedValue = opt
              }
            } label: {
              Text(opt.label)
                .font(Typeface.ui(10.5, weight: active ? .medium : .regular))
                .foregroundStyle(active ? (opt == .overwrite ? Palette.roseInk : Palette.ink) : Palette.ink3)
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(
                  RoundedRectangle(cornerRadius: 5, style: .continuous)
                    .fill(active ? Palette.surface : Color.clear)
                )
            }
            .buttonStyle(.plain)
          }
        }
        .padding(2)
        .background(Palette.well, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
      case .incomplete:
        Text("跳过")
          .font(Typeface.ui(11))
          .foregroundStyle(Palette.ink4)
      }
    }
    .padding(.horizontal, 11)
    .frame(height: file.status == .conflict ? 42 : 34)
  }
}

/// Zero-jank full-width 2-way segmented slider driven purely by GPU transform offset.
private struct RewindSegmentBar: View {
  @Binding var selection: RewindMode

  private let options = RewindMode.allCases

  var body: some View {
    GeometryReader { proxy in
      let inset: CGFloat = 2.5
      let thumbWidth = max(0, (proxy.size.width - inset * 2) / CGFloat(max(options.count, 1)))
      let activeIndex = options.firstIndex(of: selection) ?? 0

      ZStack(alignment: .leading) {
        RoundedRectangle(cornerRadius: 8.5, style: .continuous)
          .fill(Palette.well)
          .overlay(
            RoundedRectangle(cornerRadius: 8.5, style: .continuous)
              .strokeBorder(Palette.line.opacity(0.65), lineWidth: 0.5)
          )

        RoundedRectangle(cornerRadius: 6.5, style: .continuous)
          .fill(Palette.surface)
          .shadow(color: Palette.scrim.opacity(0.06), radius: 2, y: 1)
          .frame(width: thumbWidth, height: proxy.size.height - inset * 2)
          .offset(x: inset + thumbWidth * CGFloat(activeIndex))
          .animation(Motion.responseSpring(response: 0.26, dampingFraction: 0.86), value: activeIndex)

        HStack(spacing: 0) {
          ForEach(options) { option in
            let isSelected = selection == option
            Button {
              guard selection != option else { return }
              selection = option
            } label: {
              Text(option.label)
                .font(Typeface.ui(12, weight: isSelected ? .medium : .regular))
                .foregroundStyle(isSelected ? Palette.ink : Palette.ink3)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
          }
        }
        .padding(inset)
      }
    }
    .frame(height: 30)
  }
}

/// Minimal single-row mind-memory toggle with fixed height so toggling never shifts sheet layout.
private struct EraseMindRow: View {
  @Binding var erase: Bool

  var body: some View {
    HStack(alignment: .center, spacing: 12) {
      VStack(alignment: .leading, spacing: 2) {
        Text("抹除这几轮的心智记忆")
          .font(Typeface.ui(12.5, weight: .medium))
          .foregroundStyle(Palette.ink)
        Text(erase ? "彻底抹除这些轮次产生的记忆与心事" : "保留印象，仅降低这几轮的权重")
          .font(Typeface.ui(11))
          .foregroundStyle(Palette.ink3)
          .lineLimit(1)
          .contentTransition(.opacity)
          .animation(Motion.fade(0.16), value: erase)
      }
      Spacer(minLength: 8)
      Switch(isOn: $erase).accessibilityIdentifier("rewind.eraseMind")
    }
    .padding(.horizontal, 4)
    .padding(.top, 2)
  }
}
