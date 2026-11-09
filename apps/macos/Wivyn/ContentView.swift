import SwiftUI
import WivynKit

struct ContentView: View {
  @Environment(Session.self) private var session
  @State private var selection: ConversationId?

  var body: some View {
    NavigationSplitView {
      List(session.conversations, id: \.conversationId, selection: $selection) { conversation in
        Text(conversation.title)
      }
      .navigationSplitViewColumnWidth(min: 200, ideal: 240)
    } detail: {
      switch session.phase {
      case .starting: ProgressView("正在启动核心…")
      case .failed(let reason): ContentUnavailableView("核心不可用", systemImage: "exclamationmark.triangle", description: Text(reason))
      case .running:
        if let conversation = session.conversations.first(where: { $0.conversationId == selection }) {
          Text(conversation.title).font(.title2)
        } else {
          ContentUnavailableView("选择一个对话", systemImage: "bubble.left.and.bubble.right", description: Text(session.readiness.map { "模型：\($0.rawValue)" } ?? ""))
        }
      }
    }
  }
}
