import Foundation
import Testing
@testable import WivynKit

private func plain(_ text: AttributedString) -> String { String(text.characters) }

@Test func blocksCarryWhereTheySit() {
  let blocks = Markdown.parse("""
    # 标题

    - 一
      - 嵌套

        第二段
    - 二

    3. 甲

    > 引用

    ---
    """)
  #expect(blocks.map(\.list.count) == [0, 1, 2, 2, 1, 1, 0, 0])
  #expect(blocks.map(\.leadsItem) == [false, true, true, false, true, true, false, false])
  #expect(blocks[5].list == [.init(ordered: true, ordinal: 3)])
  #expect(blocks[6].quote == 1)
  #expect(blocks[7].kind == .rule)
  guard case .heading(1, let title) = blocks[0].kind else { Issue.record("no heading"); return }
  #expect(plain(title) == "标题")
}

@Test func codeKeepsItsTextAndLanguage() {
  let blocks = Markdown.parse("```swift title\nlet a = 1\n  let b = 2\n```")
  #expect(blocks.map(\.kind) == [.code(language: "swift", text: "let a = 1\n  let b = 2")])
}

@Test func tablesFillEmptyCells() {
  let blocks = Markdown.parse("| 名称 | 数量 |\n| :-- | --: |\n| 甲 | 1 |\n| | 2 |")
  guard case .table(let table) = blocks.first?.kind, blocks.count == 1 else { Issue.record("no table"); return }
  #expect(table.alignments == [.leading, .trailing])
  #expect(table.header.map(plain) == ["名称", "数量"])
  #expect(table.rows.map { $0.map(plain) } == [["甲", "1"], ["", "2"]])
}

@Test func aLineBreakInsideAParagraphIsNoSpaceInChinese() {
  let text = { (source: String) -> String in
    guard case .paragraph(let inline) = Markdown.parse(source).first?.kind else { return "" }
    return plain(inline)
  }
  #expect(text("第一行\n第二行") == "第一行第二行")
  #expect(text("first\nsecond") == "first second")
}

@Test func htmlBreaksBecomeLineBreaksInParagraphsAndTableCells() {
  let blocks = Markdown.parse("""
    第一行<br>第二行

    | 方案 | 说明 |
    | :-- | :-- |
    | A | 甲<br>乙<br/>丙 |
    """)
  guard case .paragraph(let paragraph) = blocks[0].kind, case .table(let table) = blocks[1].kind else {
    Issue.record("expected paragraph and table")
    return
  }
  #expect(plain(paragraph) == "第一行\u{2028}第二行")
  #expect(table.rows.map { $0.map(plain) } == [["A", "甲\u{2028}乙\u{2028}丙"]])
  guard case .paragraph(let code) = Markdown.parse("`a<br>b`").first?.kind else {
    Issue.record("expected inline code paragraph")
    return
  }
  #expect(plain(code) == "a<br>b")
}

@Test func arrivingTextClosesWhatItLeftOpen() {
  #expect(Markdown.mend("这是 **加粗") == "这是 **加粗**")
  #expect(Markdown.mend("这是 **") == "这是 ")
  #expect(Markdown.mend("这是 **加粗*") == "这是 **加粗**")
  #expect(Markdown.mend("调用 `call") == "调用 `call`")
  #expect(Markdown.mend("调用 `") == "调用 ")
  #expect(Markdown.mend("见 [文档](https://exa") == "见 文档")
  #expect(Markdown.mend("看图 ![夕阳](file:///tmp/sun") == "看图 ")
  #expect(Markdown.mend("前文 **完整**\n\n```swift\nlet a = `x") == "前文 **完整**\n\n```swift\nlet a = `x")
  #expect(Markdown.mend("完整的 **加粗** 和 `code`") == "完整的 **加粗** 和 `code`")
}

@Test func imagesParseLocalAndRemoteIntoBlocks() {
  let blocks = Markdown.parse("""
    前文说明

    ![夕阳海面](file:///tmp/sunset.png)

    ![外链示意图](https://example.com/demo.png)

    ![裸路径](/tmp/local.jpg)

    ![](https://example.com/no-alt.png)
    """)
  #expect(blocks.count == 5)
  guard case .paragraph(let p) = blocks[0].kind else { Issue.record("expected paragraph"); return }
  #expect(plain(p) == "前文说明")
  #expect(blocks[1].kind == .image(alt: "夕阳海面", url: URL(string: "file:///tmp/sunset.png")!))
  #expect(blocks[2].kind == .image(alt: "外链示意图", url: URL(string: "https://example.com/demo.png")!))
  #expect(blocks[3].kind == .image(alt: "裸路径", url: URL(filePath: "/tmp/local.jpg")))
  #expect(blocks[4].kind == .image(alt: "", url: URL(string: "https://example.com/no-alt.png")!))
}

@Test func inlineImageSplitsSurroundingParagraphText() {
  let blocks = Markdown.parse("先看这张 ![配图](https://example.com/a.png) 后面还有字")
  #expect(blocks.count == 3)
  guard case .paragraph(let before) = blocks[0].kind,
        case .image(let alt, let url) = blocks[1].kind,
        case .paragraph(let after) = blocks[2].kind else {
    Issue.record("expected paragraph, image, paragraph")
    return
  }
  #expect(plain(before).trimmingCharacters(in: .whitespaces) == "先看这张")
  #expect(alt == "配图")
  #expect(url == URL(string: "https://example.com/a.png"))
  #expect(plain(after).trimmingCharacters(in: .whitespaces) == "后面还有字")
}

@Test func videoBlocksParseMediaSyntaxAndStandaloneLinks() {
  let blocks = Markdown.parse("""
    组件演示录屏：

    ![视频播放器演示](file:///tmp/demo.mp4)

    ![](/tmp/clip.mov)

    [远程演示](https://example.com/walkthrough.m4v)

    正文里顺手提一句 [clip.mp4](file:///tmp/inline.mp4) 不应拆行。
    """)
  #expect(blocks.count == 5)
  guard case .paragraph(let intro) = blocks[0].kind else { Issue.record("expected intro paragraph"); return }
  #expect(plain(intro) == "组件演示录屏：")
  #expect(blocks[1].kind == .video(title: "视频播放器演示", url: URL(string: "file:///tmp/demo.mp4")!))
  #expect(blocks[2].kind == .video(title: "", url: URL(filePath: "/tmp/clip.mov")))
  #expect(blocks[3].kind == .video(title: "远程演示", url: URL(string: "https://example.com/walkthrough.m4v")!))
  guard case .paragraph(let trailing) = blocks[4].kind else { Issue.record("inline link must stay paragraph"); return }
  #expect(plain(trailing).contains("clip.mp4"))
}

@Test func emphasisNextToCJKPunctuationParsesCleanly() {
  let samples: [(input: String, expectedPlain: String, expectedStrong: [String])] = [
    (
      "遇到图里那种**明明是麻雀、标签硬写“老鹰”**的错标图",
      "遇到图里那种明明是麻雀、标签硬写“老鹰”的错标图",
      ["明明是麻雀、标签硬写“老鹰”"]
    ),
    (
      "这是**“老鹰”**和**（麻雀）**的对比",
      "这是“老鹰”和（麻雀）的对比",
      ["“老鹰”", "（麻雀）"]
    ),
    (
      "把**100%**的权重给**《方案A》**试试",
      "把100%的权重给《方案A》试试",
      ["100%", "《方案A》"]
    ),
  ]

  for sample in samples {
    let blocks = Markdown.parse(sample.input)
    guard case .paragraph(let text) = blocks.first?.kind else {
      Issue.record("expected paragraph for \(sample.input)")
      continue
    }
    #expect(plain(text) == sample.expectedPlain)
    #expect(!plain(text).contains("\u{E000}"))
    let strongRuns = text.runs
      .filter { $0.inlinePresentationIntent?.contains(.stronglyEmphasized) == true }
      .map { String(text[$0.range].characters) }
    #expect(strongRuns == sample.expectedStrong)
  }

  // Inline code and fenced code must stay untouched.
  let codeBlocks = Markdown.parse("看 `**“老鹰”**的` 和\n```\n**“老鹰”**的\n```")
  guard case .paragraph(let inlineCodePara) = codeBlocks.first?.kind,
        case .code(_, let fenced) = codeBlocks.last?.kind else {
    Issue.record("expected paragraph and code block")
    return
  }
  #expect(plain(inlineCodePara).contains("**“老鹰”**的"))
  #expect(fenced == "**“老鹰”**的")
}

@Test func mathParsesInlineAndBlockAndAvoidsCurrency() {
  let blocks = Markdown.parse("""
    截断到不低于 $10^{-7}$，价格是 $5 到 $10 不算公式。

    $$
    L = L_{CE} + 0.05 \\cdot L_{RCE}
    $$

    也支持 \\(x_i + y_i\\) 和行内代码 `$10^{-7}$`。
    """)

  #expect(blocks.count == 3)
  guard case .paragraph(let first) = blocks[0].kind,
        case .math(let display) = blocks[1].kind,
        case .paragraph(let third) = blocks[2].kind else {
    Issue.record("expected paragraph, math, paragraph; got \(blocks.map(\.kind))")
    return
  }

  let firstMath = first.runs.compactMap(\.inlineMath)
  #expect(firstMath == ["10^{-7}"])
  #expect(plain(first).contains("$5 到 $10"))
  #expect(display == #"L = L_{CE} + 0.05 \cdot L_{RCE}"#)

  let thirdMath = third.runs.compactMap(\.inlineMath)
  #expect(thirdMath == ["x_i + y_i"])
  #expect(plain(third).contains("$10^{-7}$"))
}

@Test @MainActor func mathRendererProducesVectorImageWithMetrics() {
  #if canImport(AppKit)
  let rendered = MathRenderer.render(#"10^{-7}"#, fontSize: 13.5, display: false, color: .labelColor)
  #expect(rendered != nil)
  if let rendered {
    #expect(rendered.width > 10)
    #expect(rendered.ascent > 5)
    #expect(rendered.size.width > 10)
    #expect(rendered.size.height > 10)
  }

  let frac = MathRenderer.render(#"\frac{1}{N}\sum_{i=1}^N \mathcal{L}(x_i, y_i)"#, fontSize: 15, display: true, color: .labelColor)
  #expect(frac != nil)
  #expect((frac?.width ?? 0) > 40)
  #endif
}
