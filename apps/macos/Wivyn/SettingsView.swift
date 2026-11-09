import SwiftUI

struct SettingsView: View {
  @AppStorage(Appearance.key) private var appearance = Appearance.system

  var body: some View {
    TabView {
      Tab("外观", systemImage: "circle.lefthalf.filled") {
        Form {
          Picker("主题", selection: $appearance) {
            ForEach(Appearance.allCases) { Text($0.title).tag($0) }
          }
          .pickerStyle(.segmented)
        }
        .formStyle(.grouped)
        .tint(Palette.wisteria)
      }
    }
    .frame(width: 460, height: 140)
  }
}
