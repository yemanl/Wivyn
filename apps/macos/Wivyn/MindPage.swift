import SwiftUI
import WivynKit

/// 心智: where the owner looks at her and tends her. Three facets of one mind — 脉络 (her days and what she carries),
/// 记忆 (what she remembers and where each memory came from) and 修枝 (every change to her mind, each one able to be
/// taken back). Quiet by rule: no figures anywhere on it, no meters, no graphs (docs/design/README.md#the-mind-page).
struct MindPage: View {
  @Environment(Session.self) private var session

  var body: some View {
    @Bindable var mind = session.mind
    VStack(spacing: 0) {
      HStack(spacing: 16) {
        Choice(options: MindStore.Facet.allCases, selection: $mind.facet, identifier: { "mind.facet.\($0.rawValue)" }) { Text($0.title) }
        Spacer(minLength: 16)
        MindStateLine()
      }
      .padding(.horizontal, 20)
      .padding(.top, 14)
      .padding(.bottom, 6)

      ZStack {
        switch mind.facet {
        case .thread: ThreadFacet()
        case .memory: MemoryFacet()
        case .prune: PruneFacet()
        }
      }
      .id(mind.facet)
      // A facet comes into focus in place; it does not slide in from the side it was picked on.
      .transition(.asymmetric(insertion: .mist(blur: 6, scale: 0.99), removal: .opacity.animation(Motion.leave)))
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .animation(Motion.spring(0.34) ?? Motion.leave, value: mind.facet)
    .sheet(mind.form != nil, close: { mind.form = nil }) { MindForm() }
    .background { facetKeys }
    .onAppear { mind.load() }
  }

  /// ⌘1, ⌘2 and ⌘3 go to the facets.
  private var facetKeys: some View {
    ForEach(Array(MindStore.Facet.allCases.enumerated()), id: \.element) { index, facet in
      Button(facet.title) { session.mind.facet = facet }
        .keyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: .command)
        .opacity(0).accessibilityHidden(true)
    }
  }
}

/// How she is right now, in a few words at the top of the page: awake, asleep, or out on an exploration of her own;
/// and, when something was done to her mind that the owner must see, a mark that leads to it.
private struct MindStateLine: View {
  @Environment(Session.self) private var session

  var body: some View {
    let mind = session.mind
    HStack(spacing: 14) {
      if !mind.alarms.isEmpty {
        Button { session.mind.facet = .prune } label: {
          HStack(spacing: 5) {
            Image(systemName: "exclamationmark.shield").font(.system(size: 10.5, weight: .medium))
            Text("有异样")
          }
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.roseInk)
          .padding(.horizontal, 8).frame(height: 22)
          .background(Palette.roseSoft, in: .rect(cornerRadius: 6))
          .contentShape(.rect)
        }
        .buttonStyle(Squish())
        .help("去修枝里看")
        .transition(.mist(blur: 4, scale: 0.8))
      }
      if let error = mind.sleepError {
        Text(error)
          .font(.system(size: Metrics.label))
          .foregroundStyle(Palette.roseInk)
          .lineLimit(1)
          .transition(.mist(blur: 4, scale: 0.9))
      }
      HStack(spacing: 7) {
        mark(mind.state).frame(width: 12)
        Text(words(mind)).font(.system(size: Metrics.label)).foregroundStyle(Palette.ink3).lineLimit(1)
        if mind.state == .exploring, let live = mind.explorations.first(where: \.live) {
          Button("去看看") { session.openExploration(live.conversationId) }
            .buttonStyle(.plain)
            .font(.system(size: Metrics.label, weight: .medium))
            .foregroundStyle(Palette.wisteriaInk)
        }
      }
      .id(mind.state)
      .transition(.asymmetric(insertion: .mist(blur: 4, y: 5), removal: .mist(blur: 4, y: -5)))
      if mind.state == .awake {
        Button { session.mind.sleepNow() } label: {
          HStack(spacing: 5) {
            Image(systemName: "moon").font(.system(size: 10, weight: .medium))
            Text("睡一觉")
          }
          .font(.system(size: Metrics.label, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
          .padding(.horizontal, 8).frame(height: 22)
          .background(Palette.wisteriaSoft, in: .rect(cornerRadius: 6))
          .contentShape(.rect)
        }
        .buttonStyle(Squish())
        .disabled(mind.triggeringSleep)
        .accessibilityIdentifier("mind.sleepNow")
        .help("现在把最近的经历整理一遍")
        .transition(.mist(blur: 4, scale: 0.9))
      }
    }
    .animation(Motion.spring(0.3) ?? Motion.leave, value: mind.state)
    .animation(Motion.spring(0.26) ?? Motion.leave, value: mind.sleepError)
    .accessibilityElement(children: .contain)
  }

  @ViewBuilder private func mark(_ state: MindState) -> some View {
    switch state {
    case .awake: Circle().fill(Palette.petal).frame(width: 5, height: 5)
    case .sleeping: Image(systemName: "moon").font(.system(size: 10, weight: .medium)).foregroundStyle(Palette.fog).modifier(Breathing())
    case .exploring: Bud()
    }
  }

  private func words(_ mind: MindStore) -> String {
    switch mind.state {
    case .awake: "醒着 · " + (mind.lastSleepAt.map { MindWords.slept($0) + "睡过一觉" } ?? "还没睡过觉")
    case .sleeping: "睡着了 · 在把白天的事理一遍"
    case .exploring: "出门探索了" + (mind.explorations.first(where: \.live).map { " · " + $0.title } ?? "")
    }
  }
}

/// A slow rise and fall, for a thing at rest that is still alive. Still under Reduce Motion.
struct Breathing: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  func body(content: Content) -> some View {
    if reduceMotion {
      content
    } else {
      content.phaseAnimator([1.0, 0.45]) { view, opacity in view.opacity(opacity) } animation: { _ in .easeInOut(duration: 2.2) }
    }
  }
}

// MARK: Parts the facets share

/// A section of a facet: its name in the label serif, then what it holds.
struct MindSection<Content: View>: View {
  let title: String
  var note: String?
  @ViewBuilder var content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .lastTextBaseline, spacing: 10) {
        Text(title).font(Typeface.label(Metrics.label)).tracking(1).foregroundStyle(Palette.ink3)
        if let note { Text(note).font(.system(size: Metrics.meta)).foregroundStyle(Palette.ink4) }
      }
      .padding(.horizontal, 2)
      content
    }
    .padding(.bottom, 32)
  }
}

/// A facet's reading column, centred on the page.
struct MindColumn<Content: View>: View {
  @ViewBuilder var content: Content

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) { content }
        .frame(maxWidth: Metrics.column, alignment: .leading)
        .padding(.horizontal, 32)
        .padding(.top, 22)
        .padding(.bottom, 48)
        .frame(maxWidth: .infinity)
    }
    .scrollIndicators(.never)
  }
}

/// The small square a row of the mind page leads with, after the tiles of a run's steps.
struct MindTile: View {
  let symbol: String
  var tone = Palette.wisteriaInk
  var ground = Palette.surface

  var body: some View {
    Image(systemName: symbol)
      .font(.system(size: 9.5, weight: .medium))
      .foregroundStyle(tone)
      .frame(width: Metrics.traceMark, height: Metrics.traceMark)
      .background(ground, in: .rect(cornerRadius: Metrics.traceTileRadius))
      .overlay(RoundedRectangle(cornerRadius: Metrics.traceTileRadius).strokeBorder(Palette.line2, lineWidth: 0.5))
  }
}

/// Text that is hers: the italic voice, as the title and the colophon speak.
struct HerWords: View {
  let text: String
  var tone = Palette.ink2

  var body: some View {
    Text(Typeface.voice(text, size: Metrics.body)).foregroundStyle(tone)
      .lineSpacing(Metrics.bodyLeading - 1).fixedSize(horizontal: false, vertical: true)
      .textSelection(.enabled)
  }
}
