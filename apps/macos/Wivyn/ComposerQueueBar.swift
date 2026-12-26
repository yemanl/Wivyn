import SwiftUI
import WivynKit

/// Pending messages queued behind an active turn, resting on the composer tray's upper lip.
struct ComposerQueueBar: View {
  let items: [QueuedInput]
  let onEdit: (QueuedInput) -> Void
  let onPromoteToSteer: (QueuedInput) -> Void
  let onRemove: (QueuedInput) -> Void

  var body: some View {
    if !items.isEmpty {
      VStack(alignment: .leading, spacing: 2) {
        header
        VStack(alignment: .leading, spacing: 1) {
          ForEach(items, id: \.requestId) { item in
            QueueRow(
              item: item,
              onEdit: { onEdit(item) },
              onPromoteToSteer: { onPromoteToSteer(item) },
              onRemove: { onRemove(item) }
            )
          }
        }
        .padding(.horizontal, 6)
        .padding(.bottom, 6)
      }
      .animation(Motion.reveal ?? Motion.leave, value: items)
    }
  }

  private var header: some View {
    HStack(spacing: 6) {
      Circle()
        .fill(Palette.wisteria)
        .frame(width: 5, height: 5)
      Text("排队中 · \(items.count)")
        .font(.system(size: Metrics.meta, weight: .medium))
        .monospacedDigit()
        .foregroundStyle(Palette.ink3)
        .contentTransition(.numericText(value: Double(items.count)))
        .animation(Motion.reveal ?? Motion.leave, value: items.count)
      Spacer(minLength: 8)
    }
    .padding(.horizontal, 14)
    .padding(.top, 7)
    .padding(.bottom, 3)
    .accessibilityElement(children: .combine)
    .accessibilityLabel("排队中，共 \(items.count) 条消息")
  }
}

private struct QueueRow: View {
  let item: QueuedInput
  let onEdit: () -> Void
  let onPromoteToSteer: () -> Void
  let onRemove: () -> Void

  @State private var hovered = false

  private var preview: String {
    item.message
      .replacingOccurrences(of: "\r\n", with: " ")
      .replacingOccurrences(of: "\n", with: " ")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var imageCount: Int { item.images ?? 0 }
  private var fileCount: Int { item.files?.count ?? 0 }
  private var attachmentCount: Int { imageCount + fileCount }

  private var attachmentSummary: String {
    var parts: [String] = []
    if imageCount > 0 { parts.append("\(imageCount) 张图片") }
    if fileCount > 0 { parts.append("\(fileCount) 个文件") }
    return parts.joined(separator: "、")
  }

  var body: some View {
    HStack(spacing: 7) {
      modeTag
      if !preview.isEmpty {
        Text(preview)
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.ink2)
          .lineLimit(1)
          .truncationMode(.tail)
      } else if attachmentCount > 0 {
        Text(attachmentSummary)
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.ink3)
          .lineLimit(1)
      }
      if !preview.isEmpty && attachmentCount > 0 {
        attachmentBadge
      }
      Spacer(minLength: 6)
      if item.source == nil {
        HStack(spacing: 2) {
          if item.mode == .followUp {
            QueueActionButton(
              symbol: "bolt",
              help: "改为插话",
              tint: Palette.wisteriaInk,
              action: onPromoteToSteer
            )
          }
          QueueActionButton(
            symbol: "pencil",
            help: "编辑",
            tint: Palette.ink2,
            action: onEdit
          )
          QueueActionButton(
            symbol: "xmark",
            help: "移出队列",
            tint: Palette.rose,
            action: onRemove
          )
        }
        .opacity(hovered ? 1 : 0.65)
      }
    }
    .padding(.horizontal, 8)
    .frame(height: 26)
    .background {
      RoundedRectangle(cornerRadius: Metrics.smallRadius)
        .fill(hovered ? Palette.hover : .clear)
    }
    .contentShape(.rect)
    .onHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
  }

  private var modeTag: some View {
    let isReport = item.source != nil
    let isSteer = !isReport && item.mode == .steer
    return Text(isReport ? "任务汇报" : isSteer ? "插话" : "排队")
      .font(Typeface.ui(10.5, weight: .medium))
      .foregroundStyle(isSteer ? Palette.wisteriaInk : Palette.ink3)
      .padding(.horizontal, 6)
      .padding(.vertical, 1.5)
      .background {
        Capsule().fill(isSteer ? Palette.wisteriaSoft : Palette.surface)
        if !isSteer {
          Capsule().strokeBorder(Palette.line, lineWidth: 0.5)
        }
      }
  }

  private var attachmentBadge: some View {
    HStack(spacing: 2.5) {
      WivynIcon(imageCount > 0 && fileCount == 0 ? .image : .paperclip, size: 11.5, color: Palette.ink4, background: Palette.well)
      Text("\(attachmentCount)")
        .font(.system(size: Metrics.meta).monospacedDigit())
    }
    .foregroundStyle(Palette.ink4)
    .help(attachmentSummary)
    .accessibilityLabel(attachmentSummary)
  }
}

private struct QueueActionButton: View {
  let symbol: String
  let help: String
  let tint: Color
  let action: () -> Void

  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      WivynIcon(
        WivynIconMapper.lineName(for: symbol),
        size: 12.5,
        color: hovered ? tint : Palette.ink3,
        background: hovered ? Palette.select : Palette.surface,
        active: hovered
      )
      .frame(width: 20, height: 20)
        .background {
          RoundedRectangle(cornerRadius: 5)
            .fill(hovered ? Palette.select.opacity(0.6) : .clear)
        }
        .contentShape(.rect)
    }
    .buttonStyle(Squish())
    .onHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .help(help)
    .accessibilityLabel(help)
  }
}
