import AppKit
import SwiftUI
import WivynKit

/// 模型: each provider as a group of its models, the default among them, and how the context is folded. Small changes
/// (the default, a model's numbers, folding) save as they are made; a provider's address and Key are a form with a
/// Save of its own, because they are probed before they are trusted.
struct ModelSettingsPage: View {
  @Environment(Session.self) private var session
  private var store: SettingsStore { session.settings }

  var body: some View {
    SettingsPage(title: "模型", note: "Wivyn 用谁的脑子想事情。Key 只存在这台 Mac 上，不会回显。") {
      Button("添加服务商") { store.addProvider() }
        .buttonStyle(PrimaryButton())
        .accessibilityIdentifier("models.addProvider")
    } content: {
      if store.source == .environment {
        Banner(symbol: "terminal", text: "现在的模型来自环境变量。在这里保存一次，就会写进 config.json，以后以文件为准。").padding(.bottom, 18)
      }
      if let notice = store.notice {
        Banner(symbol: "exclamationmark.triangle", text: notice, tone: Palette.rose).padding(.bottom, 18)
      }
      if let models = store.models {
        ForEach(models.providers, id: \.id) { provider in
          ProviderSection(provider: provider, defaultModel: models.defaultModel)
        }
        SlotGroup(models: models)
        CompactionGroup(compaction: models.compaction)
      } else if store.loaded {
        EmptyNote(title: "还没有模型", note: "添加一家服务商，贴上 Key，Wivyn 就能开口了。\n原生支持 Anthropic、OpenAI Responses、Gemini 与所有 OpenAI 兼容接口（含本机 Ollama）。") {
          Button("添加服务商") { store.addProvider() }
            .buttonStyle(PrimaryButton())
            .accessibilityIdentifier("models.emptyAddProvider")
        }
      }
    }
    .sheet(store.draft != nil, close: { store.draft = nil }) { ProviderForm() }
    .onAppear {
      // `-sheet provider` opens the sample on the form, part way through adding a provider.
      guard session.design, UserDefaults.standard.string(forKey: "sheet") == "provider", store.draft == nil else { return }
      store.addProvider()
      store.draft?.name = ProviderPreset.deepseek.name
      store.draft?.baseUrl = ProviderPreset.deepseek.baseUrl
      store.draft?.apiKey = "sk-sample"
      store.discover()
    }
  }
}

private extension ProviderStatus {
  var mark: ComposerModel { ComposerModel(id: id, label: name, provider: id, providerName: name) }
  var host: String { URL(string: baseUrl)?.host() ?? baseUrl }
}

private struct ProviderSection: View {
  let provider: ProviderStatus
  let defaultModel: DefaultModelRef
  @Environment(Session.self) private var session
  @State private var open: String?
  private var store: SettingsStore { session.settings }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        ModelMark(model: provider.mark, size: 16)
        Text(provider.name).font(Typeface.name(Metrics.body)).foregroundStyle(provider.enabled ? Palette.ink : Palette.ink3)
        Tag(text: provider.api.title)
        Text(provider.host).font(.system(size: Metrics.meta, design: .monospaced)).foregroundStyle(Palette.ink4).lineLimit(1)
        if !provider.enabled { Tag(text: "已停用") }
        if !provider.configured { Tag(text: "缺 Key", tone: Palette.roseInk, ground: Palette.roseSoft) }
        Spacer(minLength: 8)
        Button("编辑") { store.edit(provider) }.buttonStyle(QuietButton())
        Menu {
          Button(provider.enabled ? "停用" : "启用", systemImage: provider.enabled ? "pause" : "play") { store.setEnabled(!provider.enabled, provider: provider.id) }
            .disabled(!provider.enabled && provider.models.isEmpty)
          Divider()
          Button("删除服务商", systemImage: "trash", role: .destructive) { store.remove(provider: provider.id) }
        } label: {
          Image(systemName: "ellipsis").font(.system(size: 11, weight: .medium)).foregroundStyle(Palette.ink3).frame(width: 24, height: 24).contentShape(.rect)
        }
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        .accessibilityLabel("\(provider.name) 的更多操作")
      }
      .padding(.horizontal, 2)

      if provider.models.isEmpty {
        Text("这家还没有选模型。点「编辑」去挑几个。").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).padding(.horizontal, 2)
      } else {
        Card {
          ForEach(provider.models, id: \.id) { model in
            ModelRow(model: model, provider: provider, isDefault: defaultModel.provider == provider.id && defaultModel.modelId == model.id, open: $open)
          }
        }
        .opacity(provider.enabled ? 1 : 0.6)
      }
    }
    .padding(.bottom, 24)
    .animation(Motion.reveal, value: open)
  }
}

/// A model on one line: whose it is, its name, what it can take. A click opens the line onto its numbers.
private struct ModelRow: View {
  let model: ConfiguredModel
  let provider: ProviderStatus
  let isDefault: Bool
  @Binding var open: String?
  @Environment(Session.self) private var session
  @State private var hovered = false
  @State private var edit: ConfiguredModel?
  private var store: SettingsStore { session.settings }
  private var opened: Bool { open == model.id }

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 9) {
        ModelMark(model: ComposerModel(id: model.id, label: model.label ?? model.id, provider: provider.id, providerName: provider.name), size: 15)
        Text(model.label ?? model.id).font(.system(size: Metrics.ui, weight: isDefault ? .medium : .regular)).foregroundStyle(Palette.ink).lineLimit(1)
        if model.label != nil { Text(model.id).font(.system(size: Metrics.meta, design: .monospaced)).foregroundStyle(Palette.ink4).lineLimit(1) }
        if isDefault { Tag(text: "默认", tone: Palette.wisteriaInk, ground: Palette.wisteriaSoft) }
        Spacer(minLength: 8)
        if hovered && !isDefault && provider.enabled && !opened {
          Button("设为默认") { store.setDefault(provider: provider.id, model: model.id) }.buttonStyle(QuietButton())
        } else {
          if model.reasoning {
            let level = Thinking(model.thinking)
            HStack(spacing: 5) {
              ThinkingMeter(level: level)
              Text(level.title).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3)
            }
            .help("会先思考再回答")
          }
          if model.images { Image(systemName: "photo").font(.system(size: 10.5)).foregroundStyle(Palette.ink4).help("能看图") }
          Text(compact(model.contextWindow)).font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(Palette.ink3).frame(minWidth: 34, alignment: .trailing)
        }
        Image(systemName: "chevron.right").font(.system(size: Metrics.sidebarChevron, weight: .semibold)).foregroundStyle(Palette.ink4)
          .rotationEffect(.degrees(opened ? 90 : 0))
      }
      .padding(.horizontal, 14)
      .frame(height: 40)
      .contentShape(.rect)
      .onHover { hovered = $0 }
      .onTapGesture {
        open = opened ? nil : model.id
        edit = model
      }
      .accessibilityAddTraits(.isButton)
      .accessibilityValue(opened ? "已展开" : "已收起")

      if opened, let draft = Binding($edit) { details(draft) }
    }
    .background(opened ? Palette.paper.opacity(0.6) : .clear)
  }

  private func details(_ draft: Binding<ConfiguredModel>) -> some View {
    let valid = draft.wrappedValue.maxTokens < draft.wrappedValue.contextWindow && draft.wrappedValue.contextWindow >= 4_096 && draft.wrappedValue.maxTokens >= 256
    return VStack(alignment: .leading, spacing: 12) {
      HStack(alignment: .top, spacing: 12) {
        Labeled(label: "显示名称") {
          Field(prompt: model.id, text: Binding(get: { draft.wrappedValue.label ?? "" }, set: { draft.wrappedValue.label = $0.isEmpty ? nil : $0 }))
        }
        Labeled(label: "上下文窗口", note: "tokens") { NumberField(value: draft.contextWindow) }.frame(width: 120)
        Labeled(label: "单次最多输出", note: "tokens") { NumberField(value: draft.maxTokens, invalid: !valid) }.frame(width: 120)
      }
      HStack(spacing: 18) {
        HStack(spacing: 7) {
          Switch(isOn: Binding(
            get: { draft.wrappedValue.reasoning },
            set: { on in
              draft.wrappedValue.reasoning = on
              draft.wrappedValue.thinking = on ? (draft.wrappedValue.thinking ?? .medium) : nil
            }
          ))
          Text("会思考").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2)
        }
        HStack(spacing: 7) { Switch(isOn: draft.images); Text("能看图").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2) }
        Spacer(minLength: 0)
      }
      // The level this model starts a conversation on; the composer can still turn it up or down for one message.
      if draft.wrappedValue.reasoning {
        HStack(spacing: 10) {
          Text("思考强度").font(.system(size: Metrics.label, weight: .medium)).foregroundStyle(Palette.ink2)
          Choice(
            options: Thinking.allCases,
            selection: Binding(
              get: { Thinking(draft.wrappedValue.thinking) },
              set: { draft.wrappedValue.thinking = $0.protocolLevel }
            )
          ) { Text($0.title) }
          Text("这个模型开口前想多久").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
        }
      }
      HStack(spacing: 6) {
        if !valid { Text("输出上限要小于上下文窗口。").font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk) }
        Spacer(minLength: 0)
        Button("移除这个模型") { store.remove(model: model.id, from: provider.id); open = nil }.buttonStyle(QuietButton())
        Button("保存") { store.update(draft.wrappedValue, in: provider.id); open = nil }
          .buttonStyle(PrimaryButton()).disabled(!valid || draft.wrappedValue == model).opacity(!valid || draft.wrappedValue == model ? 0.45 : 1)
      }
    }
    .padding(.horizontal, 14).padding(.top, 4).padding(.bottom, 14)
    .transition(.mist(blur: 5, y: -4))
  }
}

private struct NumberField: View {
  @Binding var value: Int
  var invalid = false
  @FocusState private var focused: Bool

  var body: some View {
    TextField("", value: $value, format: .number.grouping(.automatic))
      .textFieldStyle(.plain)
      .font(.system(size: Metrics.ui).monospacedDigit())
      .foregroundStyle(Palette.ink)
      .focused($focused)
      .modifier(FieldRing(lit: focused, invalid: invalid))
  }
}

/// Which model does the small jobs Wivyn calls a model for on its own. Only jobs that exist are listed.
private struct SlotGroup: View {
  let models: ModelStatusValue
  @Environment(Session.self) private var session

  private var choices: [(provider: ProviderStatus, model: ConfiguredModel)] {
    models.providers.filter { $0.enabled && $0.configured }.flatMap { provider in provider.models.map { (provider, $0) } }
  }

  private func chosen(_ slot: DefaultModelRef?) -> String {
    guard let slot else { return "跟随默认模型" }
    return choices.first { $0.provider.id == slot.provider && $0.model.id == slot.modelId }
      .map { $0.model.label ?? $0.model.id } ?? "跟随默认模型"
  }

  var body: some View {
    SettingsGroup(title: "用途") {
      slotRow("给对话起名", note: "新对话的标题由它来起。挑个便宜快的就够。",
              value: models.slots?.title, identifier: "models.titleSlot", save: session.settings.setTitleModel)
      slotRow("回合后内省", note: "每批对话落定后整理记忆和心境。固定使用一个模型。",
              value: models.slots?.mind, identifier: "models.mindSlot", save: session.settings.setMindModel)
    }
  }

  private func slotRow(_ title: String, note: String, value: DefaultModelRef?, identifier: String,
                       save: @escaping (DefaultModelRef?) -> Void) -> some View {
    SettingsRow(title: title, note: note) {
      Menu {
        Button("跟随默认模型") { save(nil) }
        Divider()
        ForEach(choices.indices, id: \.self) { index in
          let choice = choices[index]
          Button("\(choice.model.label ?? choice.model.id) · \(choice.provider.name)") {
            save(DefaultModelRef(provider: choice.provider.id, modelId: choice.model.id))
          }
        }
      } label: {
        HStack(spacing: 5) {
          Text(chosen(value))
            .font(.system(size: Metrics.label, weight: .medium))
            .foregroundStyle(Palette.ink)
          Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(Palette.ink3)
        }
        .padding(.horizontal, 10)
        .frame(height: 26)
        .background(Palette.well, in: .rect(cornerRadius: 7))
        .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
        .contentShape(.rect)
      }
      .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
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

// MARK: Adding and changing a provider

/// One path down the form: pick who, paste the Key, fetch what they offer, tick, try, save.
private struct ProviderForm: View {
  @Environment(Session.self) private var session
  @State private var manual = ""
  @State private var filter = ""
  private var store: SettingsStore { session.settings }

  var body: some View {
    let store = session.settings
    if let current = store.draft {
      // The closing animation can still read its fields after the store clears the draft.
      let draft = Binding(get: { store.draft ?? current }, set: {
        guard store.draft != nil else { return }
        store.draft = $0
      })
      VStack(alignment: .leading, spacing: 0) {
        Text(draft.wrappedValue.isNew ? "添加服务商" : "编辑 \(draft.wrappedValue.name)").font(Typeface.display(17)).tracking(0.5).foregroundStyle(Palette.ink)
          .padding(.bottom, 16)

        VStack(alignment: .leading, spacing: 14) {
          if draft.wrappedValue.isNew { presets(draft) }
          Labeled(label: "协议") {
            Choice(options: ProviderApi.allCases, selection: draft.api) { Text($0.title) }
          }
          HStack(alignment: .top, spacing: 12) {
            Labeled(label: "名称") { Field(prompt: "怎么称呼这家", text: draft.name, accessibilityId: "provider.name") }.frame(width: 150)
            Labeled(label: "地址", note: draft.wrappedValue.api.urlNote) {
              Field(prompt: draft.wrappedValue.api.urlPrompt, text: draft.baseUrl, mono: true, accessibilityId: "provider.baseUrl")
            }
          }
          Labeled(label: "Key", note: keyNote(draft.wrappedValue)) {
            Field(
              prompt: draft.wrappedValue.hasKey && !draft.wrappedValue.needsKey ? "已保存，留空就沿用" : "sk-…",
              text: draft.apiKey,
              secret: true,
              mono: true,
              valid: draft.wrappedValue.hasKey && !draft.wrappedValue.needsKey && draft.wrappedValue.apiKey.isEmpty,
              accessibilityId: "provider.apiKey"
            )
          }
          models(draft)
        }

        Hairline().padding(.top, 18).padding(.bottom, 12).padding(.horizontal, -22)
        HStack(spacing: 8) {
          Button { store.test() } label: {
            HStack(spacing: 6) {
              if store.trial == .running { Spinner(size: 10) }
              Text(store.trial == .running ? "正在试" : "测试连接")
            }
          }
          .buttonStyle(QuietButton()).disabled(draft.wrappedValue.models.isEmpty || draft.wrappedValue.needsKey || store.trial == .running)
          .help("用第一个选中的模型说一句话，确认真的通")
          .accessibilityIdentifier("provider.test")
          if store.trial == .passed {
            Label("通了，\(draft.wrappedValue.models.first?.id ?? "") 有回音", systemImage: "checkmark").font(.system(size: Metrics.meta)).foregroundStyle(Palette.moss)
              .accessibilityIdentifier("provider.testPassed")
          } else if let words = store.trial.words {
            Text(words).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk).lineLimit(2)
          }
          Spacer(minLength: 8)
          Button("取消") { store.draft = nil }.buttonStyle(QuietButton())
          Button("保存") { store.saveDraft() }.buttonStyle(PrimaryButton()).keyboardShortcut(.defaultAction)
            .disabled(!draft.wrappedValue.ready).opacity(draft.wrappedValue.ready ? 1 : 0.45)
            .accessibilityIdentifier("provider.save")
        }
      }
      .padding(.horizontal, 22).padding(.top, 20).padding(.bottom, 14)
      .frame(width: 540)
      .onChange(of: draft.wrappedValue.api) { store.draftMoved() }
      .onChange(of: draft.wrappedValue.baseUrl) { store.draftMoved() }
      .onChange(of: draft.wrappedValue.apiKey) { store.draftMoved() }
    }
  }

  private func keyNote(_ draft: ProviderDraft) -> String? {
    if draft.hasKey, draft.savedBaseUrl != draft.baseUrl.trimmingCharacters(in: .whitespaces) || draft.savedApi != draft.api {
      return "地址或协议换了，Key 得重新填"
    }
    return draft.baseUrl.contains("localhost") || draft.baseUrl.contains("127.0.0.1") ? "本机服务不验 Key，随便填一个" : nil
  }

  private func presets(_ draft: Binding<ProviderDraft>) -> some View {
    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 5), spacing: 6) {
      ForEach(ProviderPreset.allCases) { preset in
        let chosen = draft.wrappedValue.baseUrl == preset.baseUrl && draft.wrappedValue.api == preset.api
        Button {
          draft.wrappedValue.name = preset.name
          draft.wrappedValue.api = preset.api
          draft.wrappedValue.baseUrl = preset.baseUrl
          if preset == .ollama, draft.wrappedValue.apiKey.isEmpty {
            draft.wrappedValue.apiKey = "ollama"
          }
        } label: {
          HStack(spacing: 6) {
            ModelMark(model: preset.mark, size: 13)
            Text(preset.name).font(.system(size: Metrics.label, weight: chosen ? .medium : .regular)).foregroundStyle(Palette.ink).lineLimit(1)
          }
          .frame(maxWidth: .infinity).frame(height: 30)
          .background(chosen ? Palette.wisteriaSoft : Palette.paper, in: .rect(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(chosen ? Palette.wisteria : Palette.line, lineWidth: chosen ? 1 : 0.5))
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
      }
      Button {
        draft.wrappedValue.name = ""
        draft.wrappedValue.api = .openaiCompletions
        draft.wrappedValue.baseUrl = ""
      } label: {
        Text("自定义").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
          .frame(maxWidth: .infinity).frame(height: 30)
          .background(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.line2, style: StrokeStyle(lineWidth: 0.5, dash: [3, 2.5])))
          .contentShape(.rect)
      }
      .buttonStyle(.plain)
    }
  }

  private func models(_ draft: Binding<ProviderDraft>) -> some View {
    let chosen = draft.wrappedValue.models
    // What the provider offers, and whatever was chosen by hand or before and is not in that list.
    let listed = (store.found ?? []) + chosen.map(\.id).filter { !(store.found ?? []).contains($0) }
    let shown = listed.filter { filter.isEmpty || $0.localizedCaseInsensitiveContains(filter) }
    return Labeled(label: "模型", note: chosen.isEmpty ? "至少选一个" : "已选 \(chosen.count) 个") {
      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 8) {
          Button { store.discover() } label: {
            HStack(spacing: 6) {
              if store.discovery == .running { Spinner(size: 10) } else { Image(systemName: "arrow.down.circle").font(.system(size: 11)) }
              Text(store.discovery == .running ? "正在问这家有哪些模型" : store.found == nil ? "获取模型" : "重新获取")
            }
          }
          .buttonStyle(QuietButton()).disabled(URL(string: draft.wrappedValue.baseUrl)?.host() == nil || draft.wrappedValue.needsKey || store.discovery == .running)
          .background(Palette.well, in: .rect(cornerRadius: 6))
          .accessibilityIdentifier("provider.discover")
          if let words = store.discovery.words { Text(words).font(.system(size: Metrics.meta)).foregroundStyle(Palette.roseInk).lineLimit(2) }
          Spacer(minLength: 0)
          if listed.count > 10 { Field(prompt: "筛一下", text: $filter).frame(width: 130) }
        }
        if !listed.isEmpty {
          ScrollView {
            LazyVStack(spacing: 0) {
              ForEach(shown, id: \.self) { id in
                FoundRow(id: id, model: chosen.first { $0.id == id }) { store.toggle(found: id) }
              }
            }
            .padding(4)
          }
          .frame(height: min(CGFloat(max(shown.count, 1)) * 28 + 8, 176))
          .background(Palette.paper, in: .rect(cornerRadius: 9))
          .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.line, lineWidth: 0.5))
        }
        HStack(spacing: 8) {
          Field(prompt: "或者手动填模型 ID", text: $manual, mono: true, accessibilityId: "provider.manualModel")
          Button("加上") {
            store.toggle(found: manual.trimmingCharacters(in: .whitespaces))
            manual = ""
          }
          .buttonStyle(QuietButton())
          .disabled(manual.trimmingCharacters(in: .whitespaces).isEmpty || chosen.contains { $0.id == manual.trimmingCharacters(in: .whitespaces) })
          .accessibilityIdentifier("provider.addManualModel")
        }
      }
    }
  }
}

/// A model the provider offers: ticked, it says what Wivyn takes it to be able to hold.
private struct FoundRow: View {
  let id: String
  let model: ConfiguredModel?
  let toggle: () -> Void

  var body: some View {
    Button(action: toggle) {
      HStack(spacing: 8) {
        Image(systemName: model == nil ? "circle" : "checkmark.circle.fill").font(.system(size: 12))
          .foregroundStyle(model == nil ? Palette.line2 : Palette.wisteria)
        Text(id).font(.system(size: Metrics.label, design: .monospaced)).foregroundStyle(model == nil ? Palette.ink2 : Palette.ink).lineLimit(1)
        Spacer(minLength: 8)
        if let model {
          if model.reasoning { Text("会思考").font(.system(size: 10.5)).foregroundStyle(Palette.ink4) }
          Text(compact(model.contextWindow)).font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(Palette.ink3)
        }
      }
      .padding(.horizontal, 8)
      .frame(height: 28)
      .modifier(Haze(radius: 6, instant: true))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(model == nil ? [] : .isSelected)
    .accessibilityIdentifier("provider.found.\(id)")
  }
}
