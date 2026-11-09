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
  #expect(Markdown.mend("前文 **完整**\n\n```swift\nlet a = `x") == "前文 **完整**\n\n```swift\nlet a = `x")
  #expect(Markdown.mend("完整的 **加粗** 和 `code`") == "完整的 **加粗** 和 `code`")
}
