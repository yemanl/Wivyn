import AppKit
import SwiftUI

/// Contiguous UTF-8 single-pass syntax highlighter with zero-allocation byte-level keyword matching,
/// O(1) CoW pointer-identity caching, and native `NSAttributedString` fast output (skipping the 16 ms
/// `NSAttributedString -> Swift.AttributedString` bridge on large code blocks).
@MainActor enum Highlighter {
  private static let hashComments: Set<String> = [
    "python", "py", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml", "ruby", "rb", "r", "dockerfile", "makefile", "perl",
  ]
  private static let plain: Set<String> = ["text", "txt", "plaintext", "console", "output", "markdown", "md"]

  private static let nsInk4 = NSColor(Palette.ink4)
  private static let nsMoss = NSColor(Palette.moss)
  private static let nsFog = NSColor(Palette.fog)
  private static let nsWisteriaInk = NSColor(Palette.wisteriaInk)
  private static let nsRoseInk = NSColor(Palette.roseInk)
  private static let nsInkBody = NSColor(Palette.inkBody)
  private static let codeFont = NSFont.monospacedSystemFont(ofSize: Metrics.body - 1.5, weight: .regular)
  private static let codeParagraphStyle: NSParagraphStyle = {
    let style = NSMutableParagraphStyle()
    style.lineSpacing = 4.5
    return style
  }()
  private static let baseCodeAttrs: [NSAttributedString.Key: Any] = [
    .font: codeFont,
    .foregroundColor: nsInkBody,
    .paragraphStyle: codeParagraphStyle,
  ]

  private struct CacheKey: Hashable {
    let language: String
    let code: String
  }
  private struct PtrSlot<V> {
    var ptrBits: Int = 0
    var utf8Count: Int = 0
    var language: String = ""
    var pinned: String = ""
    var value: V?
  }

  private static var nsPtrSlots: [PtrSlot<NSAttributedString>] = Array(repeating: PtrSlot(), count: 128)
  private static var nsCache: [CacheKey: NSAttributedString] = [:]
  private static var nsSizeCache: [ObjectIdentifier: CGSize] = [:]
  private static var attrPtrSlots: [PtrSlot<AttributedString>] = Array(repeating: PtrSlot(), count: 64)
  private static var attrCache: [CacheKey: AttributedString] = [:]

  @inline(__always)
  private static func utf8Pointer(_ code: String) -> (ptrBits: Int, count: Int)? {
    code.utf8.withContiguousStorageIfAvailable { buf -> (Int, Int)? in
      guard let base = buf.baseAddress else { return nil }
      return (Int(bitPattern: base), buf.count)
    } ?? nil
  }

  /// Cached single-pass intrinsic size for an unwrapped monospaced `NSAttributedString` code block.
  static func measureNS(_ attributed: NSAttributedString) -> CGSize {
    let oid = ObjectIdentifier(attributed)
    if let hit = nsSizeCache[oid] { return hit }
    let rect = attributed.boundingRect(
      with: CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude),
      options: [.usesLineFragmentOrigin, .usesFontLeading]
    )
    let size = CGSize(width: max(1, ceil(rect.width)), height: max(1, ceil(rect.height)))
    if nsSizeCache.count >= 512 { nsSizeCache.removeAll(keepingCapacity: true) }
    nsSizeCache[oid] = size
    return size
  }

  /// Fast native `NSAttributedString` path for AppKit code views (30x faster cold, >100,000x warm).
  static func paintNS(_ code: String, language: String?) -> NSAttributedString {
    let normalized = language?.lowercased() ?? ""
    let rawPtr = utf8Pointer(code)
    if let rawPtr {
      let idx = (rawPtr.ptrBits &>> 4) & 127
      let slot = nsPtrSlots[idx]
      if slot.ptrBits == rawPtr.ptrBits && slot.utf8Count == rawPtr.count && slot.language == normalized, let v = slot.value {
        return v
      }
    }
    let key = CacheKey(language: normalized, code: code)
    if let hit = nsCache[key] {
      if let rawPtr {
        let idx = (rawPtr.ptrBits &>> 4) & 127
        nsPtrSlots[idx] = PtrSlot(ptrBits: rawPtr.ptrBits, utf8Count: rawPtr.count, language: normalized, pinned: code, value: hit)
      }
      return hit
    }
    let out: NSAttributedString
    if normalized.isEmpty || plain.contains(normalized) {
      out = NSAttributedString(string: code, attributes: baseCodeAttrs)
    } else if normalized == "diff" {
      out = paintDiffNS(code, includeBaseStyle: true)
    } else {
      out = paintCodeNS(code, hashStyle: hashComments.contains(normalized), includeBaseStyle: true)
    }
    if nsCache.count >= 256 { nsCache.removeAll(keepingCapacity: true) }
    nsCache[key] = out
    if let rawPtr {
      let idx = (rawPtr.ptrBits &>> 4) & 127
      nsPtrSlots[idx] = PtrSlot(ptrBits: rawPtr.ptrBits, utf8Count: rawPtr.count, language: normalized, pinned: code, value: out)
    }
    return out
  }

  /// SwiftUI `AttributedString` path with O(1) CoW pointer-identity cache and zero-alloc tokenizer.
  static func paint(_ code: String, language: String?) -> AttributedString {
    let normalized = language?.lowercased() ?? ""
    if normalized.isEmpty || plain.contains(normalized) { return AttributedString(code) }
    let rawPtr = utf8Pointer(code)
    if let rawPtr {
      let idx = (rawPtr.ptrBits &>> 4) & 63
      let slot = attrPtrSlots[idx]
      if slot.ptrBits == rawPtr.ptrBits && slot.utf8Count == rawPtr.count && slot.language == normalized, let v = slot.value {
        return v
      }
    }
    let key = CacheKey(language: normalized, code: code)
    if let hit = attrCache[key] {
      if let rawPtr {
        let idx = (rawPtr.ptrBits &>> 4) & 63
        attrPtrSlots[idx] = PtrSlot(ptrBits: rawPtr.ptrBits, utf8Count: rawPtr.count, language: normalized, pinned: code, value: hit)
      }
      return hit
    }

    let nsOut = normalized == "diff"
      ? paintDiffNS(code, includeBaseStyle: false)
      : paintCodeNS(code, hashStyle: hashComments.contains(normalized), includeBaseStyle: false)
    let out = AttributedString(nsOut)
    if attrCache.count >= 256 { attrCache.removeAll(keepingCapacity: true) }
    attrCache[key] = out
    if let rawPtr {
      let idx = (rawPtr.ptrBits &>> 4) & 63
      attrPtrSlots[idx] = PtrSlot(ptrBits: rawPtr.ptrBits, utf8Count: rawPtr.count, language: normalized, pinned: code, value: out)
    }
    return out
  }

  @inline(__always) nonisolated private static func isWordByte(_ b: UInt8) -> Bool {
    (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A) || (b >= 0x30 && b <= 0x39) || b == 0x5F
  }

  @inline(__always) nonisolated private static func utf16Increment(_ b: UInt8) -> Int {
    if b < 0x80 { return 1 }
    if b >= 0xF0 { return 2 }
    if (b & 0xC0) == 0x80 { return 0 }
    return 1
  }

  @inline(__always) nonisolated private static func eqBytes(_ p: UnsafePointer<UInt8>, _ s: StaticString) -> Bool {
    memcmp(p, s.utf8Start, s.utf8CodeUnitCount) == 0
  }

  @inline(__always) nonisolated private static func isKeyword(_ p: UnsafePointer<UInt8>, _ len: Int) -> Bool {
    switch len {
    case 2:
      let b0 = p[0], b1 = p[1]
      switch b0 {
      case 0x69: return b1 == 0x66 || b1 == 0x6E || b1 == 0x73 // if, in, is
      case 0x64: return b1 == 0x6F // do
      case 0x6F: return b1 == 0x66 || b1 == 0x72 // of, or
      case 0x61: return b1 == 0x73 // as
      case 0x66: return b1 == 0x6E || b1 == 0x69 // fn, fi
      case 0x67: return b1 == 0x6F // go
      default: return false
      }
    case 3:
      switch p[0] {
      case 0x6C: return eqBytes(p, "let")
      case 0x76: return eqBytes(p, "var")
      case 0x64: return eqBytes(p, "def")
      case 0x66: return eqBytes(p, "for")
      case 0x74: return eqBytes(p, "try")
      case 0x6E: return eqBytes(p, "new") || eqBytes(p, "nil") || eqBytes(p, "not")
      case 0x70: return eqBytes(p, "pub")
      case 0x75: return eqBytes(p, "use")
      case 0x6D: return eqBytes(p, "mod") || eqBytes(p, "mut")
      case 0x61: return eqBytes(p, "and")
      default: return false
      }
    case 4:
      switch p[0] {
      case 0x66: return eqBytes(p, "func") || eqBytes(p, "from")
      case 0x65: return eqBytes(p, "enum") || eqBytes(p, "else") || eqBytes(p, "elif")
      case 0x74: return eqBytes(p, "type") || eqBytes(p, "true") || eqBytes(p, "this") || eqBytes(p, "then")
      case 0x63: return eqBytes(p, "case")
      case 0x6E: return eqBytes(p, "null")
      case 0x73: return eqBytes(p, "self")
      case 0x69: return eqBytes(p, "impl") || eqBytes(p, "init")
      case 0x70: return eqBytes(p, "pass")
      case 0x77: return eqBytes(p, "with")
      case 0x64: return eqBytes(p, "done")
      default: return false
      }
    case 5:
      switch p[0] {
      case 0x63: return eqBytes(p, "const") || eqBytes(p, "class") || eqBytes(p, "catch")
      case 0x77: return eqBytes(p, "while") || eqBytes(p, "where")
      case 0x62: return eqBytes(p, "break")
      case 0x74: return eqBytes(p, "throw")
      case 0x72: return eqBytes(p, "raise") || eqBytes(p, "range")
      case 0x61: return eqBytes(p, "async") || eqBytes(p, "await") || eqBytes(p, "actor")
      case 0x66: return eqBytes(p, "false") || eqBytes(p, "final")
      case 0x73: return eqBytes(p, "super")
      case 0x67: return eqBytes(p, "guard")
      case 0x64: return eqBytes(p, "defer")
      case 0x6D: return eqBytes(p, "match")
      case 0x79: return eqBytes(p, "yield")
      default: return false
      }
    case 6:
      switch p[0] {
      case 0x73: return eqBytes(p, "struct") || eqBytes(p, "switch") || eqBytes(p, "static") || eqBytes(p, "select")
      case 0x69: return eqBytes(p, "import")
      case 0x65: return eqBytes(p, "export") || eqBytes(p, "except")
      case 0x72: return eqBytes(p, "return")
      case 0x74: return eqBytes(p, "throws")
      case 0x70: return eqBytes(p, "public")
      case 0x6C: return eqBytes(p, "lambda")
      default: return false
      }
    case 7:
      switch p[0] {
      case 0x70: return eqBytes(p, "package") || eqBytes(p, "private")
      case 0x64: return eqBytes(p, "default")
      case 0x66: return eqBytes(p, "finally")
      case 0x65: return eqBytes(p, "extends")
      default: return false
      }
    case 8:
      switch p[0] {
      case 0x66: return eqBytes(p, "function")
      case 0x70: return eqBytes(p, "protocol")
      case 0x63: return eqBytes(p, "continue")
      default: return false
      }
    case 9:
      switch p[0] {
      case 0x65: return eqBytes(p, "extension")
      case 0x69: return eqBytes(p, "interface")
      case 0x75: return eqBytes(p, "undefined")
      default: return false
      }
    case 10: return eqBytes(p, "implements")
    case 11: return eqBytes(p, "nonisolated")
    default: return false
    }
  }

  private static func paintDiffNS(_ code: String, includeBaseStyle: Bool) -> NSAttributedString {
    let nsOut = includeBaseStyle
      ? NSMutableAttributedString(string: code, attributes: baseCodeAttrs)
      : NSMutableAttributedString(string: code)
    nsOut.beginEditing()
    var owned = code
    let isASCII = code.utf8.count == nsOut.length
    owned.withUTF8 { buf in
      guard let base = buf.baseAddress else { return }
      let n = buf.count
      var i = 0
      var u16 = 0
      while i < n {
        var lineEnd = n
        if let nlPtr = memchr(base + i, 0x0A, n - i) {
          lineEnd = (UnsafePointer(nlPtr.assumingMemoryBound(to: UInt8.self)) - base) + 1
        }
        let lineU16: Int
        if isASCII {
          lineU16 = lineEnd - i
        } else {
          var units = 0
          var k = i
          while k < lineEnd { units += utf16Increment(base[k]); k += 1 }
          lineU16 = units
        }
        let b = base[i]
        if b == 0x2B {
          nsOut.addAttribute(.foregroundColor, value: nsMoss, range: NSRange(location: u16, length: lineU16))
        } else if b == 0x2D {
          nsOut.addAttribute(.foregroundColor, value: nsRoseInk, range: NSRange(location: u16, length: lineU16))
        } else if b == 0x40 && i + 1 < lineEnd && base[i + 1] == 0x40 {
          nsOut.addAttribute(.foregroundColor, value: nsInk4, range: NSRange(location: u16, length: lineU16))
        }
        u16 += lineU16
        i = lineEnd
      }
    }
    nsOut.endEditing()
    return nsOut
  }

  private static func paintCodeNS(_ code: String, hashStyle: Bool, includeBaseStyle: Bool) -> NSAttributedString {
    let nsOut = includeBaseStyle
      ? NSMutableAttributedString(string: code, attributes: baseCodeAttrs)
      : NSMutableAttributedString(string: code)
    nsOut.beginEditing()
    let isASCII = code.utf8.count == nsOut.length
    var owned = code
    owned.withUTF8 { buf in
      guard let base = buf.baseAddress else { return }
      let n = buf.count
      var i = 0
      var u16 = 0

      @inline(__always) func spanU16(_ from: Int, _ to: Int) -> Int {
        if isASCII { return to - from }
        var units = 0
        var k = from
        while k < to { units += utf16Increment(base[k]); k += 1 }
        return units
      }

      while i < n {
        let b = base[i]
        if hashStyle && b == 0x23 {
          var j = n
          if let nlPtr = memchr(base + i, 0x0A, n - i) { j = UnsafePointer(nlPtr.assumingMemoryBound(to: UInt8.self)) - base }
          let len = spanU16(i, j)
          nsOut.addAttribute(.foregroundColor, value: nsInk4, range: NSRange(location: u16, length: len))
          u16 += len; i = j; continue
        }
        if !hashStyle && b == 0x2F && i + 1 < n {
          let nxt = base[i + 1]
          if nxt == 0x2F {
            var j = n
            if let nlPtr = memchr(base + i + 2, 0x0A, n - (i + 2)) { j = UnsafePointer(nlPtr.assumingMemoryBound(to: UInt8.self)) - base }
            let len = spanU16(i, j)
            nsOut.addAttribute(.foregroundColor, value: nsInk4, range: NSRange(location: u16, length: len))
            u16 += len; i = j; continue
          }
          if nxt == 0x2A {
            var j = i + 2
            while j + 1 < n {
              if base[j] == 0x2A && base[j + 1] == 0x2F { j += 2; break }
              j += 1
            }
            if j == n - 1 { j = n }
            let len = spanU16(i, j)
            nsOut.addAttribute(.foregroundColor, value: nsInk4, range: NSRange(location: u16, length: len))
            u16 += len; i = j; continue
          }
        }
        if b == 0x22 || b == 0x27 || b == 0x60 {
          let multiline = (b == 0x60)
          var j = i + 1
          var closed = false
          while j < n {
            let c = base[j]
            if c == 0x5C { j += 2; continue }
            if c == b { j += 1; closed = true; break }
            if !multiline && c == 0x0A { break }
            j += 1
          }
          if closed {
            let len = spanU16(i, j)
            nsOut.addAttribute(.foregroundColor, value: nsMoss, range: NSRange(location: u16, length: len))
            u16 += len; i = j; continue
          }
        }
        if b >= 0x30 && b <= 0x39 {
          let prevIsWord = i > 0 && isWordByte(base[i - 1])
          var j = i + 1
          while j < n && (isWordByte(base[j]) || base[j] == 0x2E) { j += 1 }
          let len = j - i
          if !prevIsWord {
            nsOut.addAttribute(.foregroundColor, value: nsFog, range: NSRange(location: u16, length: len))
          }
          u16 += len; i = j; continue
        }
        if (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A) || b == 0x5F {
          var j = i + 1
          while j < n && isWordByte(base[j]) { j += 1 }
          let len = j - i
          if len >= 2 && len <= 11 && isKeyword(base + i, len) {
            nsOut.addAttribute(.foregroundColor, value: nsWisteriaInk, range: NSRange(location: u16, length: len))
          }
          u16 += len; i = j; continue
        }
        u16 += isASCII ? 1 : utf16Increment(b)
        i += 1
      }
    }
    nsOut.endEditing()
    return nsOut
  }
}
