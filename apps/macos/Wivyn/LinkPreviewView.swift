import AppKit
import SwiftUI
import WivynKit

/// Fetches and caches Open Graph / X metadata for web URLs appearing in conversation messages.
@MainActor final class LinkPreviewCache {
  static let shared = LinkPreviewCache()

  private var cache: [URL: LinkMetadata?] = [:]
  private var inflight: [URL: Task<LinkMetadata?, Never>] = [:]
  private let session: URLSession

  private init() {
    let config = URLSessionConfiguration.default
    config.timeoutIntervalForRequest = 10
    config.timeoutIntervalForResource = 15
    config.httpAdditionalHeaders = [
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    ]
    session = URLSession(configuration: config)
  }

  func cached(for url: URL) -> (hit: Bool, metadata: LinkMetadata?) {
    if let entry = cache[url] { return (true, entry) }
    return (false, nil)
  }

  func fetch(url: URL) async -> LinkMetadata? {
    if let entry = cache[url] { return entry }
    if let existing = inflight[url] { return await existing.value }

    let task = Task<LinkMetadata?, Never> { [session] in
      // 1. X / Twitter status URLs: use fxtwitter JSON API for reliable author/text/media preview.
      if let x = LinkPreviewParser.parseXStatusURL(url),
         let apiURL = URL(string: "https://api.fxtwitter.com/\(x.user)/status/\(x.id)")
      {
        if let (data, response) = try? await session.data(from: apiURL),
           let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode),
           let meta = LinkPreviewParser.parseFxTwitterJSON(data, pageURL: url)
        {
          return meta
        }
      }

      // 2. Standard Open Graph / Twitter Card / <title> fetch.
      var request = URLRequest(url: url)
      request.httpMethod = "GET"
      guard let (data, response) = try? await session.data(for: request),
            let http = response as? HTTPURLResponse,
            (200...299).contains(http.statusCode)
      else { return nil }

      if let contentType = http.value(forHTTPHeaderField: "Content-Type")?.lowercased(),
         !contentType.contains("text/html") && !contentType.contains("application/xhtml")
      {
        return nil
      }

      let capped = data.prefix(262_144)
      let html = String(data: capped, encoding: .utf8)
        ?? String(data: capped, encoding: .isoLatin1)
      guard let html else { return nil }
      return LinkPreviewParser.parseHTML(html, pageURL: url)
    }

    inflight[url] = task
    let result = await task.value
    inflight.removeValue(forKey: url)
    cache[url] = result
    return result
  }
}

/// Renders rich link preview cards (Open Graph / X cards) for HTTP(S) URLs found in a message.
struct LinkPreviewStrip: View {
  let text: String
  var alignment: HorizontalAlignment = .leading
  var maxWidth: CGFloat = 460

  private var urls: [URL] {
    LinkPreviewParser.extractURLs(from: text, maxCount: 3)
  }

  var body: some View {
    if !urls.isEmpty {
      VStack(alignment: alignment, spacing: 6) {
        ForEach(urls, id: \.absoluteString) { url in
          LinkPreviewCard(url: url, maxWidth: maxWidth)
        }
      }
    }
  }
}

private struct LinkPreviewCard: View {
  let url: URL
  let maxWidth: CGFloat

  @State private var metadata: LinkMetadata?
  @State private var thumbnail: NSImage?
  @State private var hovered = false

  var body: some View {
    Group {
      if let metadata {
        Button {
          NSWorkspace.shared.open(url)
        } label: {
          HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
              HStack(spacing: 5) {
                Image(systemName: siteSymbol(for: metadata))
                  .font(.system(size: 9.5, weight: .medium))
                  .foregroundStyle(Palette.wisteriaInk)
                Text(metadata.siteName ?? metadata.host)
                  .font(.system(size: Metrics.meta, weight: .medium))
                  .foregroundStyle(Palette.ink3)
                  .lineLimit(1)
              }
              Text(metadata.title)
                .font(.system(size: Metrics.label, weight: .semibold))
                .foregroundStyle(Palette.ink)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
              if let description = metadata.description, !description.isEmpty {
                Text(description)
                  .font(.system(size: Metrics.meta))
                  .foregroundStyle(Palette.ink3)
                  .lineLimit(2)
                  .multilineTextAlignment(.leading)
              }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if let thumbnail {
              Image(nsImage: thumbnail)
                .resizable()
                .aspectRatio(contentMode: .fill)
                .frame(width: 96, height: 64)
                .clipShape(.rect(cornerRadius: 6))
                .overlay(
                  RoundedRectangle(cornerRadius: 6)
                    .strokeBorder(Palette.line, lineWidth: 0.5)
                )
            }
          }
          .padding(.horizontal, 11)
          .padding(.vertical, 9)
          .frame(maxWidth: maxWidth, alignment: .leading)
          .background(hovered ? Palette.hover : Palette.surface, in: .rect(cornerRadius: Metrics.smallRadius))
          .overlay(
            RoundedRectangle(cornerRadius: Metrics.smallRadius)
              .strokeBorder(hovered ? Palette.line2 : Palette.line, lineWidth: 0.5)
          )
          .contentShape(.rect(cornerRadius: Metrics.smallRadius))
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 && !ScrollActivity.isScrolling }
        .animation(hovered ? Motion.hoverIn : Motion.hoverOut, value: hovered)
        .contextMenu {
          Button("在浏览器中打开", systemImage: "safari") {
            NSWorkspace.shared.open(url)
          }
          Button("复制链接", systemImage: "link") {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(url.absoluteString, forType: .string)
          }
        }
        .transition(.opacity)
        .accessibilityIdentifier("transcript.linkPreview")
      }
    }
    .task(id: url) {
      let cached = LinkPreviewCache.shared.cached(for: url)
      let resolved: LinkMetadata? = if cached.hit {
        cached.metadata
      } else {
        await LinkPreviewCache.shared.fetch(url: url)
      }
      withAnimation(Motion.enter) {
        metadata = resolved
      }
      if let imageURL = resolved?.imageURL {
        thumbnail = await ImageCache.shared.load(url: imageURL)
      }
    }
  }

  private func siteSymbol(for metadata: LinkMetadata) -> String {
    let host = metadata.host.lowercased()
    if host.contains("github.com") { return "chevron.left.forwardslash.chevron.right" }
    if host == "x.com" || host.contains("twitter.com") { return "bubble.left" }
    if host.contains("youtube.com") || host == "youtu.be" { return "play.rectangle" }
    return "globe"
  }
}
