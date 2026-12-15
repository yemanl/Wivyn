import AppKit
import SwiftUI
import WivynKit

/// 自画像: a serene two-leaf editorial spread on pure paper — narrative & relationship on the left,
/// and a borderless typographic index of her dispositions on the right.
struct PortraitFacet: View {
  @Environment(Session.self) private var session
  @State private var selectedKind: DispositionView.Kind? = nil
  @State private var copiedNarrative = false

  private var narrative: String {
    session.mind.portrait?.narrative.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }

  private var relationship: String {
    session.mind.portrait?.relationship.summary.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }

  private var heldDispositions: [DispositionView] {
    session.mind.portrait?.dispositions.filter { $0.status == .held } ?? []
  }

  private var presentKinds: [DispositionView.Kind] {
    DispositionView.Kind.allCases.filter { kind in heldDispositions.contains { $0.kind == kind } }
  }

  private var shownKinds: [DispositionView.Kind] {
    if let selectedKind { return presentKinds.contains(selectedKind) ? [selectedKind] : [] }
    return presentKinds
  }

  var body: some View {
    if !session.mind.hasPortrait {
      MindColumn {
        EmptyNote(
          title: "她才来不久",
          note: "等她和你多聊几回、睡过几觉，这里会慢慢长出她眼里的自己、你们之间的默契，\n和她自己认下来的性情。"
        ) { EmptyView() }
      }
    } else {
      HStack(alignment: .top, spacing: 0) {
        narrativeLeaf
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .padding(.trailing, MindLayout.portraitGutter / 2)

        MindPaneDivider()

        dispositionLeaf
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .padding(.leading, MindLayout.portraitGutter / 2)
      }
      .frame(maxWidth: MindLayout.maxWidth)
      .padding(.horizontal, MindLayout.outerPadding)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }

  // MARK: Left Leaf — Narrative & Relationship

  private var narrativeLeaf: some View {
    NativeScrollView(showsIndicators: false, tag: "mind-portrait") {
      VStack(alignment: .leading, spacing: 24) {
        HStack(alignment: .center, spacing: 8) {
          Text("她眼里的自己")
            .font(Typeface.greeting(20))
            .tracking(0.6)
            .foregroundStyle(Palette.ink)
            .help("在睡眠里自己写下，未曾被人代笔")
          Spacer(minLength: 8)
          if !narrative.isEmpty || !relationship.isEmpty {
            MindIconAction(
              symbol: copiedNarrative ? "checkmark" : "doc.on.doc",
              active: copiedNarrative,
              tone: copiedNarrative ? Palette.moss : Palette.wisteriaInk,
              helpText: copiedNarrative ? "已复制" : "复制她的自述与我们之间",
              accessibilityId: "mind.portrait.copy",
              action: copyFullPortrait
            )
          }
        }

        if !narrative.isEmpty {
          VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(paragraphs(narrative).enumerated()), id: \.offset) { _, para in
              HerWords(text: para, tone: Palette.inkBody, size: 13.5)
            }
          }
        } else {
          Text("她还没为自己写下完整自述。")
            .font(.system(size: Metrics.ui))
            .foregroundStyle(Palette.ink4)
        }

        if !relationship.isEmpty {
          VStack(alignment: .leading, spacing: 10) {
            if !narrative.isEmpty {
              Rectangle()
                .fill(Palette.lineSoft)
                .frame(height: 0.5)
                .padding(.bottom, 6)
            }
            HStack(spacing: 6) {
              Rectangle()
                .fill(Palette.wisteria.opacity(0.6))
                .frame(width: 3.5, height: 3.5)
                .rotationEffect(.degrees(45))
              Text("我们之间")
                .font(Typeface.label(Metrics.meta))
                .tracking(1.2)
                .foregroundStyle(Palette.wisteriaInk)
            }
            VStack(alignment: .leading, spacing: 8) {
              ForEach(Array(paragraphs(relationship).enumerated()), id: \.offset) { _, para in
                HerWords(text: para, tone: Palette.ink2, size: 13)
              }
            }
          }
          .padding(.top, 2)
        }
      }
      .padding(.top, 24)
      .padding(.bottom, 48)
    }
  }

  // MARK: Right Leaf — Borderless Typographic Disposition Index

  private var dispositionLeaf: some View {
    NativeScrollView(showsIndicators: false, tag: "mind-portrait") {
      VStack(alignment: .leading, spacing: 18) {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
          Text("慢慢长出来的")
            .font(Typeface.label(Metrics.label))
            .tracking(0.8)
            .foregroundStyle(Palette.ink3)
          Spacer(minLength: 8)
          if presentKinds.count > 1 {
            let options: [DispositionView.Kind?] = [nil] + presentKinds.map { $0 }
            MindTextTabs(
              options: options,
              selection: $selectedKind,
              spacing: 10,
              label: { $0?.word ?? "全部" },
              identifier: { "mind.portrait.kind.\($0?.rawValue ?? "all")" }
            )
          }
        }

        if heldDispositions.isEmpty {
          Text("她还在观察彼此的相处，性情与习惯会在日后的睡眠里慢慢沉淀下来。")
            .font(.system(size: Metrics.ui))
            .foregroundStyle(Palette.ink4)
            .lineSpacing(3)
        } else {
          VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(shownKinds.enumerated()), id: \.element) { idx, kind in
              let lines = heldDispositions.filter { $0.kind == kind }
              if !lines.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: 14) {
                  Text(kind.word)
                    .font(.system(size: Metrics.meta, weight: .medium))
                    .foregroundStyle(kind == .aversion ? Palette.fog : Palette.wisteriaInk)
                    .frame(width: 40, alignment: .leading)

                  VStack(alignment: .leading, spacing: 7) {
                    ForEach(lines, id: \.id) { item in
                      Text(item.statement)
                        .font(.system(size: Metrics.ui))
                        .foregroundStyle(Palette.ink2)
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contextMenu {
                          Button("复制这一条") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(item.statement, forType: .string)
                          }
                        }
                    }
                  }
                }
                .padding(.vertical, 12)
                .transition(.mist(blur: 3, y: -2))

                if idx < shownKinds.count - 1 {
                  Rectangle().fill(Palette.lineSoft).frame(height: 0.5)
                }
              }
            }
          }
          .animation(Motion.spring(0.26) ?? Motion.leave, value: selectedKind)
        }
      }
      .padding(.top, 26)
      .padding(.bottom, 48)
    }
  }

  private func paragraphs(_ raw: String) -> [String] {
    raw
      .components(separatedBy: "\n\n")
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
  }

  private func copyFullPortrait() {
    var sections: [String] = []
    if !narrative.isEmpty { sections.append(narrative) }
    if !relationship.isEmpty { sections.append("【我们之间】\n" + relationship) }
    let joined = sections.joined(separator: "\n\n")
    guard !joined.isEmpty else { return }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(joined, forType: .string)
    WivynSoundEngine.shared.trigger(.pulseTap)
    withAnimation(Motion.spring(0.24) ?? Motion.leave) { copiedNarrative = true }
    Task { @MainActor in
      try? await Task.sleep(for: .seconds(1.8))
      withAnimation(Motion.leave) { copiedNarrative = false }
    }
  }
}
