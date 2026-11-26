import Foundation
import Synchronization

/// Parsed Open Graph / Twitter Card metadata for a web URL shown as a link preview card.
public struct LinkMetadata: Equatable, Hashable, Sendable, Codable {
  public let url: URL
  public let title: String
  public let description: String?
  public let siteName: String?
  public let imageURL: URL?

  public init(url: URL, title: String, description: String? = nil, siteName: String? = nil, imageURL: URL? = nil) {
    self.url = url
    self.title = title
    self.description = description
    self.siteName = siteName
    self.imageURL = imageURL
  }

  public var host: String {
    let raw = url.host() ?? url.absoluteString
    return raw.hasPrefix("www.") ? String(raw.dropFirst(4)) : raw
  }
}

/// Pure-Swift URL extraction and Open Graph / X metadata parsing (tested in WivynKit).
public enum LinkPreviewParser {
  private static let mediaExtensions: Set<String> = [
    "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif",
    "mp4", "mov", "m4v", "webm",
  ]

  private struct ExtractionCache {
    let imageRegex = try? NSRegularExpression(pattern: #"!\[[^\]]*\]\([^)\s]+\)"#)
    let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
    var results: [String: [URL]] = [:]
  }

  private static let extractionCache = Mutex(ExtractionCache())

  /// Extracts up to `maxCount` unique HTTP(S) URLs from message text, skipping Markdown image URLs (`![alt](url)`).
  public static func extractURLs(from text: String, maxCount: Int = 3) -> [URL] {
    guard text.contains("http://") || text.contains("https://") else { return [] }
    let cacheKey = "\(maxCount)|\(text.count)|\(text.hashValue)|\(text.prefix(48))|\(text.suffix(48))"
    return extractionCache.withLock { cache in
      if let hit = cache.results[cacheKey] { return hit }
      // Strip Markdown images so inline images rendered by ImageBlock don't also produce link cards.
      let cleaned: String
      if let imageRegex = cache.imageRegex {
        let fullRange = NSRange(location: 0, length: (text as NSString).length)
        cleaned = imageRegex.stringByReplacingMatches(in: text, options: [], range: fullRange, withTemplate: " ")
      } else {
        cleaned = text
      }
      guard let detector = cache.detector else { return [] }
      let range = NSRange(cleaned.startIndex..<cleaned.endIndex, in: cleaned)
      var seen = Set<String>()
      var results: [URL] = []

      for match in detector.matches(in: cleaned, options: [], range: range) {
        guard let url = match.url,
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = url.host()?.lowercased(),
              !host.isEmpty,
              host != "localhost",
              !host.hasPrefix("127."),
              !host.hasPrefix("0.")
        else { continue }

        let ext = url.pathExtension.lowercased()
        if mediaExtensions.contains(ext) { continue }

        let normalized = url.absoluteString
        if seen.insert(normalized).inserted {
          results.append(url)
          if results.count >= maxCount { break }
        }
      }
      if cache.results.count >= 512 {
        cache.results.removeAll(keepingCapacity: true)
      }
      cache.results[cacheKey] = results
      return results
    }
  }

  /// Detects `x.com/<user>/status/<id>` or `twitter.com/<user>/status/<id>` URLs.
  public static func parseXStatusURL(_ url: URL) -> (user: String, id: String)? {
    guard let host = url.host()?.lowercased() else { return nil }
    let normalizedHost = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    guard normalizedHost == "x.com" || normalizedHost == "twitter.com" || normalizedHost == "mobile.twitter.com" else {
      return nil
    }
    let parts = url.pathComponents.filter { $0 != "/" }
    guard parts.count >= 3, parts[1].lowercased() == "status", parts[2].allSatisfy(\.isNumber) else {
      return nil
    }
    return (user: parts[0], id: parts[2])
  }

  /// Parses JSON returned by `https://api.fxtwitter.com/<user>/status/<id>`.
  public static func parseFxTwitterJSON(_ data: Data, pageURL: URL) -> LinkMetadata? {
    guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let tweet = root["tweet"] as? [String: Any]
    else { return nil }

    let author = tweet["author"] as? [String: Any]
    let authorName = (author?["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let handle = (author?["screen_name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let text = (tweet["text"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

    let title: String = if !authorName.isEmpty && !handle.isEmpty {
      "\(authorName) (@\(handle))"
    } else if !authorName.isEmpty {
      authorName
    } else if !handle.isEmpty {
      "@\(handle)"
    } else {
      "X 帖子"
    }

    var imageString: String?
    if let media = tweet["media"] as? [String: Any] {
      if let photos = media["photos"] as? [[String: Any]], let first = photos.first?["url"] as? String {
        imageString = first
      } else if let videos = media["videos"] as? [[String: Any]], let first = videos.first?["thumbnail_url"] as? String {
        imageString = first
      }
    }
    if imageString == nil, let avatar = author?["avatar_url"] as? String {
      imageString = avatar
    }
    let imageURL = imageString.flatMap { URL(string: $0, relativeTo: pageURL)?.absoluteURL }

    return LinkMetadata(
      url: pageURL,
      title: title,
      description: text.isEmpty ? nil : text,
      siteName: "X",
      imageURL: imageURL
    )
  }

  /// Parses Open Graph / Twitter Card / `<title>` metadata from an HTML document.
  public static func parseHTML(_ html: String, pageURL: URL) -> LinkMetadata? {
    let slice = String(html.prefix(131_072))
    var metas: [String: String] = [:]

    let metaPattern = #"<meta\b[^>]*>"#
    if let regex = try? NSRegularExpression(pattern: metaPattern, options: [.caseInsensitive]) {
      let ns = slice as NSString
      let matches = regex.matches(in: slice, range: NSRange(location: 0, length: ns.length))
      for match in matches {
        let tag = ns.substring(with: match.range)
        let attrs = parseAttributes(in: tag)
        guard let content = attrs["content"]?.trimmingCharacters(in: .whitespacesAndNewlines), !content.isEmpty else {
          continue
        }
        if let key = (attrs["property"] ?? attrs["name"])?.lowercased(), !key.isEmpty {
          if metas[key] == nil {
            metas[key] = decodeEntities(content)
          }
        }
      }
    }

    let rawTitle = metas["og:title"]
      ?? metas["twitter:title"]
      ?? extractTitleTag(in: slice)
    guard let title = rawTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty else {
      return nil
    }

    let description = (metas["og:description"] ?? metas["twitter:description"] ?? metas["description"])
      .flatMap { $0.isEmpty ? nil : $0 }
    let siteName = metas["og:site_name"].flatMap { $0.isEmpty ? nil : $0 }
    let imageRaw = metas["og:image"] ?? metas["twitter:image"] ?? metas["twitter:image:src"]
    let imageURL = imageRaw.flatMap { resolveRelative($0, base: pageURL) }

    return LinkMetadata(
      url: pageURL,
      title: title,
      description: description,
      siteName: siteName,
      imageURL: imageURL
    )
  }

  private static func parseAttributes(in tag: String) -> [String: String] {
    var result: [String: String] = [:]
    let pattern = #"([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))"#
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return result }
    let ns = tag as NSString
    for match in regex.matches(in: tag, range: NSRange(location: 0, length: ns.length)) {
      let key = ns.substring(with: match.range(at: 1)).lowercased()
      for group in 2...4 {
        let r = match.range(at: group)
        if r.location != NSNotFound {
          result[key] = ns.substring(with: r)
          break
        }
      }
    }
    return result
  }

  private static func extractTitleTag(in html: String) -> String? {
    let pattern = #"<title\b[^>]*>([\s\S]*?)</title>"#
    guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
    let ns = html as NSString
    guard let match = regex.firstMatch(in: html, range: NSRange(location: 0, length: ns.length)),
          match.range(at: 1).location != NSNotFound
    else { return nil }
    let raw = ns.substring(with: match.range(at: 1))
    let collapsed = raw.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
    return decodeEntities(collapsed).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private static func resolveRelative(_ raw: String, base: URL) -> URL? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    if trimmed.hasPrefix("//") {
      return URL(string: "\(base.scheme ?? "https"):\(trimmed)")
    }
    guard let resolved = URL(string: trimmed, relativeTo: base)?.absoluteURL,
          let scheme = resolved.scheme?.lowercased(),
          scheme == "http" || scheme == "https"
    else { return nil }
    return resolved
  }

  private static func decodeEntities(_ text: String) -> String {
    var out = text
      .replacingOccurrences(of: "&amp;", with: "&")
      .replacingOccurrences(of: "&lt;", with: "<")
      .replacingOccurrences(of: "&gt;", with: ">")
      .replacingOccurrences(of: "&quot;", with: "\"")
      .replacingOccurrences(of: "&#39;", with: "'")
      .replacingOccurrences(of: "&#x27;", with: "'")
      .replacingOccurrences(of: "&apos;", with: "'")
      .replacingOccurrences(of: "&nbsp;", with: " ")
    // Decode numeric decimal entities like &#8211;
    if let regex = try? NSRegularExpression(pattern: #"&#(\d+);"#) {
      let ns = out as NSString
      let matches = regex.matches(in: out, range: NSRange(location: 0, length: ns.length)).reversed()
      for match in matches {
        if let code = UInt32(ns.substring(with: match.range(at: 1))), let scalar = UnicodeScalar(code) {
          out = (out as NSString).replacingCharacters(in: match.range, with: String(scalar))
        }
      }
    }
    return out
  }
}
