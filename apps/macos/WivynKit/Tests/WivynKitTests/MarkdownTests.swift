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
