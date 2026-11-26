import AppKit
import SwiftUI
import WivynKit

/// 自画像: a calm two-leaf dossier — her narrative and "我们之间" on the left reading leaf,
/// and the dispositions she has grown into (filterable by kind) on the right.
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
      HStack(spacing: 0) {
        narrativeLeaf
          .frame(maxWidth: .infinity, maxHeight: .infinity)

        MindPaneDivider()

        dispositionLeaf
          .frame(width: 400)
          .frame(maxHeight: .infinity)
      }
    }
  }

  // MARK: Left Leaf — Narrative & Relationship

  private var narrativeLeaf: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 26) {
        HStack(alignment: .center, spacing: 10) {
          HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("她眼里的自己")
              .font(Typeface.greeting(20))
              .tracking(0.8)
              .foregroundStyle(Palette.ink)
            Text("在睡眠里自己写下，未曾被人代笔")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink4)
          }
          Spacer(minLength: 8)
          if !narrative.isEmpty || !relationship.isEmpty {
            Button {
              copyFullPortrait()
            } label: {
              HStack(spacing: 4) {
                Image(systemName: copiedNarrative ? "checkmark" : "doc.on.doc")
                  .font(Typeface.ui(9.5, weight: .medium))
                  .foregroundStyle(copiedNarrative ? Palette.moss : Palette.ink3)
                Text(copiedNarrative ? "已复制" : "复制")
                  .font(.system(size: Metrics.meta, weight: .medium))
                  .foregroundStyle(copiedNarrative ? Palette.moss : Palette.ink3)
              }
            }
            .buttonStyle(QuietButton())
            .help("复制她的自述与关系手记")
          }
        }

        if !narrative.isEmpty {
          VStack(alignment: .leading, spacing: 14) {
            ForEach(Array(paragraphs(narrative).enumerated()), id: \.offset) { _, para in
              HerWords(text: para, tone: Palette.inkBody, size: 13.5)
            }
          }
          .padding(.horizontal, 2)
        } else {
          Text("她还没为自己写下完整自述，再多睡几觉这里会慢慢丰满起来。")
            .font(.system(size: Metrics.ui))
            .foregroundStyle(Palette.ink3)
        }

        if !relationship.isEmpty {
          VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 7) {
              Rectangle()
                .fill(Palette.wisteria.opacity(0.6))
                .frame(width: 4, height: 4)
                .rotationEffect(.degrees(45))
              Text("我们之间")
                .font(Typeface.label(Metrics.meta))
                .tracking(1.4)
                .foregroundStyle(Palette.wisteriaInk)
            }

            VStack(alignment: .leading, spacing: 10) {
              ForEach(Array(paragraphs(relationship).enumerated()), id: \.offset) { _, para in
                HerWords(text: para, tone: Palette.ink, size: 13)
              }
            }
          }
          .padding(.horizontal, 18)
          .padding(.vertical, 16)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(Palette.wisteriaSoft.opacity(0.45), in: .rect(cornerRadius: 12))
          .overlay(
            RoundedRectangle(cornerRadius: 12)
              .strokeBorder(Palette.petal.opacity(0.36), lineWidth: 0.5)
          )
        }
      }
      .frame(maxWidth: 560, alignment: .leading)
      .padding(.horizontal, 30)
      .padding(.top, 24)
      .padding(.bottom, 44)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .scrollIndicators(.never)
  }

  // MARK: Right Leaf — Dispositions Catalog

  private var dispositionLeaf: some View {
    VStack(spacing: 0) {
      VStack(alignment: .leading, spacing: 10) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text("慢慢长出来的")
            .font(Typeface.label(Metrics.label))
            .tracking(1)
            .foregroundStyle(Palette.ink2)
          if !heldDispositions.isEmpty {
            MindCountLabel(text: "\(heldDispositions.count) 条")
          }
          Spacer(minLength: 4)
        }

        if presentKinds.count > 1 {
          HStack(spacing: 4) {
            MindFilterChip(title: "全部", active: selectedKind == nil) {
              withAnimation(Motion.spring(0.26) ?? Motion.leave) { selectedKind = nil }
            }
            ForEach(presentKinds, id: \.self) { kind in
              MindFilterChip(title: kind.word, symbol: kind.symbol, active: selectedKind == kind) {
                withAnimation(Motion.spring(0.26) ?? Motion.leave) {
                  selectedKind = selectedKind == kind ? nil : kind
                }
              }
            }
          }
        }
      }
      .padding(.horizontal, 18)
      .padding(.vertical, 12)

      Rectangle().fill(Palette.lineSoft).frame(height: 0.5)

      ScrollView {
        if heldDispositions.isEmpty {
          Text("她还在观察彼此的相处，性情与习惯会在日后的睡眠里慢慢沉淀下来。")
            .font(.system(size: Metrics.ui))
            .foregroundStyle(Palette.ink3)
            .lineSpacing(3)
            .padding(.horizontal, 18)
            .padding(.top, 18)
        } else {
          VStack(alignment: .leading, spacing: 20) {
            ForEach(shownKinds, id: \.self) { kind in
              let lines = heldDispositions.filter { $0.kind == kind }
              if !lines.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                  HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: kind.symbol)
                      .font(Typeface.ui(10, weight: .medium))
                      .foregroundStyle(kind == .aversion ? Palette.fog : Palette.wisteriaInk)
                    Text(kind.word)
                      .font(Typeface.label(Metrics.label))
                      .foregroundStyle(Palette.ink2)
                    Text(kind.note)
                      .font(Typeface.ui(10.5))
                      .foregroundStyle(Palette.ink4)
                      .lineLimit(1)
                  }
                  .padding(.horizontal, 2)

                  VStack(spacing: 6) {
                    ForEach(lines, id: \.id) { item in
                      DispositionCard(item: item)
                    }
                  }
                }
                .transition(.mist(blur: 4, y: -3))
              }
            }
          }
          .padding(.horizontal, 18)
          .padding(.top, 16)
          .padding(.bottom, 36)
          .animation(Motion.spring(0.28) ?? Motion.leave, value: selectedKind)
        }
      }
      .scrollIndicators(.never)
    }
    .background(Palette.paper.opacity(0.35))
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
    withAnimation(Motion.spring(0.26) ?? Motion.leave) { copiedNarrative = true }
    Task { @MainActor in
      try? await Task.sleep(for: .seconds(1.8))
      withAnimation(Motion.leave) { copiedNarrative = false }
    }
  }
}

private struct DispositionCard: View {
  let item: DispositionView
  @State private var hovered = false

  var body: some View {
    HStack(alignment: .top, spacing: 9) {
      Circle()
        .fill(item.kind == .aversion ? Palette.fog : Palette.petal)
        .frame(width: 4.5, height: 4.5)
        .padding(.top, 6.5)
      Text(item.statement)
        .font(.system(size: Metrics.ui))
        .foregroundStyle(Palette.ink2)
        .lineSpacing(3.5)
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 9)
    .background(Palette.surface, in: .rect(cornerRadius: 9))
    .overlay(
      RoundedRectangle(cornerRadius: 9)
        .strokeBorder(hovered ? Palette.line2 : Palette.lineSoft, lineWidth: 0.5)
    )
    .scrollSafeHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .contextMenu {
      Button("复制这一条") {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(item.statement, forType: .string)
      }
    }
  }
}
