import AppKit

/// Firewall container that severs TextKit 2's reverse constraint invalidation chain
/// (`configureRenderingSurfaceForTextLayoutFragment:` -> `_informContainerThatSubviewsNeedUpdateConstraints`
/// -> `AppKitPlatformViewHost._layoutMetricsInvalidatedForHostedView`) into SwiftUI's `NSHostingView`
/// during active scroll, while keeping direct frame layout and accessibility intact.
@MainActor
final class ProseIsolationContainerView: NSView {
  let proseView = ProseView.make()

  override var isFlipped: Bool { true }
  override var wantsUpdateLayer: Bool { true }
  override func updateLayer() {}

  override var needsUpdateConstraints: Bool {
    get { super.needsUpdateConstraints }
    set {
      if newValue && ScrollActivity.isScrolling && bounds.width > 0 && proseView.frame == bounds {
        return
      }
      super.needsUpdateConstraints = newValue
    }
  }

  override func invalidateIntrinsicContentSize() {
    guard !ScrollActivity.isScrolling else { return }
    super.invalidateIntrinsicContentSize()
  }

  override func updateTrackingAreas() {
    guard !ScrollActivity.isScrolling else { return }
    super.updateTrackingAreas()
  }

  override func resetCursorRects() {
    guard !ScrollActivity.isScrolling else { return }
    super.resetCursorRects()
  }

  override func accessibilityChildren() -> [Any]? {
    [proseView]
  }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    layerContentsRedrawPolicy = .never
    addSubview(proseView)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

  func syncFrameIfNeeded() {
    if bounds.width > 0 && proseView.frame != bounds {
      proseView.frame = bounds
    }
  }

  override func layout() {
    super.layout()
    syncFrameIfNeeded()
  }
}
