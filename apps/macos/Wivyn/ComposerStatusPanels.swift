import AppKit
import SwiftUI
import WivynKit

// MARK: Background processes

/// The background processes of this conversation: each command, how it stands, the tail of what it wrote and a way to
/// end it. Read-only and small on purpose: a glance and a stop, not a terminal.
struct ProcessesPanel: View {
  let processes: [WivynKit.Process]
  @Environment(Session.self) private var session

  var body: some View {
    NativeScrollView(showsIndicators: false, shrinkToFit: true, tag: "processes-panel") {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(processes.enumerated()), id: \.element.id) { index, process in
          if index > 0 { Hairline().padding(.vertical, 8) }
          row(process)
        }
      }
      .padding(12)
    }
    .frame(width: 420)
    .frame(maxHeight: 360)
    .fixedSize(horizontal: false, vertical: true)
    .onAppear { session.watchProcesses(true) }
    .onDisappear { session.watchProcesses(false) }
  }

  private func row(_ process: WivynKit.Process) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text(process.command.split(separator: "\n").first.map(String.init) ?? process.command)
          .font(.system(size: Metrics.meta, design: .monospaced))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
          .truncationMode(.tail)
        Spacer(minLength: 6)
        Tag(text: standing(process), tone: process.status == .running ? Palette.moss : Palette.ink3)
        if process.status == .running {
          Button("终止") { session.killProcess(process.id) }
            .buttonStyle(QuietButton())
            .accessibilityIdentifier("processes.kill.\(process.id)")
        }
      }
      let tail = session.processTails[process.id]?.text ?? ""
      if !tail.isEmpty {
        Text(lastLines(tail))
          .font(Typeface.mono(10.5))
          .foregroundStyle(Palette.ink2)
          .lineSpacing(1.5)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 8).padding(.vertical, 6)
          .background(Palette.well, in: .rect(cornerRadius: 6))
      }
    }
  }

  private func standing(_ process: WivynKit.Process) -> String {
    switch process.status {
    case .running: "运行中"
    case .killed: "已终止"
    case .exited: process.exitCode.map { "退出 \($0)" } ?? "被信号结束"
    }
  }

  private func lastLines(_ text: String) -> String {
    text.split(separator: "\n", omittingEmptySubsequences: false).suffix(12).joined(separator: "\n").trimmingCharacters(in: .newlines)
  }
}

// MARK: Active LSP servers

extension LspServerStatus {
  /// Compact badge name shown on the composer rail capsule.
  var shortBadge: String {
    switch id {
    case "typescript": "TS"
    case "swift": "Swift"
    case "rust": "Rust"
    case "go": "Go"
    case "python": "Python"
    case "clangd": "C/C++"
    default: displayName
    }
  }
}

/// Active language servers running for the current workspace: a quick live status check and one-click stop.
struct LspPanel: View {
  let servers: [LspServerStatus]
  let manage: () -> Void
  @Environment(Session.self) private var session

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      PanelLabel(text: "已激活的语言服务")
      VStack(alignment: .leading, spacing: 8) {
        ForEach(Array(servers.enumerated()), id: \.element.id) { index, server in
          if index > 0 { Hairline() }
          VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 7) {
              Circle().fill(Palette.moss).frame(width: 6, height: 6)
              Text(server.displayName)
                .font(.system(size: Metrics.ui, weight: .medium))
                .foregroundStyle(Palette.ink)
              Spacer(minLength: 8)
              Tag(text: "已激活", tone: Palette.moss)
            }
            ForEach(server.instances, id: \.root) { inst in
              HStack(spacing: 8) {
                Text(URL(filePath: inst.root).lastPathComponent)
                  .font(.system(size: Metrics.meta, design: .monospaced))
                  .foregroundStyle(Palette.ink2)
                  .lineLimit(1)
                  .truncationMode(.middle)
                Text("· \(inst.openedDocs) 个文件")
                  .font(.system(size: Metrics.meta).monospacedDigit())
                  .foregroundStyle(Palette.ink4)
                Spacer(minLength: 6)
                Button("停止") { session.stopLsp(server.id, root: inst.root) }
                  .buttonStyle(QuietButton())
              }
              .padding(.leading, 13)
            }
          }
        }
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 6)

      Hairline().padding(.vertical, 4)
      PanelRow(action: manage) {
        Image(systemName: "curlybraces").font(Typeface.ui(11)).foregroundStyle(Palette.ink3).frame(width: 14)
        Text("管理 LSP…").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2)
        Spacer(minLength: 0)
      }
    }
    .padding(6)
    .frame(width: 300)
  }
}
