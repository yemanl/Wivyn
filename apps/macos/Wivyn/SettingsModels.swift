import AppKit
import SwiftUI
import WivynKit

/// 模型: the single gateway Wivyn talks to (Magpie by default), its synced models, slots, and context folding.
struct ModelSettingsPage: View {
  @Environment(Session.self) private var session
  private var store: SettingsStore { session.settings }

  var body: some View {
    SettingsPage(title: "模型", note: "Wivyn 通过模型网关调用模型，列表与参数自动从网关同步。") {
      HStack(spacing: 8) {
        if store.models != nil {
          Button {
            store.syncGateway()
          } label: {
            HStack(spacing: 6) {
              if store.syncing { Spinner(size: 10) }
              Text(store.syncing ? "正在同步" : "同步模型")
            }
          }
          .buttonStyle(QuietButton())
          .disabled(store.syncing)
          .accessibilityIdentifier("models.syncGateway")
        }
        Button(store.models == nil ? "连接网关" : "网关设置") { store.configureGateway() }
          .buttonStyle(PrimaryButton())
          .accessibilityIdentifier("models.configureGateway")
      }
    } content: {
      if store.source == .environment {
        Banner(symbol: "terminal", text: "现在的模型来自环境变量。在这里保存一次，就会写进 config.json，以后以文件为准。").padding(.bottom, 18)
      }
      if let notice = store.notice {
        Banner(symbol: "exclamationmark.triangle", text: notice, tone: Palette.rose).padding(.bottom, 18)
      }
      if let models = store.models {
        GatewaySection(gateway: models.gateway, defaultModel: models.defaultModel)
        SlotGroup(models: models)
        CompactionGroup(compaction: models.compaction)
      } else if store.loaded {
        let localRunning = store.detected?.running == true
        EmptyNote(
          title: "还没有连接模型网关",
          note: localRunning
            ? "检测到本机 Magpie 正在运行（\(store.detected?.baseUrl ?? "127.0.0.1:3425")），一键即可同步所有可用模型。"
            : "连上本地 Magpie 或任意兼容网关，Wivyn 就会自动同步模型列表与能力参数。"
        ) {
          HStack(spacing: 10) {
            Button {
              store.connectLocalMagpie()
            } label: {
              HStack(spacing: 6) {
                if store.syncing { Spinner(size: 10) }
                Text(store.syncing ? "正在连接" : "连接本机 Magpie")
              }
            }
            .buttonStyle(PrimaryButton())
            .disabled(store.syncing)
            .accessibilityIdentifier("models.connectMagpie")

            Button("手动配置网关") { store.configureGateway() }
              .buttonStyle(QuietButton())
              .accessibilityIdentifier("models.emptyConfigureGateway")
          }
        }
      }
    }
    .windowSheet(store.draft != nil, close: { store.draft = nil }) { GatewayForm() }
    .onAppear {
      guard session.design, UserDefaults.standard.string(forKey: "sheet") == "provider", store.draft == nil else { return }
      store.configureGateway()
      store.syncDraft()
    }
  }
}

private extension GatewayStatus {
  var host: String { URL(string: baseUrl)?.host() ?? baseUrl }
  var isLoopback: Bool {
    guard let url = URL(string: baseUrl), url.scheme?.lowercased() == "http", let h = url.host()?.lowercased() else { return false }
    return ["127.0.0.1", "localhost", "::1"].contains(h)
  }
}

private struct GatewaySection: View {
  let gateway: GatewayStatus
  let defaultModel: String
  @Environment(Session.self) private var session
  @State private var open: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text(gateway.name).font(Typeface.name(Metrics.body)).foregroundStyle(Palette.ink)
        Tag(text: gateway.api.title)
        Text(gateway.baseUrl).font(.system(size: Metrics.meta, design: .monospaced)).foregroundStyle(Palette.ink4).lineLimit(1)
        if gateway.isLoopback {
          Tag(text: "本机免密", tone: Palette.wisteriaInk, ground: Palette.wisteriaSoft)
        } else if !gateway.configured {
          Tag(text: "缺 Key", tone: Palette.roseInk, ground: Palette.roseSoft)
        }
        Spacer(minLength: 8)
        if let excluded = gateway.excludedModels, !excluded.isEmpty {
          Menu {
            ForEach(excluded, id: \.self) { id in
              Button("恢复 \(id)") { session.settings.restoreModel(id) }
            }
            if excluded.count > 1 {
              Divider()
              Button("恢复全部") { session.settings.restoreAllModels() }
            }
          } label: {
            Text("已移除 \(excluded.count) 个")
              .font(.system(size: Metrics.meta))
              .foregroundStyle(Palette.ink3)
          }
          .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        }
        Text("共 \(gateway.models.count) 个模型").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
      }
      .padding(.horizontal, 2)

      Card {
        ForEach(gateway.models, id: \.id) { model in
          ModelRow(model: model, gateway: gateway, isDefault: defaultModel == model.id, canRemove: gateway.models.count > 1, open: $open)
        }
      }
    }
    .padding(.bottom, 24)
    .animation(Motion.reveal, value: open)
  }
}

/// A synced model row: read-only capabilities from the gateway, with one-click default, optional thinking level, and removal.
private struct ModelRow: View {
  let model: GatewayModel
  let gateway: GatewayStatus
  let isDefault: Bool
  let canRemove: Bool
  @Binding var open: String?
  @Environment(Session.self) private var session
  @State private var hovered = false
  @State private var confirmingRemove = false
  @State private var confirmResetTask: Task<Void, Never>?
  private var store: SettingsStore { session.settings }
  private var opened: Bool { open == model.id && model.reasoning }

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 9) {
        Button {
          guard model.reasoning else { return }
          open = opened ? nil : model.id
        } label: {
          HStack(spacing: 9) {
            ModelMark(
              model: ComposerModel(id: model.id, label: model.label ?? model.id, provider: "wivyn-gateway", providerName: model.group ?? gateway.name),
              size: 15
            )
            Text(model.label ?? model.id)
              .font(.system(size: Metrics.ui, weight: isDefault ? .medium : .regular))
              .foregroundStyle(Palette.ink)
              .lineLimit(1)
            if model.label != nil {
              Text(model.id)
                .font(.system(size: Metrics.meta, design: .monospaced))
                .foregroundStyle(Palette.ink4)
                .lineLimit(1)
            }
            if isDefault {
              Tag(text: "默认", tone: Palette.wisteriaInk, ground: Palette.wisteriaSoft)
            }
            Spacer(minLength: 8)
          }
          .frame(maxHeight: .infinity)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!model.reasoning)
        .accessibilityLabel(model.reasoning ? "\(model.label ?? model.id)，展开默认思考强度" : (model.label ?? model.id))
        .accessibilityIdentifier("models.row.\(model.id)")

        if (hovered || confirmingRemove) && !opened {
          HStack(spacing: 6) {
            if !isDefault && !confirmingRemove {
              Button("设为默认") { store.setDefault(model: model.id) }.buttonStyle(QuietButton())
            }
            if canRemove {
              if confirmingRemove {
                Button("确认移除") {
                  confirmResetTask?.cancel()
                  confirmResetTask = nil
                  confirmingRemove = false
                  store.removeModel(model.id)
                }
                .buttonStyle(DangerButton())
                .accessibilityIdentifier("models.remove.confirm.\(model.id)")
              } else {
                Button {
                  confirmingRemove = true
                  confirmResetTask?.cancel()
                  confirmResetTask = Task { @MainActor in
                    try? await Task.sleep(for: .seconds(3.5))
                    guard !Task.isCancelled else { return }
                    confirmingRemove = false
                  }
                } label: {
                  WivynIcon(.x, size: 11.5, color: Palette.ink3, background: Palette.well)
                    .frame(width: 22, height: 22)
                    .background(Palette.well, in: .circle)
                }
                .buttonStyle(.plain)
                .help("从 Wivyn 中移除此模型")
                .accessibilityLabel("移除 \(model.label ?? model.id)")
                .accessibilityIdentifier("models.remove.\(model.id)")
              }
            }
          }
        } else {
          if model.reasoning {
            let stops = Thinking.stops(for: model.thinkingLevels)
            let level = model.thinking.map(Thinking.init) ?? Thinking.defaultStop(in: stops)
            HStack(spacing: 5) {
              ThinkingMeter(level: level, stops: stops)
              Text(level.title).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
            }
            .help("会先思考再回答")
          }
          if model.images {
            WivynIcon(.image, size: 12.5, color: Palette.ink4, background: Palette.surface).help("能看图")
          }
          Text(compact(model.contextWindow))
            .font(.system(size: Metrics.meta).monospacedDigit())
            .foregroundStyle(Palette.ink3)
            .frame(minWidth: 34, alignment: .trailing)
        }
        if model.reasoning {
          Button {
            open = opened ? nil : model.id
          } label: {
            WivynIcon(.chevronRight, size: 11, color: Palette.ink4, background: Palette.surface, active: hovered)
              .rotationEffect(.degrees(opened ? 90 : 0))
              .frame(width: 18, height: 24)
              .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .accessibilityHidden(true)
        }
      }
      .padding(.horizontal, 14)
      .frame(height: 40)
      .contentShape(.rect)
      .scrollSafeHover { hovered = $0 }
      .contextMenu {
        if !isDefault {
          Button("设为默认") { store.setDefault(model: model.id) }
        }
        if canRemove {
          Button("从 Wivyn 中移除", role: .destructive) { store.removeModel(model.id) }
        }
      }
      .onDisappear {
        confirmResetTask?.cancel()
        confirmResetTask = nil
      }

      if opened {
        let stops = Thinking.stops(for: model.thinkingLevels)
        let options = stops.map(\.protocolLevel)
        let fallback = Thinking.defaultStop(in: stops).protocolLevel
        let compactLabels = options.count >= 6
        HStack {
          Text("默认思考强度")
            .font(.system(size: Metrics.label))
            .foregroundStyle(Palette.ink3)
          Spacer()
          Choice(
            options: options,
            selection: Binding(
              get: { model.thinking.flatMap { options.contains($0) ? $0 : nil } ?? fallback },
              set: { store.setThinking($0, for: model.id) }
            )
          ) { Text(compactLabels ? Thinking($0).short : Thinking($0).title) }
        }
        .padding(.horizontal, 14)
        .padding(.top, 2)
        .padding(.bottom, 12)
        .transition(.mist(blur: 5, y: -4))
      }
    }
    .background(opened ? Palette.paper.opacity(0.6) : .clear)
  }
}

/// Which model does the small jobs Wivyn calls a model for on its own.
private struct SlotGroup: View {
  let models: ModelStatusValue
  @Environment(Session.self) private var session

  private var choices: [GatewayModel] { models.gateway.models }

  private var duplicateLabels: Set<String> {
    var counts: [String: Int] = [:]
    for model in choices {
      let name = model.label ?? model.id
      counts[name, default: 0] += 1
    }
    return Set(counts.filter { $0.value > 1 }.keys)
  }

  private func displayTitle(for model: GatewayModel) -> String {
    guard let label = model.label else { return model.id }
    guard duplicateLabels.contains(label) else { return label }
    if let slash = model.id.firstIndex(of: "/") {
      let channel = String(model.id[..<slash])
      let sameChannel = choices.filter { ($0.label ?? $0.id) == label && $0.id.hasPrefix("\(channel)/") }.count > 1
      return sameChannel ? "\(label) · \(model.id)" : "\(label) · \(channel)"
    }
    return "\(label) · \(model.id)"
  }

  private func chosen(_ slot: String?) -> String {
    guard let slot else { return "跟随默认模型" }
    return choices.first { $0.id == slot }.map { displayTitle(for: $0) } ?? "跟随默认模型"
  }

  var body: some View {
    SettingsGroup(title: "用途") {
      slotRow("给对话起名", note: "新对话的标题由它来起。挑个便宜快的就够。",
              value: models.slots?.title, identifier: "models.titleSlot", save: session.settings.setTitleModel)
      slotRow("回合后内省", note: "每批对话落定后整理记忆和心境。固定使用一个模型。",
              value: models.slots?.mind, identifier: "models.mindSlot", save: session.settings.setMindModel)
    }
  }

  private func slotRow(_ title: String, note: String, value: String?, identifier: String,
                       save: @escaping (String?) -> Void) -> some View {
    SettingsRow(title: title, note: note) {
      Menu {
        Toggle(
          "跟随默认模型",
          isOn: Binding(get: { value == nil }, set: { _ in save(nil) })
        )
        Divider()
        ForEach(choices, id: \.id) { model in
          Toggle(
            displayTitle(for: model),
            isOn: Binding(get: { value == model.id }, set: { _ in save(model.id) })
          )
        }
      } label: {
        HStack(spacing: 5) {
          Text(chosen(value))
            .font(.system(size: Metrics.label, weight: .medium))
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
          Color.clear.frame(width: 11.5, height: 11.5)
        }
        .padding(.horizontal, 10)
        .frame(height: 26)
        .background(Palette.well, in: .rect(cornerRadius: 7))
        .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
        .contentShape(.rect)
      }
      .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
      .overlay(alignment: .trailing) {
        WivynIcon(.chevronsUpDown, size: 11.5, color: Palette.ink3, background: Palette.well)
          .padding(.trailing, 10)
          .allowsHitTesting(false)
      }
      .accessibilityIdentifier(identifier)
    }
  }
}

private struct CompactionGroup: View {
  let compaction: CompactionPreference
  @Environment(Session.self) private var session

  var body: some View {
    SettingsGroup(title: "上下文") {
      SettingsRow(title: "快满时自动收成摘要", note: "较早的对话会被压成一段摘要，留出地方接着聊。关掉的话，满了得手动处理。") {
        Switch(isOn: Binding(get: { compaction.enabled }, set: { session.settings.setCompaction(.init(enabled: $0, thresholdPercent: compaction.thresholdPercent)) }))
      }
      if compaction.enabled {
        SettingsRow(title: "用到多少开始收", note: "越早收越不容易撞上限，越晚收记得越全。") {
          Choice(options: CompactionPreference.ThresholdPercent.allCases, selection: Binding(get: { compaction.thresholdPercent }, set: { session.settings.setCompaction(.init(enabled: true, thresholdPercent: $0)) })) {
            Text("\($0.rawValue)%").monospacedDigit()
          }
        }
      }
    }
  }
}

// MARK: Gateway configuration sheet

private struct GatewayForm: View {
  @Environment(Session.self) private var session
  private var store: SettingsStore { session.settings }

  var body: some View {
    if let current = store.draft {
      let draft = Binding(get: { store.draft ?? current }, set: {
        guard store.draft != nil else { return }
        store.draft = $0
      })
      VStack(alignment: .leading, spacing: 0) {
        Text(draft.wrappedValue.isNew ? "连接模型网关" : "网关设置")
          .font(Typeface.display(17)).tracking(0.5).foregroundStyle(Palette.ink)
          .padding(.bottom, 16)

        VStack(alignment: .leading, spacing: 14) {
          Labeled(label: "协议") {
            Choice(options: ProviderApi.allCases, selection: draft.api) { Text($0.title) }
          }
          let trimmedUrl = draft.wrappedValue.baseUrl.trimmingCharacters(in: .whitespaces)
          let urlInvalid = !trimmedUrl.isEmpty && !draft.wrappedValue.hasValidUrl
          HStack(alignment: .top, spacing: 12) {
            Labeled(label: "名称") {
              Field(prompt: "Magpie", text: draft.name, accessibilityId: "gateway.name")
            }.frame(width: 150)
            Labeled(label: "地址", note: draft.wrappedValue.api.urlNote) {
              VStack(alignment: .leading, spacing: 4) {
                Field(prompt: "http://127.0.0.1:3425/v1", text: draft.baseUrl, mono: true, invalid: urlInvalid, accessibilityId: "gateway.baseUrl")
                if urlInvalid {
                  Text("请输入有效的 http:// 或 https:// 地址")
                    .font(.system(size: Metrics.meta))
                    .foregroundStyle(Palette.roseInk)
                }
              }
            }
          }
          Labeled(label: "Key（可选）", note: keyNote(draft.wrappedValue)) {
            Field(
              prompt: draft.wrappedValue.isLoopback
                ? "本机网关无需填写"
                : (draft.wrappedValue.hasKey && !draft.wrappedValue.needsKey ? "已保存，留空就沿用" : "sk-…"),
              text: draft.apiKey,
              secret: true,
              mono: true,
              valid: !draft.wrappedValue.isLoopback && draft.wrappedValue.hasKey && !draft.wrappedValue.needsKey && draft.wrappedValue.apiKey.isEmpty,
              accessibilityId: "gateway.apiKey"
            )
          }

          VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
              Button {
                store.syncDraft()
              } label: {
                HStack(spacing: 6) {
                  if store.discovery == .running { Spinner(size: 10) }
                  Text(store.discovery == .running ? "正在同步" : "同步模型列表")
                }
              }
              .buttonStyle(QuietButton())
              .disabled(store.discovery == .running || draft.wrappedValue.needsKey || !draft.wrappedValue.hasValidUrl)
              .accessibilityIdentifier("gateway.sync")

              if !draft.wrappedValue.models.isEmpty {
                Text("已选 \(draft.wrappedValue.selectedModels.count) / \(draft.wrappedValue.models.count) 个模型")
                  .font(.system(size: Metrics.label))
                  .foregroundStyle(Palette.ink3)
                if draft.wrappedValue.hasUnselectedVisibleModels {
                  Button("全选") {
                    for model in draft.wrappedValue.models {
                      draft.wrappedValue.excludedModels.remove(model.id)
                    }
                  }
                  .buttonStyle(.plain)
                  .font(.system(size: Metrics.label))
                  .foregroundStyle(Palette.wisteriaInk)
                }
              }
            }

            if let words = store.discovery.words, store.trial.words != words {
              Text(words).font(.system(size: Metrics.label)).foregroundStyle(Palette.roseInk)
            }

            if !draft.wrappedValue.models.isEmpty {
              NativeScrollView(showsIndicators: true, shrinkToFit: true, maxHeight: 168, tag: "settings-models-list") {
                VStack(spacing: 0) {
                  ForEach(draft.wrappedValue.models, id: \.id) { model in
                    let included = !draft.wrappedValue.excludedModels.contains(model.id)
                    Button {
                      if included {
                        draft.wrappedValue.excludedModels.insert(model.id)
                      } else {
                        draft.wrappedValue.excludedModels.remove(model.id)
                      }
                    } label: {
                      HStack(spacing: 8) {
                        WivynIcon(
                          included ? .checkbox : .square,
                          size: 14,
                          color: included ? Palette.wisteriaInk : Palette.ink4,
                          emphasized: included,
                          background: Palette.paper,
                          trigger: included
                        )
                        Text(model.label ?? model.id)
                          .font(.system(size: Metrics.label))
                          .foregroundStyle(included ? Palette.ink : Palette.ink3)
                          .lineLimit(1)
                        if model.label != nil {
                          Text(model.id)
                            .font(.system(size: Metrics.meta, design: .monospaced))
                            .foregroundStyle(Palette.ink4)
                            .lineLimit(1)
                        }
                        Spacer(minLength: 4)
                      }
                      .padding(.horizontal, 10)
                      .frame(height: 30)
                      .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                  }
                }
              }
              .background(Palette.paper, in: .rect(cornerRadius: 8))
              .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
            }
          }
        }

        Hairline().padding(.top, 18).padding(.bottom, 12).padding(.horizontal, -22)
        HStack(spacing: 8) {
          Button { store.test() } label: {
            HStack(spacing: 6) {
              if store.trial == .running { Spinner(size: 10) }
              Text(store.trial == .running ? "正在试" : "测试连接")
            }
          }
          .buttonStyle(QuietButton())
          .disabled(!draft.wrappedValue.ready || store.trial == .running)
          .accessibilityIdentifier("gateway.test")

          if store.trial == .passed {
            WivynIcon(.circleCheck, size: 14.5, color: Palette.moss, emphasized: true, background: Palette.surface, trigger: store.trial == .passed)
            Text("能通").font(.system(size: Metrics.label)).foregroundStyle(Palette.moss)
          } else if let words = store.trial.words {
            Text(words).font(.system(size: Metrics.label)).foregroundStyle(Palette.roseInk).lineLimit(1)
          }
          Spacer()
          Button("取消") { store.draft = nil }.buttonStyle(QuietButton()).keyboardShortcut(.cancelAction)
          Button("保存") { store.saveDraft() }
            .buttonStyle(PrimaryButton())
            .disabled(!draft.wrappedValue.ready)
            .keyboardShortcut(.defaultAction)
            .accessibilityIdentifier("gateway.save")
        }
      }
      .padding(22)
      .frame(width: 520)
      .onChange(of: draft.wrappedValue.baseUrl) { _, _ in store.draftMoved() }
      .onChange(of: draft.wrappedValue.api) { _, _ in store.draftMoved() }
      .onChange(of: draft.wrappedValue.apiKey) { _, _ in store.draftMoved() }
    }
  }

  private func keyNote(_ draft: GatewayDraft) -> String? {
    if draft.isLoopback { return "本机回环地址（127.0.0.1 / localhost）默认免密直连。" }
    if draft.hasKey && draft.needsKey { return "地址或协议改了，原先的 Key 不会带过去，请重填。" }
    return "远程网关通常需要 Bearer Key，只保存在本机。"
  }
}
