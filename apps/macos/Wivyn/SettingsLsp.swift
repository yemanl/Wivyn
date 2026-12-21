import AppKit
import SwiftUI
import WivynKit

/// Language Server Protocol management: shows which servers are active, ready, missing, or disabled,
/// lets the owner toggle or stop them live, and opens the current channel’s `lsp.json` for custom languages.
struct LspSettings: View {
  @Environment(Session.self) private var session

  private var overview: LspOverview? { session.lsp }
  private var servers: [LspServerStatus] { overview?.servers ?? [] }
  private var activeCount: Int { servers.filter { $0.status == .active }.count }

  var body: some View {
    SettingsPage(title: "LSP", note: "代码语义跳转与改后实时报错。按文件后缀自动懒启动，不会多占对话 token，闲置 5 分钟自动回收。") {
      Button("刷新状态") { session.refreshLsp() }.buttonStyle(QuietButton())
    } content: {
      if servers.isEmpty {
        HStack(spacing: 6) {
          Spinner(size: 10)
          Text("正在检查本机语言服务").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
        }
        .padding(.vertical, 12)
      } else {
        SettingsGroup(title: "语言服务") {
          if activeCount > 0 {
            Tag(text: "\(activeCount) 个已激活", tone: Palette.moss)
          }
        } content: {
          ForEach(servers, id: \.id) { server in
            LspServerRow(server: server)
          }
        }
      }

      if let configPath = overview?.configPath {
        SettingsGroup(title: "自定义配置") {
          SettingsRow(title: "lsp.json", note: "可在配置文件里新增其他语言服务，或覆盖命令与参数，保存后自动生效。") {
            HStack(spacing: 8) {
              Button("在访达中显示") { revealConfig(configPath) }.buttonStyle(QuietButton())
              Button("打开配置") { openConfig(configPath) }.buttonStyle(QuietButton())
            }
          }
        }
      }
    }
    .onAppear { session.refreshLsp() }
  }

  private func ensureConfigExists(_ path: String) -> URL {
    let url = URL(filePath: (path as NSString).expandingTildeInPath)
    if !FileManager.default.fileExists(atPath: url.path) {
      let starter = "{\n  \"servers\": {}\n}\n"
      try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try? starter.write(to: url, atomically: true, encoding: .utf8)
    }
    return url
  }

  private func revealConfig(_ path: String) {
    let url = ensureConfigExists(path)
    NSWorkspace.shared.activateFileViewerSelecting([url])
  }

  private func openConfig(_ path: String) {
    let url = ensureConfigExists(path)
    NSWorkspace.shared.open(url)
  }
}

private struct LspServerRow: View {
  let server: LspServerStatus
  @Environment(Session.self) private var session
  @State private var copied = false

  private var enabledBinding: Binding<Bool> {
    Binding(
      get: { server.status != .disabled },
      set: { session.toggleLsp(server.id, enabled: $0) }
    )
  }

  private var extPreview: String {
    let shown = server.extensions.prefix(4).joined(separator: " ")
    return server.extensions.count > 4 ? "\(shown) …" : shown
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 10) {
        statusDot
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 7) {
            Text(server.displayName)
              .font(.system(size: Metrics.ui, weight: .medium))
              .foregroundStyle(server.status == .disabled ? Palette.ink3 : Palette.ink)
            Text(extPreview)
              .font(.system(size: Metrics.meta, design: .monospaced))
              .foregroundStyle(Palette.ink4)
              .lineLimit(1)
            if server.custom {
              Tag(text: "自定义")
            }
          }
          subtitleView
        }
        Spacer(minLength: 8)
        statusBadge
        Switch(isOn: enabledBinding)
          .accessibilityIdentifier("lsp.toggle.\(server.id)")
      }

      if server.status == .active, !server.instances.isEmpty {
        VStack(alignment: .leading, spacing: 5) {
          ForEach(server.instances, id: \.root) { inst in
            HStack(spacing: 8) {
              WivynIcon(.folder, size: 12, color: Palette.ink4, background: Palette.surface)
              Text(URL(filePath: inst.root).lastPathComponent)
                .font(.system(size: Metrics.meta, weight: .medium))
                .foregroundStyle(Palette.ink2)
                .lineLimit(1)
              Text(inst.root)
                .font(.system(size: Metrics.meta, design: .monospaced))
                .foregroundStyle(Palette.ink4)
                .lineLimit(1)
                .truncationMode(.middle)
              Text("· \(inst.openedDocs) 个文件")
                .font(.system(size: Metrics.meta).monospacedDigit())
                .foregroundStyle(Palette.ink3)
              Spacer(minLength: 6)
              Button("停止") { session.stopLsp(server.id, root: inst.root) }
                .buttonStyle(QuietButton())
            }
            .padding(.horizontal, 9).padding(.vertical, 6)
            .background(Palette.well, in: .rect(cornerRadius: 7))
          }
        }
        .padding(.leading, 17)
      }

      if server.status == .missing, let command = copyableInstallCommand {
        let extraNote = alternativeInstallNote(command: command)
        HStack(spacing: 8) {
          VStack(alignment: .leading, spacing: 2) {
            Text(command)
              .font(.system(size: Metrics.meta, design: .monospaced))
              .foregroundStyle(Palette.ink3)
              .lineLimit(2)
              .textSelection(.enabled)
            if let extraNote {
              Text(extraNote)
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink4)
                .lineLimit(1)
            }
          }
          Spacer(minLength: 6)
          Button(copied ? "已复制" : "复制命令") {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(command, forType: .string)
            copied = true
            Task {
              try? await Task.sleep(for: .seconds(1.8))
              copied = false
            }
          }
          .buttonStyle(QuietButton())
        }
        .padding(.horizontal, 9).padding(.vertical, 6)
        .background(Palette.well, in: .rect(cornerRadius: 7))
        .padding(.leading, 17)
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 11)
    .frame(minHeight: 44)
  }

  private var copyableInstallCommand: String? {
    if let cmd = server.installCommand?.trimmingCharacters(in: .whitespacesAndNewlines), !cmd.isEmpty {
      return cmd
    }
    guard let hint = server.installHint?.trimmingCharacters(in: .whitespacesAndNewlines), !hint.isEmpty else {
      return nil
    }
    if let range = hint.range(of: #"\s*(?:\(or\b[^)]*\)|（或[^）]*）)\s*$"#, options: [.regularExpression, .caseInsensitive]) {
      let cleaned = String(hint[..<range.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
      if !cleaned.isEmpty { return cleaned }
    }
    return hint
  }

  private func alternativeInstallNote(command: String) -> String? {
    guard let hint = server.installHint?.trimmingCharacters(in: .whitespacesAndNewlines),
          hint != command,
          hint.hasPrefix(command) else { return nil }
    let suffix = String(hint.dropFirst(command.count)).trimmingCharacters(in: .whitespacesAndNewlines)
    guard !suffix.isEmpty else { return nil }
    if suffix.hasPrefix("(or "), suffix.hasSuffix(")") {
      return "也可用：" + String(suffix.dropFirst(4).dropLast())
    }
    return suffix
  }

  @ViewBuilder
  private var statusDot: some View {
    switch server.status {
    case .active:
      Circle().fill(Palette.moss).frame(width: 7, height: 7).accessibilityLabel("已激活")
    case .ready:
      Circle().fill(Palette.wisteria).frame(width: 7, height: 7).accessibilityLabel("已就绪")
    case .missing:
      Circle().strokeBorder(Palette.fog, lineWidth: 1.2).frame(width: 7, height: 7).accessibilityLabel("未安装")
    case .disabled:
      Circle().strokeBorder(Palette.line, lineWidth: 1.2).frame(width: 7, height: 7).accessibilityLabel("已禁用")
    }
  }

  @ViewBuilder
  private var subtitleView: some View {
    switch server.status {
    case .active:
      Text("正在为 \(server.instances.count) 个工作区提供语义跳转与实时诊断")
        .font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
    case .ready:
      if let binary = server.binary {
        Text(binary)
          .font(.system(size: Metrics.meta, design: .monospaced))
          .foregroundStyle(Palette.ink4)
          .lineLimit(1).truncationMode(.middle)
      }
    case .missing:
      Text("本机尚未安装，遇到对应项目时我也会主动询问你是否安装")
        .font(.system(size: Metrics.label)).foregroundStyle(Palette.ink4)
    case .disabled:
      Text("已停用，不会自动拉起该语言服务")
        .font(.system(size: Metrics.label)).foregroundStyle(Palette.ink4)
    }
  }

  @ViewBuilder
  private var statusBadge: some View {
    switch server.status {
    case .active:
      Tag(text: "已激活", tone: Palette.moss)
    case .ready:
      Tag(text: "已就绪", tone: Palette.wisteriaInk)
    case .missing:
      Text("未安装").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
    case .disabled:
      Text("已禁用").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
    }
  }
}
