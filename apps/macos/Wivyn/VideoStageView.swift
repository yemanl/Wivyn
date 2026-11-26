import AppKit
import SwiftUI

/// Shared interactive video surface used by both inline `VideoBlock` and floating `VideoLightbox`.
struct VideoStageView: View {
  let controller: VideoPlaybackController
  let poster: NSImage?
  let title: String
  let cornerRadius: CGFloat
  let isLightbox: Bool
  let onToggleLightbox: () -> Void

  @State private var hovered = false
  @State private var dockHovered = false
  @State private var lastHoverPoint: CGPoint?
  @State private var showControls = true
  @State private var hideTask: Task<Void, Never>?
  @State private var pulseId: UUID?
  @State private var pulseSymbol = "play.fill"
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var controlsVisible: Bool {
    !controller.isPlaying || controller.isScrubbing || dockHovered || showControls
  }

  var body: some View {
    ZStack {
      Palette.scrim

      if let poster {
        Image(nsImage: poster)
          .resizable()
          .aspectRatio(contentMode: .fit)
          .opacity(controller.isReadyForDisplay ? 0 : 1)
          .animation(Motion.fade(0.22), value: controller.isReadyForDisplay)
      }

      VideoPlayerLayerView(
        player: controller.player,
        onReadyForDisplay: { controller.markReadyForDisplay($0) }
      )
      .opacity(controller.isReadyForDisplay ? 1 : 0)
      .animation(Motion.fade(0.20), value: controller.isReadyForDisplay)

      // Tap anywhere on the video canvas for instant 0ms play/pause.
      Color.clear
        .contentShape(.rect)
        .onTapGesture {
          toggleWithPulse()
        }

      // Soft bottom readability gradient appears only alongside controls; pure video stays untinted.
      LinearGradient(
        colors: [Color.clear, Palette.scrim.opacity(0.46)],
        startPoint: UnitPoint(x: 0.5, y: 0.58),
        endPoint: .bottom
      )
      .opacity(controlsVisible ? 1 : 0)
      .allowsHitTesting(false)
      .animation(Motion.fade(0.24), value: controlsVisible)

      // Center frosted glass play medallion while paused.
      if !controller.isPlaying && !controller.isScrubbing {
        centerPlayMedallion
          .transition(reduceMotion ? .opacity : .mist(blur: 8, scale: 1.18))
      }

      // Transient Telegram-inspired kinetic play/pause halo pulse.
      if let pulseId {
        KineticPulseBadge(symbol: pulseSymbol)
          .id(pulseId)
          .allowsHitTesting(false)
      }

      // Quiet top-left info pill + bottom floating glass dock.
      VStack(spacing: 0) {
        HStack(spacing: 8) {
          if controlsVisible && (!title.isEmpty || (!controller.isPlaying && controller.duration > 0)) {
            topInfoPill
              .transition(reduceMotion ? .opacity : .mist(blur: 4, scale: 0.97, y: -3))
          }
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.top, 11)

        Spacer(minLength: 0)

        if controlsVisible {
          controlDock
            .onHover { inside in
              dockHovered = inside
              if inside {
                cancelAutoHide()
                showControls = true
              } else if controller.isPlaying && !controller.isScrubbing {
                scheduleAutoHide(delayMs: hovered ? 2000 : 650)
              }
            }
            .onDisappear { dockHovered = false }
            .padding(.horizontal, 10)
            .padding(.bottom, 10)
            .transition(reduceMotion ? .opacity : .mist(blur: 4, scale: 0.985, y: 7))
        }
      }
      .animation(Motion.spring(0.28, bounce: 0.06), value: controlsVisible)

      // Razor-thin wisteria progress hairline tucked on the bottom edge when HUD is hidden.
      if !controlsVisible && controller.duration > 0 {
        VStack(spacing: 0) {
          Spacer(minLength: 0)
          GeometryReader { geo in
            ZStack(alignment: .leading) {
              Rectangle()
                .fill(Palette.scrim.opacity(0.28))
              Rectangle()
                .fill(LinearGradient(colors: [Palette.wisteria, Palette.glow], startPoint: .leading, endPoint: .trailing))
                .frame(width: max(0, geo.size.width * controller.displayProgress))
            }
          }
          .frame(height: 3)
        }
        .allowsHitTesting(false)
        .transition(.opacity)
      }
    }
    .clipShape(.rect(cornerRadius: cornerRadius))
    .onContinuousHover { phase in
      switch phase {
      case .active(let point):
        hovered = true
        let moved = lastHoverPoint.map { hypot(point.x - $0.x, point.y - $0.y) > 3 } ?? true
        if moved {
          lastHoverPoint = point
          showControls = true
          if controller.isPlaying && !controller.isScrubbing && !dockHovered {
            scheduleAutoHide(delayMs: 2000)
          }
        }
      case .ended:
        hovered = false
        lastHoverPoint = nil
        if controller.isPlaying && !controller.isScrubbing && !dockHovered {
          scheduleAutoHide(delayMs: 650)
        }
      }
    }
    .onChange(of: controller.isPlaying) { _, playing in
      if playing && !controller.isScrubbing && !dockHovered {
        scheduleAutoHide(delayMs: 2000)
      } else {
        cancelAutoHide()
        showControls = true
      }
    }
    .onChange(of: controller.isScrubbing) { _, scrubbing in
      if scrubbing {
        cancelAutoHide()
        showControls = true
      } else if controller.isPlaying && !dockHovered {
        scheduleAutoHide(delayMs: hovered ? 2000 : 650)
      }
    }
    .onDisappear {
      cancelAutoHide()
    }
  }

  private var centerPlayMedallion: some View {
    Button {
      toggleWithPulse()
    } label: {
      ZStack {
        Circle()
          .stroke(Palette.glow.opacity(hovered ? 0.55 : 0.0), lineWidth: 1.5)
          .frame(width: 60, height: 60)
          .scaleEffect(hovered ? 1.04 : 0.92)

        Circle()
          .fill(.ultraThinMaterial)
          .overlay(Circle().fill(Palette.scrim.opacity(0.42)))
          .overlay(
            Circle()
              .strokeBorder(Palette.pureWhite.opacity(hovered ? 0.48 : 0.34), lineWidth: 0.75)
          )
          .frame(width: 54, height: 54)
          .shadow(color: Palette.scrim.opacity(0.36), radius: 14, y: 5)

        Image(systemName: controller.hasEnded ? "arrow.counterclockwise" : "play.fill")
          .font(Typeface.ui(20, weight: .semibold))
          .foregroundStyle(Palette.pureWhite)
          .offset(x: controller.hasEnded ? 0 : 1.5)
          .contentTransition(.symbolEffect(.replace))
      }
    }
    .buttonStyle(VideoCenterPlayStyle(hovered: hovered))
    .environment(\.colorScheme, .dark)
    .accessibilityLabel(controller.hasEnded ? "重播视频" : "播放视频")
    .accessibilityIdentifier("prose.video.centerPlay")
  }

  private var topInfoPill: some View {
    HStack(spacing: 6) {
      Image(systemName: "film")
        .font(Typeface.ui(10, weight: .semibold))
        .foregroundStyle(Palette.glow)
        .accessibilityHidden(true)
      if !title.isEmpty {
        Text(title)
          .font(Typeface.ui(11, weight: .medium))
          .foregroundStyle(Palette.pureWhite.opacity(0.95))
          .lineLimit(1)
          .truncationMode(.tail)
      } else if controller.duration > 0 {
        Text(VideoTimeFormatter.string(for: controller.duration))
          .font(Typeface.mono(10.5, weight: .medium))
          .monospacedDigit()
          .foregroundStyle(Palette.pureWhite.opacity(0.86))
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 5)
    .background {
      Capsule()
        .fill(.ultraThinMaterial)
        .overlay(Capsule().fill(Palette.scrim.opacity(0.50)))
    }
    .overlay(Capsule().strokeBorder(Palette.pureWhite.opacity(0.20), lineWidth: 0.5))
    .shadow(color: Palette.scrim.opacity(0.26), radius: 8, y: 2)
    .environment(\.colorScheme, .dark)
    .allowsHitTesting(false)
  }

  private var controlDock: some View {
    VStack(spacing: 3) {
      VideoScrubber(
        progress: controller.displayProgress,
        buffered: controller.bufferedProgress,
        duration: controller.duration,
        isScrubbing: controller.isScrubbing,
        onBegin: { controller.beginScrub(progress: $0) },
        onChange: { controller.updateScrub(progress: $0) },
        onEnd: { controller.endScrub(progress: $0) }
      )

      HStack(spacing: 4) {
        VideoDockIconButton(
          symbol: controller.isPlaying ? "pause.fill" : "play.fill",
          label: controller.isPlaying ? "暂停" : "播放",
          id: "prose.video.playPause",
          action: toggleWithPulse
        )

        HStack(spacing: 3) {
          Text(VideoTimeFormatter.string(for: controller.displayTime))
            .foregroundStyle(Palette.pureWhite.opacity(0.96))
          Text("/")
            .foregroundStyle(Palette.pureWhite.opacity(0.56))
          Text(VideoTimeFormatter.string(for: controller.duration))
            .foregroundStyle(Palette.pureWhite.opacity(0.80))
        }
        .font(Typeface.mono(10.5, weight: .medium))
        .monospacedDigit()
        .padding(.leading, 3)

        Spacer(minLength: 8)

        Button {
          controller.cycleRate()
          bumpControlsVisibility()
        } label: {
          Text(controller.rateLabel)
            .font(Typeface.mono(10.5, weight: .semibold))
            .monospacedDigit()
            .contentTransition(.numericText())
            .foregroundStyle(controller.rate == 1.0 ? Palette.pureWhite.opacity(0.84) : Palette.pureWhite)
            .padding(.horizontal, 8)
            .frame(minWidth: 34, minHeight: 26)
            .background(
              controller.rate == 1.0 ? Color.clear : Palette.wisteria.opacity(0.42),
              in: Capsule()
            )
            .overlay(
              Capsule()
                .strokeBorder(
                  controller.rate == 1.0 ? Palette.pureWhite.opacity(0.14) : Palette.glow.opacity(0.45),
                  lineWidth: 0.5
                )
            )
            .contentShape(Capsule())
        }
        .buttonStyle(VideoDockPressStyle())
        .help("切换倍速（\(controller.rateLabel)）")
        .accessibilityLabel("切换播放倍速，当前 \(controller.rateLabel)")
        .accessibilityIdentifier("prose.video.speed")

        VideoDockIconButton(
          symbol: controller.isMuted ? "speaker.slash.fill" : "speaker.wave.2.fill",
          label: controller.isMuted ? "取消静音" : "静音",
          id: "prose.video.mute",
          action: {
            controller.toggleMute()
            bumpControlsVisibility()
          }
        )

        VideoDockIconButton(
          symbol: isLightbox ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
          label: isLightbox ? "收起窗口" : "放大查看",
          id: isLightbox ? "prose.video.collapse" : "prose.video.expand",
          action: onToggleLightbox
        )
      }
      .padding(.horizontal, 6)
      .padding(.bottom, 4)
    }
    .padding(.top, 2)
    .background {
      RoundedRectangle(cornerRadius: 10)
        .fill(.ultraThinMaterial)
        .overlay(RoundedRectangle(cornerRadius: 10).fill(Palette.scrim.opacity(0.56)))
    }
    .overlay(
      RoundedRectangle(cornerRadius: 10)
        .strokeBorder(Palette.pureWhite.opacity(0.20), lineWidth: 0.5)
    )
    .shadow(color: Palette.scrim.opacity(0.32), radius: 12, y: 4)
    .environment(\.colorScheme, .dark)
  }

  private func toggleWithPulse() {
    let willPlay = !controller.isPlaying
    controller.togglePlayPause()
    if !reduceMotion {
      pulseSymbol = willPlay ? "play.fill" : "pause.fill"
      let id = UUID()
      pulseId = id
      Task {
        try? await Task.sleep(for: .milliseconds(460))
        if pulseId == id {
          pulseId = nil
        }
      }
    }
  }

  private func bumpControlsVisibility() {
    showControls = true
    if controller.isPlaying && !controller.isScrubbing && !dockHovered {
      scheduleAutoHide(delayMs: 2000)
    } else {
      cancelAutoHide()
    }
  }

  private func scheduleAutoHide(delayMs: Int = 2000) {
    cancelAutoHide()
    hideTask = Task {
      try? await Task.sleep(for: .milliseconds(delayMs))
      guard !Task.isCancelled else { return }
      if controller.isPlaying && !controller.isScrubbing && !dockHovered {
        showControls = false
      }
    }
  }

  private func cancelAutoHide() {
    hideTask?.cancel()
    hideTask = nil
  }
}
