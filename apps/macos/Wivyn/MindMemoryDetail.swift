import AppKit
import SwiftUI
import WivynKit

// MARK: Right Pane — Sticky Header & Dossier

struct NodePane: View {
  let detail: NodeDetail
  @Environment(Session.self) private var session
  @State private var inspectorTab: InspectorTab = .all
  @State private var copied = false

  private enum InspectorTab: Hashable {
    case all, evidence, links
  }

  var body: some View {
    let node = detail.node
    let mind = session.mind

    VStack(spacing: 0) {
      VStack(alignment: .leading, spacing: 8) {
        if !mind.trail.isEmpty {
          ScrollView(.horizontal) {
            HStack(spacing: 4) {
              ForEach(Array(mind.trail.enumerated()), id: \.offset) { index, crumb in
                Button {
                  mind.jumpBack(to: index)
                } label: {
                  HStack(spacing: 4) {
                    if index == 0 {
                      Image(systemName: "arrow.left").font(Typeface.ui(8.5, weight: .semibold))
                    }
                    Text(crumb.title).lineLimit(1)
                  }
                  .font(.system(size: Metrics.meta))
                  .foregroundStyle(Palette.wisteriaInk)
                  .padding(.horizontal, 6)
                  .frame(height: 20)
                  .background(Palette.wisteriaSoft.opacity(0.75), in: .rect(cornerRadius: 5))
                }
                .buttonStyle(.plain)

                Image(systemName: "chevron.right")
                  .font(Typeface.ui(7.5, weight: .semibold))
                  .foregroundStyle(Palette.ink4)
              }
              Text(node.title)
                .font(.system(size: Metrics.meta, weight: .medium))
                .foregroundStyle(Palette.ink3)
                .lineLimit(1)
            }
          }
          .scrollIndicators(.never)
          .transition(.mist(blur: 4, y: -3))
        }

        HStack(alignment: .center, spacing: 7) {
          HStack(spacing: 4) {
            Image(systemName: node.kind.symbol)
              .font(Typeface.ui(9.5, weight: .medium))
            Text(node.kind.word)
              .font(.system(size: Metrics.meta, weight: .medium))
          }
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.horizontal, 7)
          .frame(height: 21)
          .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 5.5))

          Text(node.source.word + " · " + MindWords.day(node.createdAt))
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)

          if let scope = node.scope, !scope.isEmpty {
            let label = MindWords.scopeLabel(scope)
            if MindWords.isSandboxScope(scope) {
              Tag(text: label)
            } else {
              Button {
                mind.scope = mind.scope == scope ? nil : scope
              } label: {
                Tag(
                  text: label,
                  tone: mind.scope == scope ? Palette.wisteriaInk : Palette.ink2,
                  ground: mind.scope == scope ? Palette.wisteriaSoft : Palette.well
                )
              }
              .buttonStyle(.plain)
              .help("点击按项目「\(label)」筛选左侧列表")
            }
          }
          if node.rewound { Tag(text: "被回退过", tone: Palette.fog) }
          if node.status == .archived { Tag(text: "沉底了") }

          Spacer(minLength: 8)

          Button {
            copyNode(node)
          } label: {
            Image(systemName: copied ? "checkmark" : "doc.on.doc")
              .font(Typeface.ui(10.5, weight: .medium))
              .foregroundStyle(copied ? Palette.moss : Palette.ink3)
              .frame(width: 24, height: 24)
              .contentShape(.rect)
          }
          .buttonStyle(QuietButton())
          .help("复制这条记忆")

          Button("修订") { mind.requestRevise(node) }
            .buttonStyle(QuietButton())
            .disabled(node.kind == .episode || node.status != .active)
            .help(node.kind == .episode ? "经历是发生过的事，不能改写；不对的话可以让她忘了它" : "改写这一条，旧的一版会留着")

          Button("遗忘…") { mind.requestForget(node) }
            .buttonStyle(QuietButton())
            .accessibilityIdentifier("mind.memory.forget")
        }
      }
      .padding(.horizontal, 28)
      .padding(.vertical, 11)
      .background(Palette.paper.opacity(0.85))
      .animation(Motion.spring(0.28) ?? Motion.leave, value: mind.trail.count)

      Rectangle().fill(Palette.lineSoft).frame(height: 0.5)

      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          Text(node.title)
            .font(Typeface.greeting(19))
            .tracking(0.5)
            .foregroundStyle(node.status == .active ? Palette.ink : Palette.ink3)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)

          Obi(text: node.whenToRecall)
            .padding(.top, 14)
            .padding(.bottom, 18)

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
            .padding(.top, 18)
          }

          if !detail.links.isEmpty || !detail.evidence.isEmpty {
            Rectangle()
              .fill(Palette.lineSoft)
              .frame(height: 0.5)
              .padding(.top, 26)
              .padding(.bottom, 18)

            if !detail.links.isEmpty && !detail.evidence.isEmpty {
              HStack(spacing: 4) {
                MindFilterChip(title: "全部", active: inspectorTab == .all) {
                  withAnimation(Motion.spring(0.24) ?? Motion.leave) { inspectorTab = .all }
                }
                MindFilterChip(title: "原话证据 · \(detail.evidence.count)", active: inspectorTab == .evidence) {
                  withAnimation(Motion.spring(0.24) ?? Motion.leave) { inspectorTab = .evidence }
                }
                MindFilterChip(title: "关联记忆 · \(detail.links.count)", active: inspectorTab == .links) {
                  withAnimation(Motion.spring(0.24) ?? Motion.leave) { inspectorTab = .links }
                }
              }
              .padding(.bottom, 16)
            }

            if !detail.evidence.isEmpty && (inspectorTab == .all || inspectorTab == .evidence) {
              MindSection(title: "原话证据", note: "她从这些原话里记下了它") {
                VStack(spacing: 8) {
                  ForEach(Array(detail.evidence.enumerated()), id: \.offset) { _, evidence in
                    EvidenceRow(evidence: evidence)
                  }
                }
              }
            }

            if !detail.links.isEmpty && (inspectorTab == .all || inspectorTab == .links) {
              MindSection(title: "关联记忆", note: "点任意一条顺藤摸瓜") {
                VStack(spacing: 2) {
                  ForEach(detail.links, id: \.self) { link in
                    LinkRow(link: link)
                  }
                }
              }
            }
          }
        }
        .frame(maxWidth: 580, alignment: .leading)
        .padding(.horizontal, 28)
        .padding(.top, 22)
        .padding(.bottom, 44)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .scrollIndicators(.never)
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

/// 书腰: the band round a book that says what it is for. Here, when she should think of this.
private struct Obi: View {
  let text: String

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text("书腰")
        .font(Typeface.label(Metrics.meta))
        .tracking(2)
        .foregroundStyle(Palette.wisteriaInk)
      Text(text)
        .font(.system(size: Metrics.ui))
        .foregroundStyle(Palette.ink2)
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.wisteriaSoft.opacity(0.65), in: .rect(cornerRadius: 8))
    .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.petal.opacity(0.38), lineWidth: 0.5))
  }
}

private struct LinkRow: View {
  let link: NodeDetail.Link
  @Environment(Session.self) private var session

  var body: some View {
    Button { session.mind.select(link.other.id, following: true) } label: {
      HStack(spacing: 10) {
        HStack(spacing: 4) {
          Image(systemName: link.outgoing ? "arrow.up.right" : "arrow.down.left")
            .font(Typeface.ui(8.5, weight: .semibold))
            .foregroundStyle(Palette.wisteriaInk.opacity(0.8))
          Text(link.edge.kind.word(outgoing: link.outgoing))
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink3)
        }
        .frame(width: 104, alignment: .leading)

        Text(link.other.title)
          .font(.system(size: Metrics.ui))
          .foregroundStyle(link.other.status == .active ? Palette.ink : Palette.ink3)
          .lineLimit(1)

        Spacer(minLength: 8)

        Text(link.other.kind.word)
          .font(Typeface.ui(10.5))
          .foregroundStyle(Palette.ink4)
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .background(Palette.well, in: .rect(cornerRadius: 4.5))
      }
      .padding(.horizontal, 10)
      .frame(height: 32)
      .modifier(Haze(instant: true))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .padding(.horizontal, -10)
  }
}

private struct EvidenceRow: View {
  let evidence: EvidenceView
  @Environment(Session.self) private var session

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .firstTextBaseline) {
        Text(evidence.role == .owner ? "你说" : "她说")
          .font(Typeface.label(Metrics.meta))
          .tracking(1)
          .foregroundStyle(evidence.role == .owner ? Palette.wisteriaInk : Palette.ink3)
        Spacer(minLength: 8)
        if evidence.available {
          Button("回到那段对话") { session.openEvidence(evidence) }
            .buttonStyle(.plain)
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
            .accessibilityIdentifier("mind.memory.evidence")
        } else {
          Text("那段对话已经不在了").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
        }
      }
      Text("「" + evidence.quote + "」")
        .font(.system(size: Metrics.body))
        .lineSpacing(Metrics.bodyLeading - 1)
        .foregroundStyle(evidence.available ? Palette.ink2 : Palette.ink3)
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.well, in: .rect(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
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
        Labeled(label: "标题") { Field(prompt: "一句话说它是什么", text: $title) }
        Labeled(label: "书腰", note: "她在什么时候该想起它") { Field(prompt: "比如：再说起镰仓的时候", text: $whenToRecall) }
        Labeled(label: "内容") {
          TextEditor(text: $content)
            .font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
            .scrollContentBackground(.hidden)
            .focused($contentFocused)
            .frame(height: 112)
            .modifier(FieldRing(lit: contentFocused, height: nil))
        }
      }
      Hairline().padding(.top, 18).padding(.bottom, 12).padding(.horizontal, -22)
      HStack(spacing: 8) {
        if let refusal = session.mind.formError { FormRefusal(text: refusal) }
        Spacer(minLength: 0)
        Button("取消") { session.mind.form = nil }.buttonStyle(QuietButton())
        Button("保存修订") {
          session.mind.revise(node, title: title.trimmingCharacters(in: .whitespacesAndNewlines), whenToRecall: whenToRecall.trimmingCharacters(in: .whitespacesAndNewlines),
            content: content.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        .buttonStyle(PrimaryButton())
        .keyboardShortcut(.defaultAction)
        .disabled(!changed || !complete)
        .opacity(changed && complete ? 1 : 0.45)
      }
    }
    .padding(.horizontal, 22)
    .padding(.top, 20)
    .padding(.bottom, 14)
    .frame(width: 520)
    .onAppear { (title, whenToRecall, content) = (node.title, node.whenToRecall, node.content) }
  }
}

private struct ForgetForm: View {
  let target: NodeSummary
  @Environment(Session.self) private var session

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("让她忘了这件事？").font(Typeface.display(17)).tracking(0.5).foregroundStyle(Palette.ink)
      Text("「\(target.title)」会从她的记忆里摘掉，和它连着的关联、由它推出来的看法也一起拿掉。下一轮起，她就想不起来了。")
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
      .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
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
