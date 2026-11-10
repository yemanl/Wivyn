import AppKit
import SwiftUI
import WivynKit

/// Settings in the sidebar's place, after Linear: the way back on top, then the sections. Escape goes back too,
/// unless a form is open over the page, which Escape closes first.
struct SettingsNav: View {
  @Environment(Session.self) private var session
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Namespace private var selectionSpace
  @State private var hovered = false

  var body: some View {
    VStack(spacing: 1) {
      Button { session.back() } label: {
        HStack(spacing: 9) {
          Image(systemName: "chevron.left").font(.system(size: 10.5, weight: .semibold)).foregroundStyle(Palette.wisteria).frame(width: 18)
          Text("返回").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
          Spacer(minLength: 0)
          Keycap(text: "esc")
        }
        .padding(.horizontal, Metrics.sidebarInset)
        .frame(height: Metrics.sidebarRow)
        .background(hovered ? Palette.hover : Palette.well, in: .rect(cornerRadius: 7))
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .onHover { hovered = $0 }
      .keyboardShortcut(session.settings.draft == nil ? .cancelAction : nil)
      .padding(.top, 6)

      GroupLabel(title: "设置")
      ForEach(SettingsSection.allCases.filter { session.design || $0 != .web }) { section in
        SidebarAction(title: section.title, symbol: section.symbol, shortcut: nil, selected: session.section == section) { session.section = section }
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, Metrics.sidebarInset)
    .environment(\.selectionSpace, selectionSpace)
    .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: session.section)
  }
}

struct SettingsPages: View {
  @Environment(Session.self) private var session

  var body: some View {
    Group {
      switch session.section {
      case .appearance: AppearanceSettings()
      case .models: ModelSettingsPage()
      case .skills: SkillSettings()
      case .mcp: McpSettings()
      case .web: WebSettingsPage()
      }
    }
    .id(session.section)
    .transition(.opacity)
    .animation(.easeOut(duration: 0.15), value: session.section)
  }
}

// MARK: The parts every settings page is built from

/// One settings page: its name in the serif, a line on what it is for, and its groups down the reading column.
struct SettingsPage<Accessory: View, Content: View>: View {
  let title: String
  let note: String
  @ViewBuilder var accessory: Accessory
  @ViewBuilder var content: Content

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .lastTextBaseline) {
          VStack(alignment: .leading, spacing: 7) {
            Text(title).font(Typeface.display(22)).tracking(1).foregroundStyle(Palette.ink)
            Text(note).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink3).lineSpacing(3)
          }
          Spacer(minLength: 16)
          accessory
        }
        .padding(.bottom, 26)
        content
      }
      .frame(maxWidth: Metrics.column, alignment: .leading)
      .padding(.horizontal, 32)
      .padding(.top, 40)
      .padding(.bottom, 48)
      .frame(maxWidth: .infinity)
    }
    .scrollIndicators(.never)
  }
}

extension SettingsPage where Accessory == EmptyView {
  init(title: String, note: String, @ViewBuilder content: () -> Content) {
    self.init(title: title, note: note, accessory: { EmptyView() }, content: content)
  }
}

/// A named group of rows on one card. The rows are told apart by hairlines the card draws between them.
struct SettingsGroup<Trailing: View, Content: View>: View {
  var title: String?
  @ViewBuilder var trailing: Trailing
  @ViewBuilder var content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      if let title {
        HStack(alignment: .lastTextBaseline, spacing: 8) {
          Text(title).font(Typeface.label(Metrics.label)).tracking(1).foregroundStyle(Palette.ink3)
          Spacer(minLength: 8)
          trailing
        }
        .padding(.horizontal, 2)
      }
      Card { content }
    }
    .padding(.bottom, 24)
  }
}

extension SettingsGroup where Trailing == EmptyView {
  init(title: String? = nil, @ViewBuilder content: () -> Content) {
    self.init(title: title, trailing: { EmptyView() }, content: content)
  }
}

/// A raised sheet of rows with a hairline between each two.
struct Card<Content: View>: View {
  @ViewBuilder var content: Content

  var body: some View {
    VStack(spacing: 0) {
      Group(subviews: content) { rows in
        ForEach(rows) { row in
          if row.id != rows.first?.id { Hairline().padding(.horizontal, 12) }
          row
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.surface, in: .rect(cornerRadius: Metrics.radius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line, lineWidth: 0.5))
  }
}

/// A setting: what it is, a line on what it does, and its control at the end.
struct SettingsRow<Control: View>: View {
  let title: String
  var note: String?
  @ViewBuilder var control: Control

  var body: some View {
    HStack(spacing: 16) {
      VStack(alignment: .leading, spacing: 3) {
        Text(title).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
        if let note { Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3).lineSpacing(2).fixedSize(horizontal: false, vertical: true) }
      }
      Spacer(minLength: 8)
      control
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 11)
    .frame(minHeight: 44)
  }
}

/// A few choices side by side; the chosen one is a slip that slides between them, as the selection does in the sidebar.
struct Choice<Value: Hashable, Label: View>: View {
  let options: [Value]
  @Binding var selection: Value
  @ViewBuilder let label: (Value) -> Label
  @Namespace private var space
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    HStack(spacing: 2) {
      ForEach(options, id: \.self) { option in
        Button { selection = option } label: {
          label(option)
            .font(.system(size: Metrics.label, weight: option == selection ? .medium : .regular))
            .foregroundStyle(option == selection ? Palette.ink : Palette.ink3)
            .padding(.horizontal, 10)
            .frame(height: 22)
            .background { if option == selection { SelectionSlip().matchedGeometryEffect(id: "choice", in: space) } }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(option == selection ? .isSelected : [])
      }
    }
    .padding(2)
    .background(Palette.well, in: .rect(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
    .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: selection)
  }
}

/// A line of text to fill in. The ring turns wisteria while it has the caret, rose when what is in it will not do.
struct Field: View {
  let prompt: String
  @Binding var text: String
  var secret = false
  var mono = false
  var invalid = false
  @FocusState private var focused: Bool

  var body: some View {
    Group {
      if secret { SecureField("", text: $text, prompt: placeholder) } else { TextField("", text: $text, prompt: placeholder) }
    }
    .textFieldStyle(.plain)
    .font(.system(size: Metrics.ui, design: mono ? .monospaced : .default))
    .foregroundStyle(Palette.ink)
    .focused($focused)
    .padding(.horizontal, 9)
    .frame(height: 28)
    .background(Palette.paper, in: .rect(cornerRadius: 7))
    .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(invalid ? Palette.rose : focused ? Palette.wisteria : Palette.line2, lineWidth: focused || invalid ? 1 : 0.5))
    .animation(.easeOut(duration: 0.12), value: focused)
  }

  private var placeholder: Text { Text(prompt).foregroundStyle(Palette.ink4) }
}

/// A labelled field in a form.
struct Labeled<Content: View>: View {
  let label: String
  var note: String?
  @ViewBuilder var content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      HStack(alignment: .firstTextBaseline) {
        Text(label).font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.ink2)
        Spacer(minLength: 8)
        if let note { Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4) }
      }
      content
    }
  }
}

/// A small word on a tinted ground: a kind, a state, a count.
struct Tag: View {
  let text: String
  var tone = Palette.ink3
  var ground = Palette.well

  var body: some View {
    Text(text).font(.system(size: 10.5, weight: .medium)).foregroundStyle(tone)
      .padding(.horizontal, 6).frame(height: 17)
      .background(ground, in: .rect(cornerRadius: 5))
  }
}

/// A line that tells the owner something about the whole page: where a value comes from, what has to happen next.
struct Banner<Action: View>: View {
  let symbol: String
  let text: String
  var tone = Palette.fog
  @ViewBuilder var action: Action

  var body: some View {
    HStack(spacing: 9) {
      Image(systemName: symbol).font(.system(size: 11.5, weight: .medium)).foregroundStyle(tone)
      Text(text).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 8)
      action
    }
    .padding(.leading, 12).padding(.trailing, 6)
    .frame(minHeight: 36)
    .background(Palette.well, in: .rect(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.line, lineWidth: 0.5))
  }
}

extension Banner where Action == EmptyView {
  init(symbol: String, text: String, tone: Color = Palette.fog) { self.init(symbol: symbol, text: text, tone: tone) { EmptyView() } }
}

/// A form that stands over the page it belongs to, on a veil. Escape and a click on the veil put it away.
struct Sheet<Content: View>: View {
  let close: () -> Void
  @ViewBuilder var content: Content

  var body: some View {
    ZStack {
      Palette.shadow.opacity(0.16).onTapGesture(perform: close)
      content
        .background(Palette.surface, in: .rect(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Palette.line2, lineWidth: 0.5))
        .shadow(color: Palette.shadow.opacity(0.18), radius: 30, y: 14)
        .padding(24)
    }
    .background { Button("关闭", action: close).keyboardShortcut(.cancelAction).opacity(0).accessibilityHidden(true) }
    .transition(.opacity)
  }
}

/// The page when there is nothing on it yet: what belongs here, and the way to get the first one.
struct EmptyNote<Action: View>: View {
  let title: String
  let note: String
  @ViewBuilder var action: Action

  var body: some View {
    VStack(spacing: 8) {
      Text(title).font(Typeface.name(Metrics.body)).foregroundStyle(Palette.ink2)
      Text(note).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).multilineTextAlignment(.center).lineSpacing(3)
      action.padding(.top, 6)
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 34).padding(.horizontal, 24)
    .background(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line2, style: StrokeStyle(lineWidth: 0.5, dash: [4, 3])))
  }
}

/// A switch in the app's own colours.
struct Switch: View {
  @Binding var isOn: Bool
  var body: some View {
    Toggle("", isOn: $isOn).toggleStyle(.switch).controlSize(.small).labelsHidden().tint(Palette.wisteria)
  }
}

// MARK: 外观

struct AppearanceSettings: View {
  @AppStorage(Appearance.key) private var appearance = Appearance.system

  var body: some View {
    SettingsPage(title: "外观", note: "藤雾和漆夜是同一片紫藤的白天和夜里。") {
      HStack(spacing: 12) {
        ForEach(Appearance.allCases) { option in
          Button { appearance = option } label: {
            VStack(alignment: .leading, spacing: 9) {
              ThemePlate(appearance: option)
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(option == appearance ? Palette.wisteria : Palette.line2, lineWidth: option == appearance ? 1.5 : 0.5))
              HStack(spacing: 6) {
                Text(option.name).font(.system(size: Metrics.ui, weight: option == appearance ? .medium : .regular)).foregroundStyle(Palette.ink)
                if option == appearance { Image(systemName: "checkmark").font(.system(size: 9.5, weight: .bold)).foregroundStyle(Palette.wisteria) }
              }
              .padding(.horizontal, 2)
            }
            .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(option == appearance ? .isSelected : [])
        }
      }
    }
  }
}

private extension Appearance {
  var name: String {
    switch self {
    case .system: "跟随系统"
    case .light: "藤雾 · 亮"
    case .dark: "漆夜 · 暗"
    }
  }
}

/// A theme as a small window of itself: canvas, a sidebar with the open slip, paper with a few lines and the seal.
private struct ThemePlate: View {
  let appearance: Appearance

  var body: some View {
    Group {
      switch appearance {
      case .light: plate.environment(\.colorScheme, .light)
      case .dark: plate.environment(\.colorScheme, .dark)
      // Day and night, cut on the diagonal.
      case .system:
        ZStack {
          plate.environment(\.colorScheme, .light)
          plate.environment(\.colorScheme, .dark).mask(Diagonal())
        }
      }
    }
    .aspectRatio(1.5, contentMode: .fit)
    .clipShape(.rect(cornerRadius: 10))
  }

  private var plate: some View {
    GeometryReader { proxy in
      let unit = proxy.size.width / 60
      HStack(spacing: 0) {
        VStack(alignment: .leading, spacing: unit * 1.6) {
          bar(8, Palette.line2)
          bar(11, Palette.line2)
          RoundedRectangle(cornerRadius: unit).fill(Palette.surface).frame(width: unit * 14, height: unit * 3.4)
            .overlay(alignment: .leading) { bar(8, Palette.ink3).padding(.leading, unit) }
          bar(9, Palette.line2)
          Spacer(minLength: 0)
        }
        .padding(.leading, unit * 2.4).padding(.top, unit * 6)
        .frame(width: unit * 19, alignment: .leading)
        VStack(alignment: .leading, spacing: unit * 1.8) {
          bar(18, Palette.ink)
          bar(26, Palette.ink3)
          bar(22, Palette.ink3)
          Spacer(minLength: 0)
          RoundedRectangle(cornerRadius: unit * 1.6).fill(Palette.well).frame(height: unit * 7)
            .overlay(RoundedRectangle(cornerRadius: unit * 1.6).strokeBorder(Palette.line, lineWidth: 0.5))
            .overlay(alignment: .bottomTrailing) { Circle().fill(Palette.wisteria).frame(width: unit * 3.2, height: unit * 3.2).padding(unit * 1.4) }
        }
        .padding(unit * 3.4)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Palette.paper, in: .rect(cornerRadius: unit * 2))
        .overlay(RoundedRectangle(cornerRadius: unit * 2).strokeBorder(Palette.line, lineWidth: 0.5))
        .padding([.trailing, .bottom], unit * 1.6).padding(.top, unit * 4)
      }
      .background(Palette.canvas)
    }
  }

  private func bar(_ units: CGFloat, _ color: Color) -> some View {
    GeometryReader { _ in Capsule().fill(color) }.frame(width: units * 2.6, height: 2.6)
  }
}

private struct Diagonal: Shape {
  func path(in rect: CGRect) -> Path {
    var path = Path()
    path.move(to: CGPoint(x: rect.maxX, y: rect.minY))
    path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
    path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
    path.closeSubpath()
    return path
  }
}
