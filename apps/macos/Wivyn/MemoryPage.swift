import AppKit
import SwiftUI
import WivynKit

/// 记忆: what Wivyn keeps between conversations, as the files they are. On the left the files by what they are for;
/// on the right one of them, read as Markdown and edited in place, or what a search found in memory and in past
/// conversations. Each file says when Wivyn sees it and how much of it fits.
struct MemoryPage: View {
  @Environment(Session.self) private var session
  private var store: MemoryStore { session.memory }

  var body: some View {
    HStack(spacing: 0) {
      MemoryList().frame(width: 226)
      Rectangle().fill(Palette.lineSoft).frame(width: 0.5)
      Group {
        if let hits = store.hits { MemoryResults(memory: hits.memory, sessions: hits.sessions) }
        else if let file = store.selected { MemoryFileView(file: file).id(file.path) }
        else { Color.clear }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .overlay(alignment: .bottom) {
      if let removed = store.removed {
        HStack(spacing: 10) {
          Text("已删除「\(removed.file.title)」").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2)
          Button("撤销") { store.restore() }.buttonStyle(QuietButton()).keyboardShortcut("z")
        }
        .padding(.leading, 14).padding(.trailing, 5).frame(height: 36)
        .background(Palette.surface, in: .rect(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.line2, lineWidth: 0.5))
        .shadow(color: Palette.shadow.opacity(0.14), radius: 18, y: 8)
        .padding(.bottom, 20)
        .transition(.opacity.combined(with: .offset(y: 8)))
      }
    }
    .animation(.spring(duration: 0.3, bounce: 0.15), value: store.removed?.file.path)
    .alert("记忆操作未完成", isPresented: Binding(get: { store.notice != nil }, set: { if !$0 { store.notice = nil } })) {
      Button("好", role: .cancel) { store.notice = nil }
    } message: { Text(store.notice ?? "") }
    .task {
      // `-memory edit|search` opens the sample on one of the page's states.
      guard session.design, let state = UserDefaults.standard.string(forKey: "memory") else { return }
      try? await Task.sleep(for: .seconds(0.3))
      if state == "edit" { store.edit() } else if state == "search" { store.query = "紫藤" }
    }
  }
}

private struct MemoryList: View {
  @Environment(Session.self) private var session
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Namespace private var space
  @State private var older = false
  private var store: MemoryStore { session.memory }

  var body: some View {
    @Bindable var store = session.memory
    let notes = store.files.filter { $0.kind == .note }
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass").font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.wisteria)
        TextField("", text: $store.query, prompt: Text("搜记忆和说过的话").foregroundStyle(Palette.ink4))
          .textFieldStyle(.plain).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
          .onExitCommand { store.query = "" }
        if !store.query.isEmpty {
          Button { store.query = "" } label: { Image(systemName: "xmark.circle.fill").font(.system(size: 11)).foregroundStyle(Palette.ink4) }.buttonStyle(.plain)
        }
      }
      .padding(.horizontal, 9).frame(height: Metrics.sidebarRow)
      .background(Palette.well, in: .rect(cornerRadius: 7))
      .padding(.horizontal, 10).padding(.top, 12)

      ScrollView {
        LazyVStack(alignment: .leading, spacing: 1) {
          label("常驻")
          ForEach(store.files.filter { [.user, .memory].contains($0.kind) }, id: \.path) { MemoryRow(file: $0) }
          let projects = store.files.filter { $0.kind == .project }
          if !projects.isEmpty {
            label("项目")
            ForEach(projects, id: \.path) { MemoryRow(file: $0) }
          }
          if !notes.isEmpty {
            label("日记")
            ForEach(older ? notes : Array(notes.prefix(10)), id: \.path) { MemoryRow(file: $0) }
            if notes.count > 10 {
              Button(older ? "收起" : "更早的 \(notes.count - 10) 天") { older.toggle() }
                .buttonStyle(.plain).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
                .padding(.horizontal, 9).frame(height: Metrics.sidebarRow)
            }
          }
          // The consolidation module is paused; its log shows only where an earlier run left one.
          ForEach(store.files.filter { $0.kind == .vesper && $0.written }, id: \.path) { file in
            label("其他")
            MemoryRow(file: file)
          }
        }
        .padding(.horizontal, 10).padding(.bottom, 14)
        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: store.selection)
      }
      .scrollIndicators(.never)
    }
    .environment(\.selectionSpace, space)
  }

  private func label(_ text: String) -> some View {
    Text(text).font(Typeface.label(Metrics.label)).tracking(1).foregroundStyle(Palette.ink3)
      .padding(.horizontal, 9).padding(.top, Metrics.sidebarSectionGap).padding(.bottom, 4)
  }
}

private struct MemoryRow: View {
  let file: MemoryFile
  @Environment(Session.self) private var session
  @Environment(\.selectionSpace) private var space
  @State private var hovered = false

  var body: some View {
    let store = session.memory
    let selected = store.selection == file.path && store.hits == nil
    Button { store.select(file.path) } label: {
      HStack(spacing: 6) {
        Text(file.title).font(.system(size: Metrics.ui, weight: selected ? .medium : .regular))
          .foregroundStyle(selected ? Palette.ink : file.written ? Palette.ink2 : Palette.ink3).lineLimit(1)
        Spacer(minLength: 4)
        if !file.written { Text("还没写").font(.system(size: 10.5)).foregroundStyle(Palette.ink4) }
        else if let limit = file.limit, file.size > limit { Circle().fill(Palette.fog).frame(width: 5, height: 5).help("比 Wivyn 平时带得下的长") }
      }
      .padding(.horizontal, 9).frame(height: Metrics.sidebarRow)
      .background {
        if selected, let space { SelectionSlip().matchedGeometryEffect(id: "selection", in: space) }
        else if hovered { RoundedRectangle(cornerRadius: 7).fill(Palette.hover) }
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

/// One memory file: what it is and when Wivyn sees it, how full it is, then its words.
private struct MemoryFileView: View {
  let file: MemoryFile
  @Environment(Session.self) private var session
  @FocusState private var writing: Bool
  private var store: MemoryStore { session.memory }

  /// Where the prompt stops taking the file: the last line break before the limit, so the cut never falls inside a line.
  private var cut: String.Index? {
    guard let limit = file.limit, store.text.count > limit else { return nil }
    let end = store.text.index(store.text.startIndex, offsetBy: limit)
    return store.text[..<end].lastIndex(of: "\n") ?? end
  }

  var body: some View {
    @Bindable var store = session.memory
    VStack(spacing: 0) {
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .lastTextBaseline, spacing: 10) {
          Text(file.title).font(Typeface.display(22)).tracking(1).foregroundStyle(Palette.ink)
          Spacer(minLength: 8)
          if store.draft != nil {
            if store.dirty { Text("未保存").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4) }
            Button("取消") { store.cancel() }.buttonStyle(QuietButton()).keyboardShortcut(.cancelAction)
            Button("保存") { store.save() }.buttonStyle(PrimaryButton()).keyboardShortcut("s")
              .disabled(!store.dirty).opacity(store.dirty ? 1 : 0.45)
          } else {
            Button("编辑") { store.edit() }.buttonStyle(QuietButton()).keyboardShortcut("e")
            Menu {
              Button("在访达中显示", systemImage: "folder") { NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: file.path)]) }.disabled(!file.written)
              Divider()
              Button("删除", systemImage: "trash", role: .destructive) { store.remove() }.disabled(!file.written)
            } label: {
              Image(systemName: "ellipsis").font(.system(size: 11, weight: .medium)).foregroundStyle(Palette.ink3).frame(width: 24, height: 24).contentShape(.rect)
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
            .accessibilityLabel("更多操作")
          }
        }
        HStack(spacing: 14) {
          Label(file.reach, systemImage: file.limit == nil ? "magnifyingglass" : "text.bubble").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
          if let limit = file.limit { Budget(used: (store.draft ?? store.text).count, limit: limit) }
          Spacer(minLength: 0)
          if let modified = file.modified { Text("改于 " + RelativeTime.short(modified)).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4) }
        }
        .padding(.top, 9)
        if store.conflicted {
          Banner(symbol: "exclamationmark.arrow.triangle.2.circlepath", text: "这个文件刚在别处被改了。你的草稿还在；保存会盖掉那次改动。", tone: Palette.rose) {
            Button("改用磁盘上的") { store.reloadFromDisk() }.buttonStyle(QuietButton())
          }
          .padding(.top, 14)
        }
      }
      .frame(maxWidth: Metrics.column, alignment: .leading)
      .padding(.horizontal, 32).padding(.top, 36).padding(.bottom, 16)

      if let draft = Binding($store.draft) {
        TextEditor(text: draft)
          .font(.system(size: Metrics.body, design: .monospaced)).lineSpacing(5).foregroundStyle(Palette.ink)
          .scrollContentBackground(.hidden).scrollIndicators(.never)
          .focused($writing)
          .padding(.horizontal, 10).padding(.vertical, 12)
          .background(Palette.surface, in: .rect(cornerRadius: Metrics.radius))
          .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(writing ? Palette.wisteria : Palette.line2, lineWidth: writing ? 1 : 0.5))
          .frame(maxWidth: Metrics.column + 28)
          .padding(.horizontal, 18).padding(.bottom, 20)
          .onAppear { writing = true }
      } else {
        ScrollView {
          VStack(alignment: .leading, spacing: 0) {
            if store.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
              EmptyNote(title: file.written ? "这页是空的" : "这页还没写", note: blank) {
                Button("写点什么") { store.edit() }.buttonStyle(QuietButton()).background(Palette.well, in: .rect(cornerRadius: 6))
              }
            } else if let cut {
              Prose(text: String(store.text[..<cut]), live: false).padding(.horizontal, -Prose.bleed)
              HStack(spacing: 10) {
                Rectangle().fill(Palette.fog.opacity(0.5)).frame(height: 0.5)
                Text("往下 Wivyn 平时看不到，需要时它会自己来读").font(.system(size: Metrics.meta)).foregroundStyle(Palette.fog).fixedSize()
                Rectangle().fill(Palette.fog.opacity(0.5)).frame(height: 0.5)
              }
              .padding(.vertical, 18)
              Prose(text: String(store.text[cut...]), live: false).padding(.horizontal, -Prose.bleed).opacity(0.55)
            } else {
              Prose(text: store.text, live: false).padding(.horizontal, -Prose.bleed)
            }
          }
          .frame(maxWidth: Metrics.column, alignment: .leading)
          .padding(.horizontal, 32).padding(.top, 6).padding(.bottom, 48)
          .frame(maxWidth: .infinity)
        }
        .scrollIndicators(.never)
      }
    }
  }

  private var blank: String {
    switch file.kind {
    case .user: "你是谁、怎么称呼、喜欢别人怎么跟你说话。\nWivyn 会边聊边记，你也可以自己先写几句。"
    case .memory: "值得一直记着的事实和教训。\nWivyn 会自己往这里写，写错了你随时改。"
    case .project: "这个项目的约定、常用命令和踩过的坑。\n只在这个项目的对话里用得上。"
    case .note, .vesper: "这里还没有内容。"
    }
  }
}

/// How much of a file's room in the prompt is used. Past the limit it turns to mist, like the context gauge does.
private struct Budget: View {
  let used: Int
  let limit: Int

  var body: some View {
    HStack(spacing: 7) {
      ZStack(alignment: .leading) {
        Capsule().fill(Palette.line)
        Capsule().fill(used > limit ? Palette.fog : Palette.wisteria).frame(width: max(54 * min(Double(used) / Double(limit), 1), used > 0 ? 3 : 0))
      }
      .frame(width: 54, height: 3)
      Text("\(used.formatted()) / \(limit.formatted()) 字").font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(used > limit ? Palette.fog : Palette.ink4)
    }
    .help(used > limit ? "超出的部分不会带进对话，Wivyn 需要时会自己去读" : "这个文件带进对话的额度")
    .accessibilityElement(children: .combine)
  }
}

/// What a search found: lines in memory, and things said in past conversations. A click goes to the place.
private struct MemoryResults: View {
  let memory: [MemoryHit]
  let sessions: [SessionHit]
  @Environment(Session.self) private var session

  var body: some View {
    let store = session.memory
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if memory.isEmpty && sessions.isEmpty {
          Text("没有找到「\(store.query)」").font(Typeface.name(Metrics.body)).foregroundStyle(Palette.ink2)
          Text("每个词都要出现才算。换个说法，或者少写几个字。").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).padding(.top, 6)
        }
        if !memory.isEmpty {
          SettingsGroup(title: "记忆里 · \(memory.count)") {
            ForEach(memory, id: \.self) { hit in
              HitRow(title: store.files.first { $0.path == hit.path }?.title ?? URL(filePath: hit.path).lastPathComponent, meta: "第 \(hit.line) 行", snippet: hit.snippet, query: store.query) { store.open(hit) }
            }
          }
        }
        if !sessions.isEmpty {
          SettingsGroup(title: "说过的话 · \(sessions.count)") {
            ForEach(sessions, id: \.self) { hit in
              HitRow(title: hit.title, meta: (hit.role == .owner ? "你 · " : "Wivyn · ") + RelativeTime.short(hit.at), snippet: hit.snippet, query: store.query) { store.open(hit) }
            }
          }
        }
      }
      .frame(maxWidth: Metrics.column, alignment: .leading)
      .padding(.horizontal, 32).padding(.top, 40).padding(.bottom, 48)
      .frame(maxWidth: .infinity)
    }
    .scrollIndicators(.never)
  }
}

private struct HitRow: View {
  let title: String
  let meta: String
  let snippet: String
  let query: String
  let open: () -> Void
  @State private var hovered = false

  /// The snippet with the words that matched picked out.
  private var marked: AttributedString {
    var text = AttributedString(snippet.replacingOccurrences(of: "\n", with: " "))
    for word in query.split(separator: " ") {
      var from = text.startIndex
      while let range = text[from...].range(of: word, options: .caseInsensitive) {
        text[range].foregroundColor = Palette.wisteriaInk
        text[range].backgroundColor = Palette.wisteriaSoft
        from = range.upperBound
      }
    }
    return text
  }

  var body: some View {
    Button(action: open) {
      VStack(alignment: .leading, spacing: 4) {
        HStack(alignment: .firstTextBaseline) {
          Text(title).font(.system(size: Metrics.ui, weight: .medium)).foregroundStyle(Palette.ink).lineLimit(1)
          Spacer(minLength: 8)
          Text(meta).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
        }
        Text(marked).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2).lineSpacing(3).lineLimit(2).multilineTextAlignment(.leading)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 14).padding(.vertical, 10)
      .background(hovered ? Palette.hover.opacity(0.5) : .clear)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { hovered = $0 }
  }
}
