import Testing
@testable import WivynKit

struct BubbleSplitterTests {
  @Test func singleReplyWithoutMarkerStaysOneBubble() {
    #expect(WivynBubbleSplitter.split("好呀，我这就去看看。") == ["好呀，我这就去看看。"])
  }

  @Test func splitsConsecutiveBubblesOnStandaloneMarker() {
    let input = """
    刚刚帮你翻了一遍源码。
    [[next]]
    问题其实不在渲染层，而在 `Prose` 的宽度测算上。
    [[next]]
    我现在直接改完给你看效果。
    """
    #expect(WivynBubbleSplitter.split(input) == [
      "刚刚帮你翻了一遍源码。",
      "问题其实不在渲染层，而在 `Prose` 的宽度测算上。",
      "我现在直接改完给你看效果。",
    ])
  }

  @Test func ignoresMarkerInsideFencedCodeBlock() {
    let input = """
    示例写法：
    ```text
    第一句
    [[next]]
    第二句
    ```
    [[next]]
    这样就不会误拆代码块。
    """
    let parts = WivynBubbleSplitter.split(input)
    #expect(parts.count == 2)
    #expect(parts[0].contains("[[next]]"))
    #expect(parts[1] == "这样就不会误拆代码块。")
  }

  @Test func suppressesPartialMarkerPrefixWhileStreaming() {
    #expect(WivynBubbleSplitter.split("先回你一句\n[[ne", live: true) == ["先回你一句"])
    #expect(WivynBubbleSplitter.split("先回你一句\n[", live: true) == ["先回你一句"])
    // Once finished (live == false), ordinary brackets stay visible.
    #expect(WivynBubbleSplitter.split("先回你一句\n[注]", live: false) == ["先回你一句\n[注]"])
  }

  @Test func dropsEmptyBubblesFromRepeatedOrEdgeMarkers() {
    let input = "[[next]]\n\n第一条\n[[next]]\n[[next]]\n第二条\n[[next]]"
    #expect(WivynBubbleSplitter.split(input) == ["第一条", "第二条"])
  }

  @Test func plainTextJoinsBubblesCleanly() {
    let input = "第一句\n[[next]]\n第二句"
    #expect(WivynBubbleSplitter.plainText(input) == "第一句\n\n第二句")
  }
}
