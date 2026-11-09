import SwiftUI
import WivynKit

struct ContentView: View {
  @Environment(Session.self) private var session

  var body: some View {
    NavigationSplitView {
      Sidebar()
        .navigationSplitViewColumnWidth(min: 220, ideal: 248, max: 320)
    } detail: {
      detail
        .background(Palette.paper, in: .rect(cornerRadius: Metrics.radius))
        .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line, lineWidth: 0.5))
        .padding([.trailing, .bottom], Metrics.gutter)
        .background(Palette.canvas)
        .toolbar {
          ToolbarItem(placement: .navigation) {
            Text(session.selected?.title ?? "")
              .font(.system(size: 13, weight: .medium))
              .foregroundStyle(Palette.ink2)
              .padding(.leading, 6)
          }
          .sharedBackgroundVisibility(.hidden)
        }
        .toolbar(removing: .title)
    }
    .tint(Palette.wisteria)
    .toolbarBackground(Palette.canvas, for: .windowToolbar)
  }

  @ViewBuilder private var detail: some View {
    switch session.phase {
    case .starting:
      ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
    case .failed(let reason):
      // The core is invisible while it works; only losing it earns a quiet line.
      Text("核心不可用：\(reason)").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    case .running:
      ConversationView(items: session.transcript, isNew: session.transcript.isEmpty)
    }
  }
}
