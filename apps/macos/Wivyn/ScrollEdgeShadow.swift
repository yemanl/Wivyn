import AppKit
import QuartzCore
import SwiftUI
import WivynKit

/// Non-observable controller for transcript scroll-edge fades so 160Hz momentum scrolling updates
/// GPU `CAGradientLayer` opacities directly with ZERO SwiftUI `AttributeGraph` invalidations.
@MainActor final class ScrollEdgeModel {
  private(set) var metrics = ScrollEdgeMetrics.zero
  fileprivate weak var view: ScrollEdgeFadeNSView? {
    didSet { view?.apply(metrics: metrics) }
  }

  func update(_ next: ScrollEdgeMetrics) {
    if abs(next.topOpacity - metrics.topOpacity) > 0.005
      || abs(next.bottomOpacity - metrics.bottomOpacity) > 0.005
      || (next.topOpacity == 0 && metrics.topOpacity != 0)
      || (next.bottomOpacity == 0 && metrics.bottomOpacity != 0)
    {
      metrics = next
      view?.apply(metrics: next)
    }
  }

  func reset() {
    if metrics != .zero {
      metrics = .zero
      view?.apply(metrics: .zero)
    }
  }
}

/// Telegram `scroll_content_shadow`-inspired top/bottom soft edge fades rendered on pure `CAGradientLayer`s.
struct ScrollEdgeShadowOverlay: NSViewRepresentable {
  let model: ScrollEdgeModel
  var baseColor: Color = Palette.paper
  var showTopHairline: Bool = true

  func makeNSView(context: Context) -> ScrollEdgeFadeNSView {
    let view = ScrollEdgeFadeNSView(frame: .zero, baseColor: baseColor, showTopHairline: showTopHairline)
    model.view = view
    return view
  }

  func updateNSView(_ nsView: ScrollEdgeFadeNSView, context: Context) {
    if model.view !== nsView {
      model.view = nsView
    }
    nsView.configure(baseColor: baseColor, showTopHairline: showTopHairline)
    nsView.apply(metrics: model.metrics)
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: ScrollEdgeFadeNSView, context: Context) -> CGSize? {
    guard let w = proposal.width, let h = proposal.height else { return nil }
    return CGSize(width: w, height: h)
  }
}

@MainActor final class ScrollEdgeFadeNSView: NSView {
  private let topGradient = CAGradientLayer()
  private let topHairline = CALayer()
  private let bottomGradient = CAGradientLayer()
  private var lastMetrics = ScrollEdgeMetrics.zero
  private var baseColor: Color
  private var showTopHairline: Bool

  override var wantsUpdateLayer: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func updateLayer() {}

  init(frame frameRect: NSRect, baseColor: Color = Palette.paper, showTopHairline: Bool = true) {
    self.baseColor = baseColor
    self.showTopHairline = showTopHairline
    super.init(frame: frameRect)
    wantsLayer = true
    layerContentsRedrawPolicy = .never
    guard let root = layer else { return }

    // Standard AppKit non-flipped CALayer coords: (0.5, 0) = bottom, (0.5, 1) = top.
    topGradient.startPoint = CGPoint(x: 0.5, y: 0)
    topGradient.endPoint = CGPoint(x: 0.5, y: 1)
    topGradient.opacity = 0
    topHairline.opacity = 0

    bottomGradient.startPoint = CGPoint(x: 0.5, y: 0)
    bottomGradient.endPoint = CGPoint(x: 0.5, y: 1)
    bottomGradient.opacity = 0

    root.addSublayer(topGradient)
    root.addSublayer(topHairline)
    root.addSublayer(bottomGradient)
    refreshColors()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

  func configure(baseColor: Color, showTopHairline: Bool) {
    self.baseColor = baseColor
    self.showTopHairline = showTopHairline
    refreshColors()
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    refreshColors()
  }

  override func layout() {
    super.layout()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let w = bounds.width
    let h = bounds.height
    topGradient.frame = CGRect(x: 0, y: max(0, h - 18), width: w, height: 18)
    topHairline.frame = CGRect(x: 0, y: max(0, h - 0.5), width: w, height: 0.5)
    bottomGradient.frame = CGRect(x: 0, y: 0, width: w, height: 20)
    CATransaction.commit()
  }

  func apply(metrics: ScrollEdgeMetrics) {
    lastMetrics = metrics
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let top = metrics.topOpacity > 0.005 ? Float(metrics.topOpacity) : 0
    let bottom = metrics.bottomOpacity > 0.005 ? Float(metrics.bottomOpacity) : 0
    topGradient.opacity = top
    topHairline.opacity = showTopHairline ? top : 0
    bottomGradient.opacity = bottom
    CATransaction.commit()
  }

  private func refreshColors() {
    effectiveAppearance.performAsCurrentDrawingAppearance {
      let base = NSColor(baseColor)
      let line = NSColor(Palette.line)
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      topGradient.colors = [base.withAlphaComponent(0).cgColor, base.withAlphaComponent(0.92).cgColor]
      topHairline.backgroundColor = line.withAlphaComponent(0.55).cgColor
      topHairline.opacity = showTopHairline ? (lastMetrics.topOpacity > 0.005 ? Float(lastMetrics.topOpacity) : 0) : 0
      bottomGradient.colors = [base.withAlphaComponent(0.94).cgColor, base.withAlphaComponent(0).cgColor]
      CATransaction.commit()
    }
  }
}
