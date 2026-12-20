import SwiftUI

/// Magnetic elastic scrubber with hover track swelling, luminous wisteria progress, and floating time pill.
struct VideoScrubber: View {
  let progress: Double
  let buffered: Double
  let duration: Double
  let isScrubbing: Bool
  let onBegin: (Double) -> Void
  let onChange: (Double) -> Void
  let onEnd: (Double) -> Void

  @State private var hoverFraction: Double?
  @State private var dragging = false

  private var active: Bool {
    hoverFraction != nil || dragging || isScrubbing
  }

  private var bubbleFraction: Double? {
    if dragging || isScrubbing { return progress }
    return hoverFraction
  }

  var body: some View {
    GeometryReader { geo in
      let width = max(geo.size.width - 16, 1)
      let clampedProgress = min(max(progress, 0), 1)
      let clampedBuffered = min(max(buffered, 0), 1)
      let trackHeight: CGFloat = active ? 5.5 : 3.0
      let thumbDiameter: CGFloat = dragging ? 13 : (active ? 10 : 0)

      ZStack(alignment: .leading) {
        Capsule()
          .fill(Palette.pureWhite.opacity(0.20))
          .frame(width: width, height: trackHeight)

        if clampedBuffered > 0 {
          Capsule()
            .fill(Palette.pureWhite.opacity(0.26))
            .frame(width: width * clampedBuffered, height: trackHeight)
        }

        if let hoverFraction, !dragging {
          Capsule()
            .fill(Palette.pureWhite.opacity(0.24))
            .frame(width: width * min(max(hoverFraction, 0), 1), height: trackHeight)
        }

        Capsule()
          .fill(LinearGradient(colors: [Palette.wisteria, Palette.glow], startPoint: .leading, endPoint: .trailing))
          .frame(width: width * clampedProgress, height: trackHeight)

        if thumbDiameter > 0 {
          ZStack {
            if dragging {
              Circle()
                .fill(Palette.glow.opacity(0.32))
                .frame(width: 22, height: 22)
            }
            Circle()
              .fill(Palette.pureWhite)
              .frame(width: thumbDiameter, height: thumbDiameter)
              .shadow(color: Palette.scrim.opacity(0.38), radius: 4, y: 1)
          }
          .position(x: width * clampedProgress, y: 13)
        }
      }
      .frame(width: width, height: 26)
      .padding(.horizontal, 8)
      .contentShape(.rect)
      .overlay(alignment: .topLeading) {
        if let fraction = bubbleFraction, duration > 0 {
          let clamped = min(max(fraction, 0), 1)
          let rawX = 8 + width * clamped
          let safeX = min(max(rawX, 26), geo.size.width - 26)
          Text(VideoTimeFormatter.string(for: clamped * duration))
            .font(Typeface.mono(10, weight: .semibold))
            .monospacedDigit()
            .contentTransition(.numericText())
            .foregroundStyle(Palette.pureWhite)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background {
              Capsule()
                .fill(.ultraThinMaterial)
                .overlay(Capsule().fill(Palette.scrim.opacity(0.60)))
            }
            .overlay(Capsule().strokeBorder(Palette.pureWhite.opacity(0.22), lineWidth: 0.5))
            .environment(\.colorScheme, .dark)
            .fixedSize()
            .position(x: safeX, y: -12)
            .allowsHitTesting(false)
            .transition(.opacity)
        }
      }
      .animation(Motion.spring(0.22, bounce: 0.16), value: active)
      .animation(Motion.spring(0.20, bounce: 0.14), value: dragging)
      .onContinuousHover { phase in
        switch phase {
        case .active(let point):
          hoverFraction = min(max((point.x - 8) / width, 0), 1)
        case .ended:
          hoverFraction = nil
        }
      }
      .gesture(
        DragGesture(minimumDistance: 0)
          .onChanged { value in
            let fraction = min(max((value.location.x - 8) / width, 0), 1)
            if !dragging {
              dragging = true
              onBegin(fraction)
            } else {
              onChange(fraction)
            }
          }
          .onEnded { value in
            let fraction = min(max((value.location.x - 8) / width, 0), 1)
            dragging = false
            onEnd(fraction)
          }
      )
    }
    .frame(height: 26)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("视频进度条")
    .accessibilityValue("\(VideoTimeFormatter.string(for: progress * duration)) / \(VideoTimeFormatter.string(for: duration))")
    .accessibilityAdjustableAction { direction in
      let step = duration > 0 ? min(0.15, max(0.05, 5.0 / duration)) : 0.05
      let target = direction == .increment ? min(1, progress + step) : max(0, progress - step)
      onBegin(target)
      onEnd(target)
    }
    .accessibilityIdentifier("prose.video.scrubber")
  }
}

/// Tactile frosted dock icon button with >= 28×26pt hit area and spring hover/squish feedback.
struct VideoDockIconButton: View {
  let symbol: String
  let label: String
  let id: String
  let action: () -> Void

  @State private var hovered = false

  var body: some View {
    Button(action: action) {
      WivynIcon(
        WivynIconMapper.lineName(for: symbol),
        size: 14,
        color: Palette.pureWhite.opacity(hovered ? 1.0 : 0.88),
        background: Palette.scrim,
        active: hovered,
        trigger: symbol
      )
      .frame(width: 28, height: 26)
        .background(
          hovered ? Palette.pureWhite.opacity(0.14) : Color.clear,
          in: .rect(cornerRadius: 6)
        )
        .contentShape(.rect(cornerRadius: 6))
    }
    .buttonStyle(VideoDockPressStyle())
    .onHover { hovered = $0 }
    .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
    .help(label)
    .accessibilityLabel(label)
    .accessibilityIdentifier(id)
  }
}

struct VideoDockPressStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed ? Motion.scale(small: true) : 1.0)
      .animation(configuration.isPressed ? Motion.pressIn : Motion.release, value: configuration.isPressed)
  }
}

struct VideoCenterPlayStyle: ButtonStyle {
  let hovered: Bool

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed ? 0.90 : (hovered ? 1.06 : 1.0))
      .animation(Motion.spring(0.28, bounce: 0.22), value: hovered)
      .animation(configuration.isPressed ? Motion.pressIn : Motion.release, value: configuration.isPressed)
  }
}

/// Telegram-inspired expanding ring + icon flash on canvas play/pause tap.
struct KineticPulseBadge: View {
  let symbol: String
  @State private var phase = false

  var body: some View {
    ZStack {
      Circle()
        .stroke(Palette.glow.opacity(phase ? 0 : 0.55), lineWidth: 1.5)
        .frame(width: 54, height: 54)
        .scaleEffect(phase ? 1.48 : 0.84)

      Circle()
        .fill(.ultraThinMaterial)
        .overlay(Circle().fill(Palette.scrim.opacity(0.42)))
        .frame(width: 48, height: 48)
        .overlay(
          WivynIcon(
            WivynIconMapper.lineName(for: symbol),
            size: 20,
            color: Palette.pureWhite,
            strokeWidth: 1.8,
            background: Palette.scrim
          )
          .offset(x: symbol == "play.fill" ? 1.5 : 0)
        )
        .scaleEffect(phase ? 1.16 : 0.88)
        .opacity(phase ? 0 : 0.96)
    }
    .environment(\.colorScheme, .dark)
    .onAppear {
      withAnimation(Motion.fade(0.40)) {
        phase = true
      }
    }
  }
}

/// Subtle sweeping wisteria shimmer shown while probing a video's first frame.
struct VideoMistSheen: View {
  @State private var sweep = false

  var body: some View {
    GeometryReader { geo in
      let width = max(geo.size.width, 160)
      LinearGradient(
        colors: [
          Color.clear,
          Palette.wisteria.opacity(0.08),
          Palette.glow.opacity(0.14),
          Palette.wisteria.opacity(0.08),
          Color.clear,
        ],
        startPoint: .leading,
        endPoint: .trailing
      )
      .frame(width: width * 0.72)
      .offset(x: sweep ? width * 1.15 : -width * 0.85)
      .onAppear {
        withAnimation(Motion.easeInOut(1.9).repeatForever(autoreverses: false)) {
          sweep = true
        }
      }
    }
    .allowsHitTesting(false)
  }
}
