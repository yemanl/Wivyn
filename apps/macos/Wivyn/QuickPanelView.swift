import AppKit
import SwiftUI
import WivynKit

struct QuickPanelView: View {
  @Environment(Session.self) private var session
  @Bindable var model: QuickPanelModel
  @State private var replyScrollProxy = NativeScrollProxy()
  let onSend: (Bool) -> Void
  let onDismiss: () -> Void
  let onImportClipboard: () -> Void
  let onCaptureScreen: () -> Void
  let onCaptureContextWindow: () -> Void
  let onInsertSelectedText: () -> Void
  let onOpenMain: (ConversationId?) -> Void
  let onCopyReply: (String) -> Void
  let onClearReply: () -> Void

  private var currentConversationTitle: String? {
    guard let id = session.selection else { return nil }
    return session.conversations.first { $0.conversationId == id && !$0.archived }?.title
  }

  private struct InlineReplySnapshot {
    let text: String
    let isWorking: Bool
    let statusLabel: String
    let hasError: Bool
  }

  private var inlineReply: InlineReplySnapshot? {
    guard let replyId = model.replyConversationId else { return nil }
    let isWorking = session.isConversationWorking(replyId)

    let relevantItems: [TranscriptItem]
    if session.selection == replyId {
      if let baseline = model.replyBaselineSeq {
        relevantItems = session.conversation.items.filter { $0.seq > baseline || $0.live }
      } else {
        relevantItems = session.conversation.items
      }
    } else {
      relevantItems = []
    }

    var assistantChunks: [String] = []
    var activeToolName: String?
    var hasReasoning = false
    var hasError = false

    for item in relevantItems {
      switch item {
      case .message(let msg) where msg.role == .wivyn:
        let trimmed = msg.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { assistantChunks.append(msg.text) }
      case .partial(let partial):
        let trimmed = partial.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { assistantChunks.append(partial.text) }
      case .tool(let tool):
        if tool.live || tool.status == .running {
          activeToolName = tool.name
        }
      case .reasoning:
        hasReasoning = true
      case .error:
        hasError = true
      case .message:
        break
      }
    }

    let combinedText = assistantChunks.joined(separator: "\n\n")
      .trimmingCharacters(in: .whitespacesAndNewlines)

    let statusLabel: String
    if isWorking {
      if !combinedText.isEmpty {
        statusLabel = "正在回复…"
      } else if let activeToolName {
        statusLabel = "正在使用 \(activeToolName)…"
      } else if hasReasoning {
        statusLabel = "正在思考…"
      } else {
        statusLabel = "思考中…"
      }
    } else if hasError && combinedText.isEmpty {
      statusLabel = "回复出错"
    } else {
      statusLabel = "已回复"
    }

    return InlineReplySnapshot(
      text: combinedText,
      isWorking: isWorking,
      statusLabel: statusLabel,
      hasError: hasError
    )
  }

  private var ambientWhisper: QuickPanelWhisper? {
    QuickPanelWhisper.resolve(session: session, model: model)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if let whisper = ambientWhisper {
        QuickPanelWhisperStrip(
          whisper: whisper,
          onReply: {
            withAnimation(Motion.spring(0.26) ?? Motion.leave) {
              if model.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !whisper.replyPrompt.isEmpty {
                model.text = whisper.replyPrompt
              }
              model.dismissedWhisperKey = whisper.key
              model.focusTrigger &+= 1
            }
            if let reminderId = whisper.reminderId { session.dismissReminder(reminderId) }
            WivynSoundEngine.shared.trigger(.quoteTuck)
          },
          onDismiss: {
            withAnimation(Motion.spring(0.26) ?? Motion.leave) {
              model.dismissedWhisperKey = whisper.key
            }
            if let reminderId = whisper.reminderId { session.dismissReminder(reminderId) }
            WivynSoundEngine.shared.trigger(.pulseTap)
          }
        )
        .transition(.asymmetric(
          insertion: .mist(blur: 4, scale: 0.985, y: -4),
          removal: .mist(blur: 3, scale: 0.985, y: -4)
        ))
      }
      header
      if let context = model.frontmostContext {
        contextPill(context)
      }
      if !model.attachments.isEmpty {
        attachmentStrip
      }
      QuickInputTextView(
        text: $model.text,
        focusTrigger: model.focusTrigger,
        placeholder: "随时问我一句…（↩ 面板内回复，⌘↩ 发送并打开窗口）",
        onSubmit: { openWindow in onSend(openWindow) },
        onEscape: onDismiss,
        onPasteAttachments: { items in model.addAttachments(items) }
      )
      .frame(minHeight: 38, maxHeight: 140)

      if let notice = model.notice {
        Text(notice)
          .font(Typeface.ui(11.5))
          .foregroundStyle(Palette.roseInk)
          .padding(.horizontal, 2)
      }

      footer

      if let replyId = model.replyConversationId, let reply = inlineReply {
        inlineReplySection(reply, conversationId: replyId)
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 14)
    .frame(width: 560)
    .background(Palette.surface, in: .rect(cornerRadius: 16))
    .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Palette.line2, lineWidth: 0.75))
    .animation(Motion.spring(0.28) ?? Motion.leave, value: ambientWhisper)
    .onExitCommand { onDismiss() }
  }

  private func contextPill(_ context: FrontmostContext) -> some View {
    HStack(spacing: 6) {
      WivynIcon(.appWindowMac, size: 13, color: Palette.wisteriaInk, background: Palette.well)

      HStack(spacing: 4) {
        Text(context.appName)
          .font(Typeface.ui(11, weight: .medium))
          .foregroundStyle(Palette.ink2)
          .lineLimit(1)
        if let title = context.windowTitle, !title.isEmpty {
          Text("·")
            .font(Typeface.ui(11))
            .foregroundStyle(Palette.ink4)
          Text(title)
            .font(Typeface.ui(11))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
            .truncationMode(.tail)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      if let selected = context.selectedText, !selected.isEmpty {
        Button {
          onInsertSelectedText()
        } label: {
          WivynIconLabel(title: "带入选中", icon: .textQuote, size: 12.5, color: Palette.wisteriaInk)
            .font(Typeface.ui(11, weight: .medium))
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 6))
        }
        .buttonStyle(.plain)
      }

      if context.windowID != nil {
        Button {
          onCaptureContextWindow()
        } label: {
          HStack(spacing: 4) {
            if model.capturingWindow {
              Spinner(size: 10)
            } else {
              WivynIcon(.appWindowMac, size: 12.5, color: Palette.ink2, background: Palette.surface)
            }
            Text("截窗口")
              .font(Typeface.ui(11, weight: .medium))
          }
          .foregroundStyle(Palette.ink2)
          .padding(.horizontal, 7)
          .padding(.vertical, 3)
          .background(Palette.surface.opacity(0.9), in: .rect(cornerRadius: 6))
        }
        .buttonStyle(.plain)
        .disabled(model.capturingWindow)
      }

      Button {
        model.frontmostContext = nil
      } label: {
        WivynIcon(.x, size: 11, color: Palette.ink4, background: Palette.well)
          .frame(width: 18, height: 18)
      }
      .buttonStyle(.plain)
      .help("忽略当前应用上下文")
    }
    .padding(.horizontal, 9)
    .padding(.vertical, 5)
    .background(Palette.well.opacity(0.65), in: .rect(cornerRadius: 8))
  }

  private func inlineReplySection(_ reply: InlineReplySnapshot, conversationId: ConversationId) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Hairline()

      HStack(spacing: 6) {
        if reply.isWorking {
          Spinner(size: 11)
        } else {
          WivynIcon(
            reply.hasError && reply.text.isEmpty ? .circleAlert : .sparkle,
            size: 13,
            color: reply.hasError && reply.text.isEmpty ? Palette.rose : Palette.wisteria,
            emphasized: true,
            background: Palette.surface
          )
        }
        Text(reply.statusLabel)
          .font(Typeface.ui(11, weight: .medium))
          .foregroundStyle(reply.hasError && reply.text.isEmpty ? Palette.roseInk : Palette.ink3)
        Spacer(minLength: 8)
      }

      NativeScrollView(.vertical, showsIndicators: true, shrinkToFit: true, proxy: replyScrollProxy, tag: "quick-panel-reply") {
        VStack(alignment: .leading, spacing: 0) {
          if !reply.text.isEmpty {
            Text(reply.text)
              .font(.system(size: Metrics.body))
              .lineSpacing(Metrics.bodyLeading)
              .tracking(Metrics.bodyTracking)
              .foregroundStyle(Palette.ink)
              .textSelection(.enabled)
              .frame(maxWidth: .infinity, alignment: .leading)
          } else if reply.hasError {
            Text("回复出错了，可以在主窗口查看详情。")
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.roseInk)
              .frame(maxWidth: .infinity, alignment: .leading)
          } else if reply.isWorking {
            Text("正在组织回复…")
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink4)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
        .padding(.vertical, 2)
      }
      .frame(minHeight: 36, maxHeight: 240)
      .onChange(of: reply.text) { _, _ in
        replyScrollProxy.scrollToBottom(animated: false)
      }

      HStack(spacing: 6) {
        Button {
          onCopyReply(reply.text)
        } label: {
          WivynIconLabel(
            title: model.copiedReply ? "已复制" : "复制",
            icon: model.copiedReply ? .check : .copy,
            size: 12.5,
            color: model.copiedReply ? Palette.moss : (reply.text.isEmpty ? Palette.ink4 : Palette.ink3)
          )
          .font(Typeface.ui(11))
          .padding(.horizontal, 7)
          .padding(.vertical, 4)
          .background(Palette.well.opacity(0.75), in: .rect(cornerRadius: 6))
        }
        .buttonStyle(.plain)
        .disabled(reply.text.isEmpty)

        Button {
          onOpenMain(conversationId)
        } label: {
          WivynIconLabel(title: "在主窗口打开", icon: .appWindowMac, size: 12.5, color: Palette.ink3)
            .font(Typeface.ui(11))
            .padding(.horizontal, 7)
            .padding(.vertical, 4)
            .background(Palette.well.opacity(0.75), in: .rect(cornerRadius: 6))
        }
        .buttonStyle(.plain)

        Spacer(minLength: 8)

        Button {
          onClearReply()
        } label: {
          Text("继续问")
            .font(Typeface.ui(11, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 6))
        }
        .buttonStyle(.plain)
      }
    }
  }

  private var header: some View {
    HStack(spacing: 8) {
      HStack(spacing: 5) {
        WivynIcon(.sparkle, size: 13.5, color: Palette.wisteria, emphasized: true, background: Palette.surface)
        Text(session.runtimePaths.channel.productName)
          .font(Typeface.name(13, weight: .semibold))
          .foregroundStyle(Palette.ink)
      }

      targetChips

      Spacer(minLength: 8)

      Button {
        onOpenMain(model.replyConversationId)
      } label: {
        HStack(spacing: 4) {
          WivynIcon(.appWindowMac, size: 12.5, color: Palette.ink3, background: Palette.well)
          Text("主窗口")
            .font(Typeface.ui(11))
        }
        .foregroundStyle(Palette.ink3)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(Palette.well, in: .rect(cornerRadius: 7))
      }
      .buttonStyle(.plain)
    }
  }

  private var targetChips: some View {
    HStack(spacing: 4) {
      if let title = currentConversationTitle {
        targetChip(
          label: title,
          selected: !model.targetNewConversation,
          action: { model.targetNewConversation = false }
        )
      }
      targetChip(
        label: "新对话",
        selected: model.targetNewConversation || currentConversationTitle == nil,
        action: { model.targetNewConversation = true }
      )
    }
  }

  private func targetChip(label: String, selected: Bool, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      ViewThatFits(in: .horizontal) {
        Text(label).fixedSize()
        Text(label)
          .lineLimit(1)
          .truncationMode(.tail)
          .frame(maxWidth: 150, alignment: .leading)
      }
      .font(Typeface.ui(11, weight: selected ? .medium : .regular))
      .foregroundStyle(selected ? Palette.wisteriaInk : Palette.ink3)
      .padding(.horizontal, 8)
      .padding(.vertical, 3.5)
      .background(selected ? Palette.wisteriaSoft : Palette.well.opacity(0.65), in: .rect(cornerRadius: 7))
    }
    .buttonStyle(.plain)
  }

  private var attachmentStrip: some View {
    NativeScrollView(.horizontal, showsIndicators: false, tag: "quick-panel-attachments") {
      HStack(spacing: 8) {
        ForEach(model.attachments) { item in
          HStack(spacing: 6) {
            if let image = item.image {
              Image(nsImage: image)
                .resizable()
                .scaledToFill()
                .frame(width: 28, height: 28)
                .clipShape(.rect(cornerRadius: 5))
            } else {
              WivynIcon(WivynIconMapper.lineName(for: item.symbol), size: 13.5, color: Palette.ink3, background: Palette.well)
                .frame(width: 24, height: 24)
            }
            ViewThatFits(in: .horizontal) {
              Text(item.name).fixedSize()
              Text(item.name)
                .lineLimit(1)
                .truncationMode(.middle)
                .frame(maxWidth: 120, alignment: .leading)
            }
            .font(Typeface.ui(11.5))
            .foregroundStyle(Palette.ink2)
            Button {
              model.removeAttachment(item.id)
            } label: {
              WivynIcon(.x, size: 11, color: Palette.ink4, background: Palette.well)
            }
            .buttonStyle(.plain)
          }
          .padding(.horizontal, 8)
          .padding(.vertical, 5)
          .background(Palette.well, in: .rect(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.line, lineWidth: 0.5))
        }
      }
    }
  }

  private var footer: some View {
    HStack(spacing: 8) {
      Button {
        onImportClipboard()
      } label: {
        WivynIconLabel(title: "带入剪贴板", icon: .clipboardPaste, size: 13, color: Palette.ink2)
          .font(Typeface.ui(11.5))
          .padding(.horizontal, 9)
          .padding(.vertical, 5)
          .background(Palette.well, in: .rect(cornerRadius: 7))
      }
      .buttonStyle(.plain)

      Button {
        onCaptureScreen()
      } label: {
        WivynIconLabel(title: "截图", icon: .camera, size: 13, color: Palette.ink2)
          .font(Typeface.ui(11.5))
          .padding(.horizontal, 9)
          .padding(.vertical, 5)
          .background(Palette.well, in: .rect(cornerRadius: 7))
      }
      .buttonStyle(.plain)

      Spacer(minLength: 8)

      Text("Esc 收起")
        .font(Typeface.ui(11))
        .foregroundStyle(Palette.ink4)

      Button {
        onSend(false)
      } label: {
        HStack(spacing: 4) {
          if model.sending {
            ProgressView()
              .controlSize(.mini)
          } else {
            WivynIcon(.arrowUp, size: 13, color: model.hasContent && !model.sending ? Palette.thumb : Palette.ink4, strokeWidth: 2.0, background: model.hasContent && !model.sending ? Palette.wisteria : Palette.well)
          }
          Text("发送")
            .font(Typeface.ui(11.5, weight: .medium))
        }
        .foregroundStyle(model.hasContent && !model.sending ? Palette.thumb : Palette.ink4)
        .padding(.horizontal, 11)
        .padding(.vertical, 5.5)
        .background(
          model.hasContent && !model.sending ? Palette.wisteria : Palette.well,
          in: .rect(cornerRadius: 8)
        )
      }
      .buttonStyle(.plain)
      .disabled(!model.hasContent || model.sending)
    }
  }
}

/// IME-safe multiline input view for the floating quick panel.
