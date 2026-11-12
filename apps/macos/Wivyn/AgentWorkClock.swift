import Foundation
import Observation

/// Each live trace owns its clock. Opening its rows keeps that clock and the particle identities intact.
/// Pausing freezes both the gesture and its state-change pulses, so resuming never skips ahead.
@MainActor @Observable final class AgentWorkClock {
  private(set) var isRunning = false
  @ObservationIgnored private var elapsed = 0.0
  @ObservationIgnored private var started = Date.now
  @ObservationIgnored private(set) var events: [AgentParticleGeometry.Event] = [.init(time: 0)]
  @ObservationIgnored private var cachedTime: TimeInterval?
  @ObservationIgnored private var cachedReduced = false
  @ObservationIgnored private var cachedFrame: AgentParticleGeometry.Frame?

  func time(at date: Date = .now) -> Double {
    elapsed + (isRunning ? max(0, date.timeIntervalSince(started)) : 0)
  }

  func setRunning(_ running: Bool, at date: Date = .now) {
    guard running != isRunning else { return }
    elapsed = time(at: date)
    started = date
    isRunning = running
  }

  func trigger(at date: Date = .now) {
    let t = time(at: date)
    guard t - (events.last?.time ?? -.infinity) > 0.15 else { return }
    events.removeAll { t - $0.time > 3.2 }
    events.append(.init(time: t))
    cachedFrame = nil
  }

  func frame(at date: Date, reduced: Bool) -> AgentParticleGeometry.Frame {
    let t = reduced ? 0 : time(at: date)
    if t == cachedTime, reduced == cachedReduced, let cachedFrame { return cachedFrame }
    let field = AgentParticleGeometry.field(at: t, events: events, reduced: reduced)
    let frame = AgentParticleGeometry.batch(field)
    cachedTime = t
    cachedReduced = reduced
    cachedFrame = frame
    return frame
  }
}
