import SwiftUI
import WivynKit

/// Where Wivyn stops for the owner, a question or a plan, there is no card around a card: the words stand on the page
/// like any of Wivyn's, and only the choices are a raised list, rows parted by hairlines.
private struct Rows<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    VStack(spacing: 0) {
      Group(subviews: content) { rows in
        ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
          if index > 0 { Rectangle().fill(Palette.lineSoft).frame(height: 0.5).padding(.leading, 40) }
          row
        }
      }
    }
    .background(Palette.surface, in: .rect(cornerRadius: Metrics.radius))
    .clipShape(.rect(cornerRadius: Metrics.radius))
    .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Palette.line, lineWidth: 0.5))
    .shadow(color: Palette.shadow.opacity(0.03), radius: 8, y: 2)
  }
}

/// The small line over a question or a plan that says what it is.
private struct Mark<Lead: View>: View {
  let text: String
  @ViewBuilder let lead: Lead

  var body: some View {
    HStack(spacing: 6) {
      lead.frame(width: 12)
      Text(text).font(.system(size: Metrics.meta, weight: .medium)).foregroundStyle(Palette.ink3)
    }
  }
}

/// Waiting, not working: a dot that breathes, where work would turn.
private struct WaitingDot: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var dim = false

  var body: some View {
    Circle().fill(Palette.fog).frame(width: 6, height: 6)
      .opacity(dim ? 0.35 : 1)
      .animation(reduceMotion ? nil : .easeInOut(duration: 1.1).repeatForever(), value: dim)
      .onAppear { dim = true }
  }
}

/// A settled card is one quiet line: it happened, and it no longer asks for anything.
private struct Settled: View {
  let symbol: String
  let lead: String
  let text: String
  var result: String?

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 6) {
      Image(systemName: symbol).font(.system(size: 10.5)).foregroundStyle(Palette.ink4)
      Text(lead).foregroundStyle(Palette.ink3)
      Text(text).foregroundStyle(Palette.ink2).lineLimit(1)
      if let result {
        Image(systemName: "arrow.right").font(.system(size: 8.5, weight: .semibold)).foregroundStyle(Palette.ink4)
        Text(result).fontWeight(.medium).foregroundStyle(Palette.ink).lineLimit(1)
      }
    }
    .font(.system(size: Metrics.label))
    .frame(minHeight: 22)
  }
}

/// `ask_owner`: Wivyn waits here until the owner answers, with one of the choices or, in the composer, in their own words.
struct AskCard: View {
  let step: Step
  @Environment(Session.self) private var session

  var body: some View {
    let callId = step.tool.callId
    let question = step.question
    let confirmedAnswer = question.answer ?? session.confirmedAnswer(for: callId)
    let answering = session.isAnsweringAsk(callId)
    let errorMessage = session.askError(for: callId)

    if let answer = confirmedAnswer {
      Settled(symbol: "questionmark.bubble", lead: "问你", text: question.text, result: answer)
    } else if step.state != .waiting {
      Settled(symbol: "questionmark.bubble", lead: "问你", text: question.text, result: "没有回答")
    } else {
      VStack(alignment: .leading, spacing: 10) {
        Mark(text: answering ? "正在提交回答…" : "等你回答") { WaitingDot() }
        VStack(alignment: .leading, spacing: 3) {
          Text(question.text).font(.system(size: Metrics.body, weight: .semibold)).tracking(Metrics.bodyTracking).foregroundStyle(Palette.ink)
            .textSelection(.enabled)
          // The detail is Markdown like any reply; as plain text its backticks and asterisks showed (WIVYN-116).
          if let detail = question.detail {
            Prose(text: detail, live: false).padding(.horizontal, -Prose.bleed)
          }
        }
        if !question.options.isEmpty {
          Rows {
            ForEach(Array(question.options.enumerated()), id: \.offset) { index, option in
              OptionRow(index: index + 1, option: option, disabled: answering) {
                session.answerAsk(callId: callId, answer: option.label)
              }
            }
          }
          .padding(.top, 2)
        }
        if !question.allowsText {
          Text("请从上方选项中选择一个回答。")
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink4)
        }
        if let errorMessage {
          CardErrorLine(text: errorMessage)
        }
      }
    }
  }
}

private struct OptionRow: View {
  let index: Int
  let option: Question.Option
  var disabled = false
  let choose: () -> Void
  @State private var hovered = false

  var body: some View {
    Button(action: choose) {
      HStack(alignment: .firstTextBaseline, spacing: 10) {
        Text(String(index))
          .font(.system(size: Metrics.meta, weight: .medium).monospacedDigit())
          .foregroundStyle(hovered && !disabled ? Palette.wisteriaInk : Palette.ink3)
          .frame(width: 18, height: 18)
          .background(hovered && !disabled ? Palette.wisteriaSoft : Palette.well, in: .rect(cornerRadius: 5))
        VStack(alignment: .leading, spacing: 2) {
          Text(option.label).font(.system(size: Metrics.ui, weight: .medium)).foregroundStyle(disabled ? Palette.ink3 : Palette.ink)
          if let description = option.description {
            Text(description).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3)
          }
        }
        Spacer(minLength: 8)
        Text("⌘\(index)").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4).opacity(hovered && !disabled ? 1 : 0)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 9)
      .modifier(Haze(radius: 0, active: !disabled, instant: true))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .disabled(disabled)
    .keyboardShortcut(KeyEquivalent(Character(String(index))), modifiers: .command)
    .onHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .accessibilityIdentifier("ask.option.\(index)")
  }
}

/// `plan_ready`: the plan to read, its steps, and the one action that lets Wivyn begin. Only the plan the core calls
/// ready can be started; an older one, or one already started, is a line.
struct PlanCard: View {
  let step: Step
  let ready: Bool
  var busy = false
  @Environment(Session.self) private var session

  var body: some View {
    let callId = step.tool.callId
    let plan = step.plan
    let started = session.wasPlanStarted(callId: callId)
    let starting = session.isStartingPlan(callId)
    let errorMessage = session.planError(for: callId)

    if !ready {
      Settled(symbol: "list.bullet.rectangle", lead: "计划", text: "\(plan.steps.count) 步", result: started ? "已开始" : nil)
    } else {
      VStack(alignment: .leading, spacing: 10) {
        Mark(text: "计划") { Image(systemName: "list.bullet.rectangle").font(.system(size: 10.5)).foregroundStyle(Palette.petal) }
        Prose(text: plan.text, live: false).padding(.horizontal, -Prose.bleed)
        Rows {
          ForEach(Array(plan.steps.enumerated()), id: \.offset) { index, text in
            HStack(alignment: .firstTextBaseline, spacing: 10) {
              Text("\(index + 1)").font(.system(size: Metrics.meta, weight: .medium).monospacedDigit()).foregroundStyle(Palette.ink4).frame(width: 18)
              Text(text).font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
              Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
          }
        }
        .padding(.top, 2)
        if let errorMessage {
          CardErrorLine(text: errorMessage)
        }
        HStack(spacing: 10) {
            Text("开始之前只看不改。想调整，直接在下面说。").font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4)
            Spacer(minLength: 0)
            Button { session.startPlan(callId: callId) } label: {
              HStack(spacing: 7) {
                Text(starting ? "正在开始…" : "开始执行")
                if !starting {
                  Text("⌘↩").font(.system(size: Metrics.meta)).opacity(0.65)
                }
              }
            }
            .buttonStyle(PrimaryButton())
            .disabled(busy || starting)
            .keyboardShortcut(.return, modifiers: .command)
            .accessibilityIdentifier("plan.start")
          }
        }
      }
    }
  }

  private struct CardErrorLine: View {
    let text: String

    var body: some View {
      HStack(spacing: 6) {
        Image(systemName: "exclamationmark.circle.fill")
          .font(.system(size: 10.5))
          .foregroundStyle(Palette.rose)
        Text(text)
          .font(.system(size: Metrics.meta))
          .foregroundStyle(Palette.roseInk)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  /// A turn that failed. The core says only that the provider failed, so the line claims no more than that. It is a
  /// line of the transcript, not a banner: the mark is rose, the words are ink.
  struct FailureNote: View {
    var canRetry = true
    var retry: () -> Void = {}
    @State private var hovered = false

    var body: some View {
      HStack(spacing: 7) {
        Image(systemName: "exclamationmark.circle.fill").font(.system(size: 11)).foregroundStyle(Palette.rose)
        Text("模型那边出错了，这一轮没有做完。")
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.ink2)
          .accessibilityIdentifier("transcript.failureNote")
        Button(action: retry) {
          Text("重试")
            .font(.system(size: Metrics.label, weight: .medium))
            .foregroundStyle(!canRetry ? Palette.ink4 : hovered ? Palette.wisteriaHover : Palette.wisteriaInk)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!canRetry)
        .onHover { hovered = $0 }
        .accessibilityLabel("重试失败轮次")
        .accessibilityIdentifier("transcript.retryFailedTurn")
      }
      .frame(minHeight: 22)
    }
  }

  /// A turn that was stopped before finishing: what was written stays, and this marks where it ends.
  struct StoppedNote: View {
    var readOnly = false

    var body: some View {
      HStack(spacing: 6) {
        Image(systemName: "stop.circle").font(.system(size: 10.5))
        Text(readOnly ? "这次探索先停在这里了" : "你停下了这一轮")
          .accessibilityIdentifier("transcript.stoppedNote")
      }
      .font(.system(size: Metrics.meta))
      .foregroundStyle(Palette.ink4)
    }
  }

  /// Wivyn's task list on the composer's top edge: one line with where it stands, the whole list on a click.
  struct TodoStrip: View {
    let todos: [Todo]
    @State private var open = false
    @State private var hovered = false

    private var done: Int { todos.count { $0.status == .completed } }
    private var current: Todo? { todos.first { $0.status == .inProgress } ?? todos.first { $0.status == .pending } }

    var body: some View {
      VStack(alignment: .leading, spacing: 0) {
        Button { open.toggle() } label: {
          HStack(spacing: 8) {
            Progress(fraction: Double(done) / Double(max(todos.count, 1)))
            Text(current?.content ?? "都做完了").font(.system(size: Metrics.label)).foregroundStyle(Palette.ink2).lineLimit(1).contentTransition(.opacity)
            Spacer(minLength: 8)
            Text("\(done)/\(todos.count)").font(.system(size: Metrics.meta).monospacedDigit()).foregroundStyle(Palette.ink4)
            Image(systemName: "chevron.up").font(.system(size: 8.5, weight: .semibold)).foregroundStyle(Palette.ink4)
              .rotationEffect(.degrees(open ? 180 : 0)).opacity(open || hovered ? 1 : 0.55)
          }
          .padding(.horizontal, 14)
          .frame(height: 32)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .accessibilityLabel("任务清单，完成 \(done) 项，共 \(todos.count) 项")

        if open {
          Checklist(todos: todos).padding(.horizontal, 14).padding(.bottom, 11).transition(.mist(blur: 5, y: 4))
        }
      }
      .animation(Motion.reveal ?? Motion.leave, value: open)
      .animation(Motion.reveal ?? Motion.leave, value: todos)
    }
  }

  private struct Progress: View {
    let fraction: Double

    var body: some View {
      ZStack {
        Circle().stroke(Palette.line2, lineWidth: 1.6)
        Circle().trim(from: 0, to: fraction).stroke(fraction >= 1 ? Palette.moss : Palette.wisteria, style: StrokeStyle(lineWidth: 1.6, lineCap: .round)).rotationEffect(.degrees(-90))
      }
      .frame(width: 11, height: 11)
    }
  }

  // MARK: Turn file changes & Rewind (WIVYN-110 / WIVYN-115)

  /// A restrained one-line summary of the files a settled turn modified, opening onto concise file rows on request
  /// without adding a heavy IDE diff pane to the reading column (`PRODUCT.md`).
  struct TurnChangesNote: View {
    let summary: TurnChangesSummary
    var canRewind = false
    var onViewDiff: () -> Void = {}
    var onRewind: () -> Void = {}
    @State private var open = false

    private var totalAdded: Int { summary.files.reduce(0) { $0 + $1.addedLines } }
    private var totalRemoved: Int { summary.files.reduce(0) { $0 + $1.removedLines } }

    var body: some View {
      if !summary.files.isEmpty {
        VStack(alignment: .leading, spacing: 0) {
          HStack(spacing: 10) {
          Button { open.toggle() } label: {
            HStack(spacing: 7) {
              Image(systemName: "doc.badge.gearshape")
                .font(.system(size: 10.5))
                .foregroundStyle(Palette.ink4)
              Text("改了 \(summary.files.count) 个文件")
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink3)
              if totalAdded > 0 {
                Text("+\(totalAdded)")
                  .font(.system(size: Metrics.meta, design: .monospaced))
                  .foregroundStyle(Palette.moss)
              }
              if totalRemoved > 0 {
                Text("−\(totalRemoved)")
                  .font(.system(size: Metrics.meta, design: .monospaced))
                  .foregroundStyle(Palette.roseInk)
              }
              Image(systemName: "chevron.right")
                .font(.system(size: 7.5, weight: .semibold))
                .foregroundStyle(Palette.ink4)
                .rotationEffect(.degrees(open ? 90 : 0))
            }
            .frame(height: 22)
            .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .accessibilityIdentifier("transcript.turnChanges.\(summary.requestId)")

          Button(action: onViewDiff) {
            HStack(spacing: 4) {
              Image(systemName: "doc.text.magnifyingglass")
                .font(.system(size: 9.5, weight: .medium))
              Text("查看改动")
                .font(.system(size: Metrics.meta))
            }
            .foregroundStyle(Palette.ink3)
            .frame(height: 22)
            .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .help("预览本轮修改的文件差异")
          .accessibilityLabel("查看本轮改动详情")
          .accessibilityIdentifier("transcript.turnChanges.diff.\(summary.requestId)")

          // The place the owner looks when they want these changes gone; it waits while a turn is running.
          Button(action: onRewind) {
            HStack(spacing: 4) {
              Image(systemName: "arrow.uturn.backward")
                .font(.system(size: 9.5, weight: .medium))
              Text("回退")
                .font(.system(size: Metrics.meta))
            }
            .foregroundStyle(Palette.ink3)
            .frame(height: 22)
            .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .disabled(!canRewind)
          .opacity(canRewind ? 1 : 0.4)
          .help(canRewind ? "回退到此轮之前…" : "这一轮结束后才能回退")
          .accessibilityLabel("回退到此轮之前")
          .accessibilityIdentifier("transcript.turnChanges.rewind.\(summary.requestId)")
          Spacer(minLength: 0)
        }

        if open {
          VStack(alignment: .leading, spacing: 5) {
            ForEach(summary.files, id: \.path) { file in
              HStack(spacing: 8) {
                Tag(
                  text: file.action.label,
                  tone: file.action == .deleted ? Palette.roseInk : file.action == .created ? Palette.moss : Palette.ink3
                )
                Text(file.displayPath)
                  .font(.system(size: Metrics.meta, design: .monospaced))
                  .foregroundStyle(Palette.ink2)
                  .lineLimit(1)
                  .truncationMode(.middle)
                if file.viaSubagent {
                  Tag(text: "子任务")
                }
                Spacer(minLength: 8)
                if file.addedLines > 0 {
                  Text("+\(file.addedLines)")
                    .font(.system(size: Metrics.meta, design: .monospaced))
                    .foregroundStyle(Palette.moss)
                }
                if file.removedLines > 0 {
                  Text("−\(file.removedLines)")
                    .font(.system(size: Metrics.meta, design: .monospaced))
                    .foregroundStyle(Palette.roseInk)
                }
              }
            }
            if summary.hasUnknownEffects {
              Text("这一轮还执行了终端命令，可能包含未在此列出的其他改动。")
                .font(.system(size: Metrics.meta))
                .foregroundStyle(Palette.ink4)
                .padding(.top, 2)
            }
          }
          .padding(.horizontal, 10)
          .padding(.vertical, 8)
          .background(Palette.well, in: .rect(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.line, lineWidth: 0.5))
          .padding(.top, 4)
          .transition(.mist(blur: 4, y: -4))
        }
      }
      .animation(Motion.reveal ?? Motion.leave, value: open)
    }
  }
}

private extension TurnChangedFile.Action {
  var label: String {
    switch self {
    case .created: "新建"
    case .modified: "修改"
    case .deleted: "删除"
    }
  }
}

extension RewindMode: @retroactive Identifiable {
  public var id: Self { self }
  var label: String {
    switch self {
    case .conversationAndFiles: "恢复文件并分叉对话"
    case .conversationOnly: "仅分叉对话"
    }
  }
}

extension RewindConflictDecision: @retroactive Identifiable {
  public var id: Self { self }
  var label: String {
    switch self {
    case .skip: "保留现状"
    case .overwrite: "还原覆盖"
    }
  }
}

struct RewindSheet: View {
  @Environment(Session.self) private var session
  @State private var filesHeight: CGFloat = 0

  var body: some View {
    if let current = session.rewindSheet {
      let modeBinding = Binding<RewindMode>(
        get: { session.rewindSheet?.mode ?? current.mode },
        set: { session.rewindSheet?.mode = $0 }
      )
      VStack(alignment: .leading, spacing: 0) {
        Text("回退到此轮之前")
          .font(Typeface.display(17))
          .tracking(0.5)
          .foregroundStyle(Palette.ink)
        Text("从这条消息之前分叉出一段新对话继续，原来的对话会完整保留。")
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.ink3)
          .padding(.top, 6)
          .padding(.bottom, 16)

        if current.loading {
          HStack(spacing: 8) {
            Spinner(size: 11)
            Text("正在核对文件与轮次状态…")
              .font(.system(size: Metrics.label))
              .foregroundStyle(Palette.ink3)
          }
          .padding(.vertical, 24)
        } else if let preview = current.preview {
          VStack(alignment: .leading, spacing: 12) {
            Choice(options: RewindMode.allCases, selection: modeBinding) { Text($0.label) }

            if current.mode == .conversationAndFiles {
              if preview.hasUnknownEffects || preview.hasRunningProcesses {
                Banner(
                  symbol: "exclamationmark.circle",
                  text: preview.hasRunningProcesses
                    ? "当前仍有后台进程在运行，回退文件后可能被后台进程再次写入。"
                    : "被撤回的轮次执行过终端命令，未经过文件工具的外部改动不会被自动撤回。"
                )
              }

              if preview.files.isEmpty {
                Text("这 \(preview.undoneTurns) 轮没有需要恢复的受追踪文件改动，确认后将直接分叉对话。")
                  .font(.system(size: Metrics.label))
                  .foregroundStyle(Palette.ink3)
                  .padding(.vertical, 6)
              } else {
                ScrollView {
                  VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(preview.files.enumerated()), id: \.element.path) { idx, file in
                      if idx > 0 { Hairline() }
                      rewindFileRow(file)
                    }
                  }
                  .padding(.horizontal, 10)
                  .background(Palette.paper, in: .rect(cornerRadius: 9))
                  .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.line, lineWidth: 0.5))
                  .onGeometryChange(for: CGFloat.self, of: \.size.height) { filesHeight = $0 }
                }
                // A short list keeps its own height instead of the scroll view's whole allowance.
                .frame(height: min(max(filesHeight, 1), 220))
              }
            } else {
              Text("磁盘上的文件保持现在这样不动，只从这 \(preview.undoneTurns) 轮之前分叉出新对话。")
                .font(.system(size: Metrics.label))
                .foregroundStyle(Palette.ink3)
                .padding(.vertical, 6)
            }

            EraseMindRow(erase: Binding(get: { session.rewindSheet?.eraseMind ?? false }, set: { session.rewindSheet?.eraseMind = $0 }))
          }
        }

        if let error = current.error {
          Text(error)
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.roseInk)
            .padding(.top, 10)
        }

        Hairline().padding(.top, 16).padding(.bottom, 12).padding(.horizontal, -22)
        HStack(spacing: 8) {
          Spacer()
          Button("取消") { session.closeRewind() }
            .buttonStyle(QuietButton())
            .disabled(current.applying)
          Button {
            session.confirmRewind()
          } label: {
            HStack(spacing: 6) {
              if current.applying { Spinner(size: 10) }
              Text(current.applying ? "正在回退…" : "确认回退")
            }
          }
          .buttonStyle(PrimaryButton())
          .keyboardShortcut(.defaultAction)
          .disabled(current.loading || current.applying || current.preview == nil)
          .opacity(current.loading || current.applying || current.preview == nil ? 0.45 : 1)
          .accessibilityIdentifier("rewind.confirm")
        }
      }
      .padding(.horizontal, 22)
      .padding(.top, 20)
      .padding(.bottom, 14)
      .frame(width: 520)
    }
  }

  @ViewBuilder
  private func rewindFileRow(_ file: RewindPreviewFile) -> some View {
    let decisionBinding = Binding<RewindConflictDecision>(
      get: { session.rewindSheet?.decisions[file.path] ?? .skip },
      set: { session.rewindSheet?.decisions[file.path] = $0 }
    )
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        Text(file.displayPath)
          .font(.system(size: Metrics.meta, design: .monospaced))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
          .truncationMode(.middle)
        Spacer(minLength: 8)
        switch file.status {
        case .clean:
          Tag(
            text: file.action == .delete ? "删除新建文件" : "恢复原内容",
            tone: file.action == .delete ? Palette.roseInk : Palette.moss
          )
        case .conflict:
          Tag(text: "外部已修改", tone: Palette.roseInk, ground: Palette.roseSoft)
        case .incomplete:
          Tag(text: "基线不完整 · 跳过", tone: Palette.ink4)
        }
      }
      if file.status == .conflict {
        HStack {
          Text("此后在外部改过：")
            .font(.system(size: Metrics.meta))
            .foregroundStyle(Palette.ink3)
          Spacer()
          Choice(options: RewindConflictDecision.allCases, selection: decisionBinding) { Text($0.label) }
        }
      }
    }
    .padding(.vertical, 9)
  }
}

/// Off, she keeps the undone turns and only weighs them less; on, what they left in her mind goes with them. The line
/// under it says which, in the owner's words, as the switch moves.
private struct EraseMindRow: View {
  @Binding var erase: Bool

  var body: some View {
    HStack(alignment: .top, spacing: 14) {
      VStack(alignment: .leading, spacing: 4) {
        Text("连同被回退轮次产生的心智记录一并抹除").font(.system(size: Metrics.ui)).foregroundStyle(Palette.ink)
        Text(erase ? "这几轮里她记下的事、生出的心事和推断都会抹掉，她不会再想起。心境是连着的，不跟着退。" : "关着时，她会记得这几轮发生过，只是不再那么当真。")
          .font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink3).lineSpacing(2)
          .fixedSize(horizontal: false, vertical: true)
          .id(erase)
          .transition(.asymmetric(insertion: .mist(blur: 4, y: 4), removal: .opacity))
      }
      Spacer(minLength: 8)
      Switch(isOn: $erase).accessibilityIdentifier("rewind.eraseMind")
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .background(Palette.paper, in: .rect(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Palette.line, lineWidth: 0.5))
    .animation(Motion.spring(0.3) ?? Motion.leave, value: erase)
  }
}
