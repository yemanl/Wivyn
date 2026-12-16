import SwiftUI

/// Height-animated disclosure body. A `TimelineView` drives the clipped height frame by frame (critically damped,
/// no bounce) so SwiftUI's real layout geometry changes every refresh and the enclosing virtualized table row
/// follows smoothly instead of snapping to its final height.
struct AnimatedCollapse<Content: View>: View {
  let expanded: Bool
  let content: Content
  @State private var measured: CGFloat = 0
  @State private var current: CGFloat = 0
  @State private var from: CGFloat = 0
  @State private var to: CGFloat = 0
  @State private var startDate: Date = .distantPast
  @State private var duration: Double = 0.34
  @State private var animating = false
  @State private var token = UUID()

  init(expanded: Bool, @ViewBuilder content: () -> Content) {
    self.expanded = expanded
    self.content = content()
  }

  private var animatedView: some View {
    content
      .fixedSize(horizontal: false, vertical: true)
      .background {
        GeometryReader { proxy in
          Color.clear
            .onAppear {
              measured = proxy.size.height
              syncInitial()
            }
            .onChange(of: proxy.size.height) { _, newHeight in
              measured = newHeight
              measuredChanged(newHeight)
            }
        }
      }
  }

  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 60.0, paused: !animating)) { timeline in
      animatedView
        .frame(height: animating ? height(at: timeline.date) : current, alignment: .top)
        .clipped()
    }
    .onChange(of: expanded) { _, isExpanded in
      animate(to: isExpanded ? measured : 0, seconds: isExpanded ? 0.36 : 0.26)
    }
  }

  private func height(at date: Date) -> CGFloat {
    let elapsed = date.timeIntervalSince(startDate)
    let t = max(0, min(1, elapsed / max(0.05, duration)))
    let k = 9.0
    let progress = 1 - (1 + k * t) * exp(-k * t)
    return from + (to - from) * CGFloat(progress)
  }

  private func syncInitial() {
    if expanded {
      animate(to: measured, seconds: 0.36)
    } else {
      current = 0
    }
  }

  private func measuredChanged(_ newHeight: CGFloat) {
    if animating {
      to = newHeight
      return
    }
    if expanded {
      if abs(newHeight - current) >= 24 {
        animate(to: newHeight, seconds: 0.28)
      } else {
        current = newHeight
      }
    }
  }

  private func animate(to target: CGFloat, seconds: Double) {
    let now = Date()
    let startHeight = animating ? height(at: now) : current
    guard abs(target - startHeight) > 0.5 else {
      current = target
      animating = false
      return
    }
    from = startHeight
    to = target
    startDate = now
    duration = max(0.05, seconds * max(Motion.slow, 0.01))
    animating = true
    let myToken = UUID()
    token = myToken
    Task { @MainActor in
      try? await Task.sleep(nanoseconds: UInt64((duration + 0.04) * 1_000_000_000))
      guard token == myToken else { return }
      current = to
      animating = false
    }
  }
}
