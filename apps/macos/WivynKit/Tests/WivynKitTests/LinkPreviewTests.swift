import Foundation
import Testing
@testable import WivynKit

@Test func extractsWebURLsAndSkipsMarkdownImagesAndLocalhost() {
  let text = """
    看看这个仓库 https://github.com/apple/swift 和这条推文 https://x.com/openai/status/1234567890
    还有本地 http://localhost:3000 和图片 ![图](https://example.com/pic.png) 以及直链 https://cdn.example.com/a.jpg
    """
  let urls = LinkPreviewParser.extractURLs(from: text)
  #expect(urls.map(\.absoluteString) == [
    "https://github.com/apple/swift",
    "https://x.com/openai/status/1234567890",
  ])
}

@Test func parsesGitHubOpenGraphHTML() {
  let html = """
    <!doctype html>
    <html><head>
      <title>fallback</title>
      <meta property="og:site_name" content="GitHub" />
      <meta content="apple/swift: The Swift Programming Language" property="og:title" />
      <meta property="og:description" content="The Swift Programming Language &amp; Compiler" />
      <meta property="og:image" content="https://opengraph.githubassets.com/1/apple/swift" />
    </head><body></body></html>
    """
  let url = URL(string: "https://github.com/apple/swift")!
  let meta = LinkPreviewParser.parseHTML(html, pageURL: url)
  #expect(meta?.title == "apple/swift: The Swift Programming Language")
  #expect(meta?.description == "The Swift Programming Language & Compiler")
  #expect(meta?.siteName == "GitHub")
  #expect(meta?.imageURL?.absoluteString == "https://opengraph.githubassets.com/1/apple/swift")
}

@Test func parsesXStatusURLAndFxTwitterJSON() {
  let url = URL(string: "https://x.com/OpenAI/status/1899999999999999999")!
  let parsed = LinkPreviewParser.parseXStatusURL(url)
  #expect(parsed?.user == "OpenAI")
  #expect(parsed?.id == "1899999999999999999")

  let json = """
    {
      "tweet": {
        "text": "Hello from X!",
        "author": { "name": "OpenAI", "screen_name": "OpenAI", "avatar_url": "https://pbs.twimg.com/avatar.jpg" },
        "media": { "photos": [{ "url": "https://pbs.twimg.com/media/photo.jpg" }] }
      }
    }
    """.data(using: .utf8)!
  let meta = LinkPreviewParser.parseFxTwitterJSON(json, pageURL: url)
  #expect(meta?.title == "OpenAI (@OpenAI)")
  #expect(meta?.description == "Hello from X!")
  #expect(meta?.siteName == "X")
  #expect(meta?.imageURL?.absoluteString == "https://pbs.twimg.com/media/photo.jpg")
}
