import AppKit
import SwiftUI
import WivynKit

// MARK: Right Pane — Weightless Reading Dossier

struct NodePane: View {
  let detail: NodeDetail
  @Environment(Session.self) private var session
  @State private var showAllEvidence = false
  @State private var copied = false

  var body: some View {
    let node = detail.node
    let mind = session.mind
    let visibleEvidence = showAllEvidence ? detail.evidence : Array(detail.evidence.prefix(2))
    let hiddenEvidenceCount = max(0, detail.evidence.count - visibleEvidence.count)

    VStack(alignment: .leading, spacing: 0) {
      // Weightless pinned utility line (no tinted card background, no heavy divider)
      VStack(alignment: .leading, spacing: 6) {
        if !mind.trail.isEmpty {
          NativeScrollView(.horizontal, showsIndicators: false, tag: "mind-memory-trail") {
            HStack(spacing: 4) {
              ForEach(Array(mind.trail.enumerated()), id: \.offset) { index, crumb in
                Button {
                  mind.jumpBack(to: index)
                } label: {
                  HStack(spacing: 3) {
                    if index == 0 {
                      Image(systemName: "arrow.left").font(Typeface.ui(8.5, weight: .semibold))
                    }
                    Text(crumb.title).lineLimit(1)
                  }
                  .font(.system(size: Metrics.meta))
                  .foregroundStyle(Palette.wisteriaInk)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("mind.memory.crumb.\(index)")

                Text("›")
                  .font(.system(size: Metrics.meta))
                  .foregroundStyle(Palette.ink4)
              }
              Text(node.title)
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink4)
                .lineLimit(1)
            }
          }
          .transition(.mist(blur: 3, y: -2))
        }

        HStack(alignment: .center, spacing: 6) {
          Text(node.kind.word)
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
          Text("· " + node.source.word + " · " + MindWords.day(node.createdAt))
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink4)
            .lineLimit(1)

          if let scope = node.scope, !scope.isEmpty {
            let label = MindWords.scopeLabel(scope)
            Text("·").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
            if MindWords.isSandboxScope(scope) {
              Text(label).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
            } else {
              Button(label) {
                mind.scope = mind.scope == scope ? nil : scope
              }
              .buttonStyle(.plain)
              .font(.system(size: Metrics.meta, weight: mind.scope == scope ? .medium : .regular))
              .foregroundStyle(mind.scope == scope ? Palette.wisteriaInk : Palette.ink3)
              .help("点击按项目「\(label)」筛选左侧列表")
              .accessibilityIdentifier("mind.memory.scopeToggle")
            }
          }

          if node.rewound {
            Text("· 已回退").font(.system(size: Metrics.meta)).foregroundStyle(Palette.fog)
          }
          if node.status == .archived {
            Text("· 沉底").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
          }

          Spacer(minLength: 8)

          MindIconAction(
            symbol: copied ? "checkmark" : "doc.on.doc",
            active: copied,
            tone: copied ? Palette.moss : Palette.wisteriaInk,
            helpText: copied ? "已复制" : "复制这条记忆",
            accessibilityId: "mind.memory.copy"
          ) {
            copyNode(node)
          }

          MindQuietTextButton(
            title: "修订",
            tone: Palette.ink3,
            hoverTone: Palette.ink,
            disabled: node.kind == .episode || node.status != .active,
            accessibilityId: "mind.memory.revise"
          ) {
            mind.requestRevise(node)
          }
          .help(node.kind == .episode ? "经历是发生过的事，不能改写" : "改写这一条，旧的一版会留着")

          MindQuietTextButton(
            title: "遗忘",
            tone: Palette.ink3,
            hoverTone: Palette.roseInk,
            accessibilityId: "mind.memory.forget"
          ) {
            mind.requestForget(node)
          }
        }
      }
      .padding(.top, 18)
      .padding(.bottom, 12)
      .animation(Motion.spring(0.26) ?? Motion.leave, value: mind.trail.count)

      NativeScrollView(showsIndicators: false, tag: "mind-memory-detail") {
        VStack(alignment: .leading, spacing: 0) {
          Text(node.title)
            .font(Typeface.greeting(19))
            .tracking(0.4)
            .foregroundStyle(node.status == .active ? Palette.ink : Palette.ink3)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)

          // Borderless quiet obi band
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("书腰")
              .font(Typeface.label(10.5))
              .tracking(1.1)
              .foregroundStyle(Palette.wisteriaInk)
              .fixedSize()
            Text(node.whenToRecall)
              .font(.system(size: Metrics.ui))
              .foregroundStyle(Palette.ink2)
              .fixedSize(horizontal: false, vertical: true)
              .textSelection(.enabled)
          }
          .padding(.horizontal, 10)
          .padding(.vertical, 6.5)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(Palette.wisteriaSoft.opacity(0.42), in: .rect(cornerRadius: 6.5))
          .padding(.top, 12)
          .padding(.bottom, 16)

          Text(node.content)
            .font(.system(size: Metrics.body))
            .tracking(Metrics.bodyTracking)
            .lineSpacing(Metrics.bodyLeading)
            .foregroundStyle(Palette.inkBody)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)

          if node.status == .superseded, let newer = node.supersededBy {
            Banner(symbol: "arrow.triangle.2.circlepath", text: "这一条已经改写过，她现在记得的是新的一版。") {
              Button("看新的一版") { mind.select(newer, following: true) }.buttonStyle(QuietButton())
            }
            .padding(.top, 16)
          }

          if !detail.evidence.isEmpty {
            Rectangle()
              .fill(Palette.lineSoft)
              .frame(height: 0.5)
              .padding(.top, 24)
              .padding(.bottom, 14)

            HStack(alignment: .firstTextBaseline, spacing: 6) {
              Text("原话")
                .font(Typeface.label(Metrics.meta))
                .tracking(0.8)
                .foregroundStyle(Palette.ink3)
              MindCountLabel(text: "\(detail.evidence.count)")
              Spacer(minLength: 6)
              if detail.evidence.count > 2 {
                MindQuietTextButton(
                  title: showAllEvidence ? "收起" : "展开其余 \(hiddenEvidenceCount) 条",
                  tone: Palette.ink4,
                  hoverTone: Palette.wisteriaInk,
                  accessibilityId: "mind.memory.toggleEvidence"
                ) {
                  withAnimation(Motion.spring(0.26) ?? Motion.leave) { showAllEvidence.toggle() }
                }
              }
            }
            .padding(.bottom, 6)

            VStack(spacing: 0) {
              ForEach(Array(visibleEvidence.enumerated()), id: \.offset) { idx, evidence in
                EvidenceRow(evidence: evidence)
                if idx < visibleEvidence.count - 1 {
                  Rectangle().fill(Palette.lineSoft).frame(height: 0.5)
                }
              }
            }
          }

          if !detail.links.isEmpty {
            Rectangle()
              .fill(Palette.lineSoft)
              .frame(height: 0.5)
              .padding(.top, 22)
              .padding(.bottom, 14)

            HStack(alignment: .firstTextBaseline, spacing: 6) {
              Text("关联")
                .font(Typeface.label(Metrics.meta))
                .tracking(0.8)
                .foregroundStyle(Palette.ink3)
              MindCountLabel(text: "\(detail.links.count)")
            }
            .padding(.bottom, 4)

            VStack(spacing: 1) {
              ForEach(detail.links, id: \.self) { link in
                LinkRow(link: link)
              }
            }
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 6)
        .padding(.bottom, 48)
      }
    }
  }

  private func copyNode(_ node: NodeView) {
    let text = "\(node.title)\n书腰：\(node.whenToRecall)\n\n\(node.content)"
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    WivynSoundEngine.shared.trigger(.pulseTap)
    withAnimation(Motion.spring(0.24) ?? Motion.leave) { copied = true }
    Task { @MainActor in
      try? await Task.sleep(for: .seconds(1.5))
      withAnimation(Motion.leave) { copied = false }
    }
  }
}

private struct LinkRow: View {
  let link: NodeDetail.Link
  @Environment(Session.self) private var session

  var body: some View {
    Button { session.mind.select(link.other.id, following: true) } label: {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        HStack(spacing: 4) {
          Image(systemName: link.outgoing ? "arrow.up.right" : "arrow.down.left")
            .font(Typeface.ui(8, weight: .semibold))
            .foregroundStyle(Palette.wisteria.opacity(0.7))
          Text(link.edge.kind.word(outgoing: link.outgoing))
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink4)
        }
        .frame(width: 82, alignment: .leading)

        Text(link.other.title)
          .font(.system(size: Metrics.ui))
          .foregroundStyle(link.other.status == .active ? Palette.ink : Palette.ink3)
          .lineLimit(1)

        Spacer(minLength: 8)

        Text(link.other.kind.word)
          .font(Typeface.ui(10.5))
          .foregroundStyle(Palette.ink4)
      }
      .padding(.horizontal, 8)
      .frame(height: 28)
      .modifier(Haze(instant: true))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .padding(.horizontal, -8)
    .accessibilityIdentifier("mind.memory.link.\(link.other.id)")
  }
}

private struct EvidenceRow: View {
  let evidence: EvidenceView
  @Environment(Session.self) private var session

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("「" + evidence.quote + "」")
        .font(.system(size: Metrics.ui))
        .lineSpacing(3)
        .foregroundStyle(evidence.available ? Palette.ink2 : Palette.ink3)
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)

      HStack(alignment: .firstTextBaseline) {
        Text(evidence.role == .owner ? "你说" : "她说")
          .font(.system(size: Metrics.meta))
          .foregroundStyle(evidence.role == .owner ? Palette.wisteriaInk : Palette.ink4)
        Spacer(minLength: 8)
        if evidence.available {
          Button("原对话 ↗") { session.openEvidence(evidence) }
            .buttonStyle(.plain)
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
            .accessibilityIdentifier("mind.memory.evidence")
        } else {
          Text("原对话已不在").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
        }
      }
    }
    .padding(.vertical, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

// MARK: Forms

/// The form over the mind page: revising a node, forgetting one node, or batch forgetting selected nodes.
struct MindForm: View {
  @Environment(Session.self) private var session

  var body: some View {
    switch session.mind.form {
    case .revise(let node): ReviseForm(node: node)
    case .forget(let target): ForgetForm(target: target)
    case .forgetBatch(let targets): BatchForgetForm(targets: targets)
    case nil: EmptyView()
    }
  }
}

private struct ReviseForm: View {
  let node: NodeView
  @Environment(Session.self) private var session
  @State private var title = ""
  @State private var whenToRecall = ""
  @State private var content = ""
  @FocusState private var contentFocused: Bool

  private var changed: Bool { title != node.title || whenToRecall != node.whenToRecall || content != node.content }
  private var complete: Bool { ![title, whenToRecall, content].contains { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("修订这条\(node.kind.word)").font(Typeface.display(17)).tracking(0.5).foregroundStyle(Palette.ink)
      Text("修订会留下新的一版，旧的一版标为已改写；当时的原话都还在。").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
        .padding(.top, 6).padding(.bottom, 18)
      VStack(alignment: .leading, spacing: 14) {
        Labeled(label: "标题") {
          Field(prompt: "一句话说它是什么", text: $title, accessibilityId: "mind.memory.reviseTitle")
        }
        Labeled(label: "书腰", note: "她在什么时候该想起它") { Field(prompt: "比如：再说起周末徒步的时候", text: $whenToRecall) }
        Labeled(label: "内容") {
          TextEditor(text: $content)
            .font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
            .scrollContentBackground(.hidden)
            .focused($contentFocused)
            .frame(height: 112)
            .modifier(FieldRing(lit: contentFocused, height: nil))
            .animation(Motion.hoverOut, value: contentFocused)
        }
      }
      Hairline().padding(.top, 18).padding(.bottom, 12).padding(.horizontal, -22)
      HStack(spacing: 8) {
        if let refusal = session.mind.formError { FormRefusal(text: refusal) }
        Spacer(minLength: 0)
        Button("取消") { session.mind.form = nil }.buttonStyle(QuietButton())
        Button("保存修订") {
          session.mind.revise(
            node,
            title: title.trimmingCharacters(in: .whitespacesAndNewlines),
            whenToRecall: whenToRecall.trimmingCharacters(in: .whitespacesAndNewlines),
            content: content.trimmingCharacters(in: .whitespacesAndNewlines)
          )
        }
        .buttonStyle(PrimaryButton())
        .disabled(!changed || !complete)
        .opacity(changed && complete ? 1 : 0.45)
        .accessibilityIdentifier("mind.memory.reviseSave")
      }
    }
    .padding(.horizontal, 22)
    .padding(.top, 20)
    .padding(.bottom, 14)
    .frame(width: 460)
    .onAppear { (title, whenToRecall, content) = (node.title, node.whenToRecall, node.content) }
  }
}

private struct ForgetForm: View {
  let target: NodeSummary
  @Environment(Session.self) private var session

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("让她忘了「\(target.title)」？").font(Typeface.display(17)).tracking(0.5).foregroundStyle(Palette.ink)
        .fixedSize(horizontal: false, vertical: true)
      Text("这条记忆会摘掉，和它连着的关联、由它推出来的看法也一起拿掉。下一轮起，她就想不起来了。")
        .font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink2).lineSpacing(3)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, 12)
      Text("这一步不能撤回。原来的对话还在，她只是不再从里面记得这件事。")
        .font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).lineSpacing(2)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, 8)
      Hairline().padding(.top, 18).padding(.bottom, 12).padding(.horizontal, -22)
      HStack(spacing: 8) {
        if let refusal = session.mind.formError { FormRefusal(text: refusal) }
        Spacer(minLength: 0)
        Button("先不了") { session.mind.form = nil }.buttonStyle(QuietButton()).keyboardShortcut(.defaultAction)
        Button("遗忘") { withAnimation(Motion.spring(0.3) ?? Motion.leave) { session.mind.forget(target) } }
          .buttonStyle(DangerButton())
          .accessibilityIdentifier("mind.memory.confirmForget")
      }
    }
    .padding(.horizontal, 22)
    .padding(.top, 20)
    .padding(.bottom, 14)
    .frame(width: 440)
  }
}

private struct BatchForgetForm: View {
  let targets: [NodeSummary]
  @Environment(Session.self) private var session

  var body: some View {
    let preview = Array(targets.prefix(6))
    let rest = max(0, targets.count - preview.count)

    VStack(alignment: .leading, spacing: 0) {
      Text("让她忘掉选中的 \(targets.count) 条记忆？")
        .font(Typeface.display(17))
        .tracking(0.5)
        .foregroundStyle(Palette.ink)

      Text("这些记忆以及连着它们的关联和推论会一并摘掉。原来的对话仍会保留，但这一步不能撤回。")
        .font(.system(size: Metrics.ui))
        .foregroundStyle(Palette.ink2)
        .lineSpacing(3)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, 10)

      VStack(alignment: .leading, spacing: 5) {
        ForEach(preview, id: \.id) { item in
          HStack(spacing: 7) {
            Image(systemName: item.kind.symbol)
              .font(Typeface.ui(9.5, weight: .medium))
              .foregroundStyle(Palette.ink4)
              .frame(width: 14)
            Text(item.title)
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink)
              .lineLimit(1)
            Spacer(minLength: 6)
            Text(item.kind.word)
              .font(Typeface.ui(10))
              .foregroundStyle(Palette.ink4)
          }
        }
        if rest > 0 {
          Text("以及其余 \(rest) 条记忆…")
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink4)
            .padding(.top, 2)
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Palette.well, in: .rect(cornerRadius: 9))
      .padding(.top, 14)

      Hairline().padding(.top, 18).padding(.bottom, 12).padding(.horizontal, -22)

      HStack(spacing: 8) {
        if let refusal = session.mind.formError { FormRefusal(text: refusal) }
        Spacer(minLength: 0)
        Button("先不了") { session.mind.form = nil }
          .buttonStyle(QuietButton())
          .keyboardShortcut(.defaultAction)
          .disabled(session.mind.batchForgetting)
        Button {
          withAnimation(Motion.spring(0.3) ?? Motion.leave) {
            session.mind.forgetBatch(targets)
          }
        } label: {
          HStack(spacing: 6) {
            if session.mind.batchForgetting { Spinner(size: 10) }
            Text(session.mind.batchForgetting ? "正在遗忘…" : "确认遗忘 \(targets.count) 条")
          }
        }
        .buttonStyle(DangerButton())
        .disabled(session.mind.batchForgetting)
        .accessibilityIdentifier("mind.memory.confirmBatchForget")
      }
    }
    .padding(.horizontal, 22)
    .padding(.top, 20)
    .padding(.bottom, 14)
    .frame(width: 460)
  }
}

private struct FormRefusal: View {
  let text: String

  var body: some View {
    Text(text).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk).lineLimit(2)
      .transition(.mist(blur: 4, y: 3))
  }
}
