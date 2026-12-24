import AppKit
import SwiftUI
import WivynKit

/// Caps a child's proposed width at `maxWidth` while shrink-wrapping to its natural width when narrower.
/// SwiftUI's `.frame(maxWidth:)` expands to fill the proposal inside an `HStack` with `Spacer`, which would push
/// sibling controls (like the owner rewind button) away from short bubbles.
private struct MaxWidthLayout: Layout {
  let maxWidth: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let child = subviews.first else { return .zero }
    let cappedWidth = proposal.width.map { min($0, maxWidth) } ?? maxWidth
    return child.sizeThatFits(ProposedViewSize(width: cappedWidth, height: proposal.height))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    guard let child = subviews.first else { return }
    child.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }
}

/// The owner's text bubble surface, shared between the transcript row and the in-flight send overlay.
struct OwnerTextBubble: View {
  @Environment(\.colorScheme) private var colorScheme
  let text: String
  var drawSurface: Bool = true
  var personalBubble: BubbleGroupEdges? = nil

  var body: some View {
    if personalBubble != nil {
      MaxWidthLayout(maxWidth: PersonalConversationLayout.ownerMaxBubbleWidth) {
        bubbleContent
      }
    } else {
      bubbleContent
    }
  }

  private var bubbleContent: some View {
    let isDark = colorScheme == .dark
    return Text(text)
      .font(Typeface.ui(Metrics.body))
      // PingFang SC 13pt natural line height is ~18pt; +5pt gives ~23pt airy spacing matching Prose.
      .lineSpacing(Metrics.bodyLeading)
      .tracking(Metrics.bodyTracking)
      .foregroundStyle(Palette.inkBody)
      .textSelection(.enabled)
      .accessibilityIdentifier("transcript.owner")
      .padding(.horizontal, 14)
      .padding(.vertical, 9.5)
      .background {
        if drawSurface {
          if let edges = personalBubble {
            let shape = PersonalBubbleShape(sender: .owner, edges: edges)
            shape
              .fill(isDark ? Palette.select : Palette.wisteriaSoft)
              .overlay(
                shape.strokeBorder(
                  Palette.petal.opacity(isDark ? 0.34 : 0.24),
                  lineWidth: 0.5
                )
              )
          } else {
            RoundedRectangle(cornerRadius: Metrics.radius)
              .fill(Palette.wisteriaSoft)
              .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line.opacity(0.55), lineWidth: 0.5))
          }
        }
      }
  }
}

/// A standalone file or folder card sent by the owner, matching the composer tray's visual grammar.
private struct OwnerAttachmentCard: View {
  let path: String
  @State private var hovered = false

  private var isFolder: Bool { path.hasSuffix("/") }
  private var cleanedPath: String { isFolder && path != "/" ? String(path.dropLast()) : path }
  private var fileURL: URL { URL(filePath: cleanedPath) }
  private var displayName: String {
    let leaf = fileURL.lastPathComponent
    return leaf.isEmpty ? path : leaf
  }
  private var kindLabel: String {
    if isFolder { return "文件夹" }
    let ext = (displayName as NSString).pathExtension.uppercased()
    return ext.isEmpty ? "文件" : "\(ext) 文件"
  }

  var body: some View {
    Button {
      openFile()
    } label: {
      HStack(spacing: 9) {
        WivynIcon(
          isFolder ? .folder : WivynIconMapper.lineName(for: fileSymbol(for: displayName)),
          size: 14,
          color: Palette.wisteriaInk,
          emphasized: true,
          background: Palette.wisteriaSoft,
          active: hovered
        )
        .frame(width: 28, height: 28)
        .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 7))

        MaxWidthLayout(maxWidth: 260) {
          VStack(alignment: .leading, spacing: 1.5) {
            Text(displayName)
              .font(.system(size: Metrics.label, weight: .medium))
              .foregroundStyle(Palette.ink)
              .lineLimit(1)
              .truncationMode(.middle)
            Text(kindLabel)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
          }
        }
      }
      .padding(.leading, 8)
      .padding(.trailing, 12)
      .padding(.vertical, 7)
      .background(hovered ? Palette.hover : Palette.surface, in: .rect(cornerRadius: Metrics.radius))
      .overlay(
        RoundedRectangle(cornerRadius: Metrics.radius)
          .strokeBorder(hovered ? Palette.line2 : Palette.line, lineWidth: 0.5)
      )
      .contentShape(.rect(cornerRadius: Metrics.radius))
    }
    .buttonStyle(.plain)
    .scrollSafeHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .scrollSafeHelp(path)
    .contextMenu {
      Button("打开", systemImage: "arrow.up.forward.app") {
        openFile()
      }
      Button("在访达中显示", systemImage: "folder") {
        ImageCache.revealOrOpen(fileURL)
      }
      Button("复制路径", systemImage: "doc.on.doc") {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(cleanedPath, forType: .string)
      }
    }
    .accessibilityLabel("\(kindLabel) \(displayName)")
    .accessibilityIdentifier("transcript.owner.file")
  }

  private func openFile() {
    if FileManager.default.fileExists(atPath: cleanedPath) {
      NSWorkspace.shared.open(fileURL)
    } else {
      ImageCache.revealOrOpen(fileURL)
    }
  }
}

/// Fallback badge for older transcript turns that only recorded an image count without local paths.
private struct OwnerFallbackImagePill: View {
  let count: Int

  var body: some View {
    HStack(spacing: 5) {
      WivynIcon(.image, size: 13, color: Palette.wisteriaInk, emphasized: true, background: Palette.surface)
      Text("\(count) 张图片")
        .font(.system(size: Metrics.label, weight: .medium))
        .foregroundStyle(Palette.ink2)
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 6)
    .background(Palette.surface, in: .rect(cornerRadius: Metrics.radius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line, lineWidth: 0.5))
  }
}

/// The owner's turn on the right: standalone images, standalone file cards, and the tinted text bubble stacked cleanly.
struct OwnerMessage: View {
  let message: TranscriptItem.Message
  var personalBubble: BubbleGroupEdges? = nil
  var canRewind = false
  var trackFlight = false
  var hiddenForFlight = false
  var onBubbleFrame: (CGRect) -> Void = { _ in }
  var onRewind: () -> Void = {}
  var onFork: () -> Void = {}
  var onQuote: () -> Void = {}
  @State private var hovered = false

  private var imageCount: Int { message.images ?? 0 }
  private var imagePaths: [String] { message.imagePaths ?? [] }
  private var files: [String] { message.files ?? [] }

  var body: some View {
    HStack(alignment: .bottom, spacing: 8) {
      Spacer(minLength: 72)
      if canRewind {
        Button(action: onRewind) {
          WivynIcon(.undo2, size: 13, color: Palette.ink3, background: Palette.surface, active: hovered)
            .frame(width: 24, height: 24)
            .background(Palette.surface.opacity(hovered ? 1 : 0), in: .rect(cornerRadius: 6))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        // Faint but visible at rest: a hover-only control was never found (WIVYN-118).
        .opacity(hovered ? 1 : 0.32)
        .padding(.bottom, 4.5)
        .scrollSafeHelp("回退到此轮之前…")
        .accessibilityLabel("回退到此轮之前")
        .accessibilityIdentifier("transcript.rewind.\(message.requestId ?? "")")
      }
      VStack(alignment: .trailing, spacing: 6) {
        if !imagePaths.isEmpty {
          OwnerImageThumbnails(paths: imagePaths)
            .opacity(hiddenForFlight ? 0 : 1)
            .animation(Motion.fade(0.16), value: hiddenForFlight)
        } else if imageCount > 0 {
          OwnerFallbackImagePill(count: imageCount)
            .opacity(hiddenForFlight ? 0 : 1)
            .animation(Motion.fade(0.16), value: hiddenForFlight)
        }

        if !files.isEmpty {
          VStack(alignment: .trailing, spacing: 5) {
            ForEach(Array(files.enumerated()), id: \.offset) { _, path in
              OwnerAttachmentCard(path: path)
            }
          }
          .opacity(hiddenForFlight ? 0 : 1)
          .animation(Motion.fade(0.16), value: hiddenForFlight)
        }

        if !message.text.isEmpty {
          OwnerTextBubble(text: message.text, personalBubble: personalBubble)
            .opacity(hiddenForFlight ? 0 : 1)
            .background {
              if trackFlight {
                ScreenRectProbe { screenRect in
                  onBubbleFrame(screenRect)
                }
                .allowsHitTesting(false)
              }
            }
        }

        if !message.text.isEmpty {
          LinkPreviewStrip(text: message.text, alignment: .trailing, maxWidth: 420).equatable()
            .opacity(hiddenForFlight ? 0 : 1)
        }
      }
      .contextMenu {
        if !message.text.isEmpty {
          Button("引用到输入框", systemImage: "text.quote", action: onQuote)
        }
        if canRewind {
          Button("从此处分叉对话", systemImage: "arrow.triangle.branch", action: onFork)
          Button("回退到此轮之前…", systemImage: "arrow.uturn.backward", action: onRewind)
        }
      }
    }
    .scrollSafeHover { hovered = $0 }
    .animation(Motion.hoverOut, value: hovered)
  }
}

/// Where the composer would be under one of her explorations: one line saying whose it is.
struct ExplorationNote: View {
  var body: some View {
    HStack(spacing: 6) {
      WivynIcon(WivynIconMapper.lineName(for: ChangesetOrigin.explore.symbol), size: 12.5, color: Palette.wisteriaInk, background: Palette.paper)
      Text("这是她自己出门去弄明白的事，在这里只能看。")
        .font(.system(size: Metrics.label))
        .foregroundStyle(Palette.ink3)
    }
    .frame(maxWidth: .infinity, minHeight: 32)
    .accessibilityElement(children: .combine)
  }
}

struct OlderHistoryHeader: View {
  let loading: Bool
  let action: () -> Void

  var body: some View {
    HStack {
      Spacer(minLength: 0)
      if loading {
        HStack(spacing: 6) {
          Spinner(size: 10)
          Text("正在加载更早的消息…")
            .font(.system(size: Metrics.label))
            .foregroundStyle(Palette.ink3)
        }
        .frame(height: 26)
      } else {
        Button("加载更早的消息", action: action)
          .buttonStyle(QuietButton())
          .accessibilityIdentifier("conversation.loadOlder")
      }
      Spacer(minLength: 0)
    }
    .padding(.bottom, 4)
  }
}
