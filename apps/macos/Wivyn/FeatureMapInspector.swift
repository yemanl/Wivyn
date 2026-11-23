import AppKit
import SwiftUI
import WivynKit

// MARK: - Right Inspector (Glossary + Detail)

struct FeatureMapInspector: View {
  @Environment(Session.self) private var session
  let screen: FeatureScreen

  var body: some View {
    let store = session.featureMap
    let terms = store.filteredTerms
    let indexById = Dictionary(uniqueKeysWithValues: screen.terms.enumerated().map { ($1.id, $0 + 1) })

    VStack(spacing: 0) {
      HStack {
        Text("术语目录")
          .font(Typeface.label(Metrics.label))
          .foregroundStyle(Palette.ink3)
        Spacer()
        Text("\(terms.count) 项")
          .font(Typeface.mono(Metrics.meta))
          .foregroundStyle(Palette.ink4)
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 10)

      Rectangle().fill(Palette.lineSoft).frame(height: 0.5)

      if terms.isEmpty {
        VStack(spacing: 6) {
          Text("没有匹配的术语")
            .font(Typeface.name(Metrics.ui))
            .foregroundStyle(Palette.ink3)
          Text("试试换个关键词，或清空搜索")
            .font(Typeface.ui(Metrics.meta))
            .foregroundStyle(Palette.ink4)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        ScrollView {
          LazyVStack(spacing: 2) {
            ForEach(terms, id: \.id) { term in
              TermRow(
                number: indexById[term.id] ?? 0,
                term: term,
                isSelected: store.selectedTerm?.id == term.id,
                isHovered: store.hoveredTermId == term.id
              )
            }
          }
          .padding(.horizontal, 8)
          .padding(.vertical, 8)
        }
        .scrollIndicators(.never)
      }

      if let selected = store.selectedTerm {
        Rectangle().fill(Palette.line).frame(height: 0.5)
        TermDetailPane(term: selected)
      }
    }
    .background(Palette.paper)
  }
}

private struct TermRow: View {
  @Environment(Session.self) private var session
  let number: Int
  let term: FeatureTerm
  let isSelected: Bool
  let isHovered: Bool

  var body: some View {
    let store = session.featureMap
    HStack(spacing: 9) {
      Text("\(number)")
        .font(Typeface.mono(Metrics.meta, weight: .semibold))
        .foregroundStyle(isSelected ? Palette.thumb : (isHovered ? Palette.wisteriaInk : Palette.ink3))
        .frame(width: 20, height: 20)
        .background(
          isSelected ? Palette.wisteria : (isHovered ? Palette.wisteriaSoft : Palette.well),
          in: .rect(cornerRadius: 5)
        )

      VStack(alignment: .leading, spacing: 1) {
        HStack(spacing: 6) {
          Text(term.term)
            .font(Typeface.name(Metrics.ui, weight: isSelected ? .semibold : .medium))
            .foregroundStyle(isSelected ? Palette.wisteriaInk : Palette.ink)
            .lineLimit(1)
          if let category = term.category, !category.isEmpty {
            Text(category)
              .font(Typeface.ui(10))
              .foregroundStyle(Palette.ink4)
              .padding(.horizontal, 5)
              .padding(.vertical, 1)
              .background(Palette.well, in: .rect(cornerRadius: 4))
          }
        }
        if let label = term.label, !label.isEmpty {
          Text(label)
            .font(Typeface.ui(Metrics.meta))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
        }
      }

      Spacer(minLength: 4)
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 7)
    .background(
      isSelected ? Palette.wisteriaSoft : (isHovered ? Palette.hover : Color.clear),
      in: .rect(cornerRadius: 7)
    )
    .contentShape(.rect)
    .onTapGesture(count: 2) {
      store.selectTerm(term.id)
      store.referenceInConversation(term)
    }
    .onTapGesture {
      store.selectTerm(term.id)
    }
    .onHover { hovering in
      store.hoveredTermId = hovering ? term.id : (store.hoveredTermId == term.id ? nil : store.hoveredTermId)
    }
  }
}

private struct TermDetailPane: View {
  @Environment(Session.self) private var session
  let term: FeatureTerm
  @State private var copied = false

  var body: some View {
    let store = session.featureMap

    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        VStack(alignment: .leading, spacing: 2) {
          Text(term.term)
            .font(Typeface.display(14))
            .foregroundStyle(Palette.ink)
            .textSelection(.enabled)
          if let label = term.label, !label.isEmpty {
            Text(label)
              .font(Typeface.ui(Metrics.label))
              .foregroundStyle(Palette.ink3)
          }
        }
        Spacer()
        Button {
          store.copyTermName(term)
          copied = true
          Task {
            try? await Task.sleep(for: .seconds(1.4))
            copied = false
          }
        } label: {
          HStack(spacing: 4) {
            Image(systemName: copied ? "checkmark" : "doc.on.doc")
              .font(Typeface.icon(Metrics.meta))
            Text(copied ? "已复制" : "复制")
              .font(Typeface.ui(Metrics.meta))
          }
          .foregroundStyle(copied ? Palette.moss : Palette.ink3)
          .padding(.horizontal, 7)
          .frame(height: 22)
          .background(Palette.well, in: .rect(cornerRadius: 5))
        }
        .buttonStyle(Squish())
        .help("复制术语名称")
      }

      Text(term.summary)
        .font(Typeface.ui(Metrics.ui))
        .foregroundStyle(Palette.ink2)
        .lineSpacing(3)
        .fixedSize(horizontal: false, vertical: true)

      if let notes = term.notes, !notes.isEmpty {
        Text(notes)
          .font(Typeface.ui(Metrics.meta))
          .foregroundStyle(Palette.ink3)
          .lineSpacing(2.5)
          .fixedSize(horizontal: false, vertical: true)
      }

      if let aliases = term.aliases, !aliases.isEmpty {
        HStack(spacing: 5) {
          Text("别名")
            .font(Typeface.ui(Metrics.meta))
            .foregroundStyle(Palette.ink4)
          ScrollView(.horizontal) {
            HStack(spacing: 4) {
              ForEach(aliases, id: \.self) { alias in
                Text(alias)
                  .font(Typeface.ui(Metrics.meta))
                  .foregroundStyle(Palette.ink2)
                  .padding(.horizontal, 6)
                  .padding(.vertical, 2)
                  .background(Palette.well, in: .rect(cornerRadius: 4))
              }
            }
          }
          .scrollIndicators(.never)
        }
      }

      if let files = term.files, !files.isEmpty {
        VStack(alignment: .leading, spacing: 4) {
          Text("关联文件")
            .font(Typeface.ui(Metrics.meta))
            .foregroundStyle(Palette.ink4)
          ForEach(files.prefix(4), id: \.self) { file in
            Button {
              store.revealFile(file)
            } label: {
              HStack(spacing: 5) {
                Image(systemName: "doc.text")
                  .font(Typeface.icon(10))
                  .foregroundStyle(Palette.ink4)
                Text(file)
                  .font(Typeface.mono(Metrics.meta))
                  .foregroundStyle(Palette.wisteriaInk)
                  .lineLimit(1)
                  .truncationMode(.middle)
                Spacer(minLength: 0)
              }
              .padding(.horizontal, 6)
              .padding(.vertical, 3)
              .background(Palette.well, in: .rect(cornerRadius: 5))
              .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .help("在访达中定位 \(file)")
          }
        }
      }

      Button {
        store.referenceInConversation(term)
      } label: {
        HStack(spacing: 6) {
          Image(systemName: "text.insert")
            .font(Typeface.icon(Metrics.label, weight: .medium))
          Text("引用到对话")
            .font(Typeface.name(Metrics.ui, weight: .semibold))
        }
        .foregroundStyle(Palette.thumb)
        .frame(maxWidth: .infinity)
        .frame(height: 30)
        .background(Palette.wisteria, in: .rect(cornerRadius: 7))
        .contentShape(.rect)
      }
      .buttonStyle(Squish())
      .accessibilityIdentifier("featureMap.referenceTerm")
      .help("将术语插入当前对话输入框并切回对话（双击术语也可触发）")
    }
    .padding(14)
    .background(Palette.surface)
  }
}

