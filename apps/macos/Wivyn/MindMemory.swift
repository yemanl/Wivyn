import SwiftUI
import WivynKit

/// 记忆: what she remembers, one node at a time. On the left a search and the nodes; on the right the open one: what
/// it is and where it came from, its 书腰 (when she should think of it), what it says, what it is tied to, and the
/// very words it was taken from. The owner can revise a node or have her forget it.
struct MemoryFacet: View {
  @Environment(Session.self) private var session

  var body: some View {
    let mind = session.mind
    if mind.nodes.isEmpty && mind.query.isEmpty && mind.kind == nil {
      MindColumn {
        EmptyNote(title: "她还没记住什么", note: "你和她说过的事、她看到和想通的事，会一条条出现在这里。\n每一条都能追到当时的原话。") { EmptyView() }
      }
    } else {
      HStack(spacing: 0) {
        NodeList().frame(width: 280)
        Rectangle().fill(Palette.lineSoft).frame(width: 0.5).padding(.vertical, 12)
        Group {
          if let detail = mind.detail {
            NodePane(detail: detail).id(detail.node.id)
              .transition(.asymmetric(insertion: .mist(blur: 5, scale: 0.995), removal: .opacity.animation(Motion.leave)))
          } else {
            Color.clear
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(Motion.spring(0.3) ?? Motion.leave, value: mind.detail?.node.id)
      }
    }
  }
}

// MARK: The list

private struct NodeList: View {
  @Environment(Session.self) private var session
  @FocusState private var listFocused: Bool

  var body: some View {
    @Bindable var mind = session.mind
    VStack(alignment: .leading, spacing: 8) {
      Field(prompt: "搜她记得的事", text: $mind.query, accessibilityId: "mind.memory.search")
        .onSubmit { listFocused = true }
      Choice(options: [NodeKind?.none] + NodeKind.allCases.map { $0 }, selection: $mind.kind) { Text($0?.word ?? "全部") }
      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 1) {
            ForEach(mind.nodes, id: \.id) { node in
              NodeRow(node: node).id(node.id)
                .onAppear { if node.id == mind.nodes.last?.id { mind.findMoreNodes() } }
            }
            if mind.nodes.isEmpty {
              Text("没有找到。换个说法试试。").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3).padding(.horizontal, 10).padding(.top, 8)
            }
          }
          .modifier(SlipTrack())
          .padding(.bottom, 12)
          .animation(Motion.reveal, value: mind.nodes.map(\.id))
        }
        .scrollIndicators(.never)
        .onChange(of: mind.selected) { _, id in
          guard let id else { return }
          withAnimation(Motion.reveal) { proxy.scrollTo(id) }
        }
      }
      .focusable()
      .focused($listFocused)
      .focusEffectDisabled()
      .onKeyPress(.upArrow) { mind.step(-1); return .handled }
      .onKeyPress(.downArrow) { mind.step(1); return .handled }
    }
    .padding(.horizontal, 12)
    .padding(.top, 8)
    .background { Button("搜索") { mind.facet = .memory }.keyboardShortcut("f").opacity(0).accessibilityHidden(true) }
  }
}

private struct NodeRow: View {
  let node: NodeSummary
  @Environment(Session.self) private var session

  var body: some View {
    let selected = session.mind.selected == node.id
    let faded = node.status != .active
    Button { session.mind.select(node.id) } label: {
      VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 6) {
          Text(node.title).font(.system(size: Metrics.ui)).foregroundStyle(faded ? Palette.ink3 : Palette.ink).lineLimit(1)
          Spacer(minLength: 4)
          if node.rewound { Image(systemName: "arrow.uturn.backward").font(.system(size: 8.5, weight: .semibold)).foregroundStyle(Palette.fog).help("被回退过") }
          if node.status == .superseded { Text("已改写").font(.system(size: 10)).foregroundStyle(Palette.ink4) }
          if node.status == .archived { Text("沉底").font(.system(size: 10)).foregroundStyle(Palette.ink4) }
        }
        Text(node.whenToRecall).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3).lineLimit(1)
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 7)
      .frame(maxWidth: .infinity, alignment: .leading)
      .modifier(Haze(active: !selected, instant: true))
      .slipMark(selected ? node.id : nil)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

// MARK: The open node

private struct NodePane: View {
  let detail: NodeDetail
  @Environment(Session.self) private var session

  var body: some View {
    let node = detail.node
    let mind = session.mind
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if let back = mind.trail.last {
          Button { mind.back() } label: {
            HStack(spacing: 5) {
              Image(systemName: "arrow.left").font(.system(size: 9, weight: .semibold))
              Text("回到「\(back.title)」").lineLimit(1)
            }
          }
          .buttonStyle(QuietButton())
          .padding(.leading, -9)
          .padding(.bottom, 10)
          .transition(.mist(blur: 4, y: -4))
        }

        HStack(alignment: .center, spacing: 8) {
          Tag(text: node.kind.word, tone: Palette.wisteriaInk, ground: Palette.wisteriaSoft)
          Text(node.source.word + " · " + MindWords.day(node.createdAt)).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
          if let scope = node.scope { Tag(text: URL(filePath: scope).lastPathComponent) }
          if node.rewound { Tag(text: "被回退过", tone: Palette.fog) }
          if node.status == .archived { Tag(text: "沉底了") }
          Spacer(minLength: 12)
          Button("修订") { mind.form = .revise(node) }
            .buttonStyle(QuietButton())
            .disabled(node.kind == .episode || node.status != .active)
            .help(node.kind == .episode ? "经历是发生过的事，不能改写；不对的话可以让她忘了它" : "改写这一条，旧的一版会留着")
          Button("遗忘…") { mind.form = .forget(node) }
            .buttonStyle(QuietButton())
            .accessibilityIdentifier("mind.memory.forget")
        }

        Text(node.title)
          .font(Typeface.display(17)).tracking(0.5).foregroundStyle(node.status == .active ? Palette.ink : Palette.ink3)
          .fixedSize(horizontal: false, vertical: true)
          .textSelection(.enabled)
          .padding(.top, 14)

        Obi(text: node.whenToRecall).padding(.top, 16).padding(.bottom, 18)

        Text(node.content)
          .font(.system(size: Metrics.body)).tracking(Metrics.bodyTracking).lineSpacing(Metrics.bodyLeading)
          .foregroundStyle(Palette.ink)
          .fixedSize(horizontal: false, vertical: true)
          .textSelection(.enabled)

        if node.status == .superseded, let newer = node.supersededBy {
          Banner(symbol: "arrow.triangle.2.circlepath", text: "这一条已经改写过，她现在记得的是新的一版。") {
            Button("看新的一版") { mind.select(newer, following: true) }.buttonStyle(QuietButton())
          }
          .padding(.top, 18)
        }

        if !detail.links.isEmpty {
          MindSection(title: "关联") {
            VStack(spacing: 1) {
              ForEach(detail.links, id: \.self) { link in LinkRow(link: link) }
            }
          }
          .padding(.top, 30)
          .padding(.bottom, -32)
        }

        if !detail.evidence.isEmpty {
          MindSection(title: "证据", note: "她从这些原话里记下了它") {
            VStack(spacing: 8) {
              ForEach(Array(detail.evidence.enumerated()), id: \.offset) { _, evidence in EvidenceRow(evidence: evidence) }
            }
          }
          .padding(.top, 30)
        }
      }
      .frame(maxWidth: 560, alignment: .leading)
      .padding(.horizontal, 30)
      .padding(.top, 18)
      .padding(.bottom, 40)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .scrollIndicators(.never)
    .animation(Motion.spring(0.3) ?? Motion.leave, value: mind.trail.count)
  }
}

/// 书腰: the band round a book that says what it is for. Here, when she should think of this.
private struct Obi: View {
  let text: String

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text("书腰").font(Typeface.label(Metrics.meta)).tracking(2).foregroundStyle(Palette.wisteriaInk)
      Text(text).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true)
    }
    .padding(.horizontal, 30)
    .padding(.vertical, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.wisteriaSoft.opacity(0.7))
    .overlay(alignment: .top) { Rectangle().fill(Palette.petal.opacity(0.45)).frame(height: 0.5) }
    .overlay(alignment: .bottom) { Rectangle().fill(Palette.petal.opacity(0.45)).frame(height: 0.5) }
    .padding(.horizontal, -30)
  }
}

private struct LinkRow: View {
  let link: NodeDetail.Link
  @Environment(Session.self) private var session

  var body: some View {
    Button { session.mind.select(link.other.id, following: true) } label: {
      HStack(spacing: 12) {
        Text(link.edge.kind.word(outgoing: link.outgoing)).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
          .frame(width: 92, alignment: .leading)
        Text(link.other.title).font(.system(size: Metrics.ui)).foregroundStyle(link.other.status == .active ? Palette.ink : Palette.ink3).lineLimit(1)
        Spacer(minLength: 8)
        Text(link.other.kind.word).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
      }
      .padding(.horizontal, 8)
      .frame(height: 30)
      .modifier(Haze(instant: true))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .padding(.horizontal, -8)
  }
}

private struct EvidenceRow: View {
  let evidence: EvidenceView
  @Environment(Session.self) private var session

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .firstTextBaseline) {
        Text(evidence.role == .owner ? "你说" : "她说").font(Typeface.label(Metrics.meta)).tracking(1).foregroundStyle(Palette.ink3)
        Spacer(minLength: 8)
        if evidence.available {
          Button("回到那段对话") { session.selection = evidence.conversationId }
            .buttonStyle(.plain)
            .font(.system(size: Metrics.meta, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
            .accessibilityIdentifier("mind.memory.evidence")
        } else {
          Text("那段对话已经不在了").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
        }
      }
      Text("「" + evidence.quote + "」")
        .font(.system(size: Metrics.body)).lineSpacing(Metrics.bodyLeading - 1)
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

/// The form over the mind page: revising a node, or the one question forgetting asks.
struct MindForm: View {
  @Environment(Session.self) private var session

  var body: some View {
    switch session.mind.form {
    case .revise(let node): ReviseForm(node: node)
    case .forget(let node): ForgetForm(node: node)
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

/// Forgetting cannot be taken back, so it is the one act on the page that asks first; the default button is the
/// way out, and the act itself is rose.
private struct ForgetForm: View {
  let node: NodeView
  @Environment(Session.self) private var session

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("让她忘了这件事？").font(Typeface.display(17)).tracking(0.5).foregroundStyle(Palette.ink)
      Text("「\(node.title)」会从她的记忆里摘掉，和它连着的关联、由它推出来的看法也一起拿掉。下一轮起，她就想不起来了。")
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
        Button("遗忘") { withAnimation(Motion.spring(0.3) ?? Motion.leave) { session.mind.forget(node) } }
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

/// What the core would not do, said beside the form's buttons.
private struct FormRefusal: View {
  let text: String

  var body: some View {
    Text(text).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk).lineLimit(2)
      .transition(.mist(blur: 4, y: 3))
  }
}
