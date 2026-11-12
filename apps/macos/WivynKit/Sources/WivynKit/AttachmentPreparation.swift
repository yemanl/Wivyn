import AppKit
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Protocol-aligned bounds for composer image and file attachments.
public enum AttachmentLimits {
  public static let maxImages = 4
  public static let maxImageBase64Chars = 4_500_000
  public static let maxImageSide = 2_000
  public static let maxFiles = 10
  public static let maxFilePathChars = 4_096
}

/// The icon a file goes by, from its name or path.
public func fileSymbol(for name: String) -> String {
  switch (name as NSString).pathExtension.lowercased() {
  case "swift", "ts", "tsx", "js", "mjs", "py", "rs", "go", "c", "h", "cpp", "sh", "json", "yaml", "yml", "toml", "html", "css", "sql", "svg":
    "chevron.left.forwardslash.chevron.right"
  case "md", "txt", "rtf":
    "text.alignleft"
  case "pdf":
    "doc.richtext"
  case "csv", "tsv", "xlsx", "numbers":
    "tablecells"
  case "png", "jpg", "jpeg", "gif", "webp", "heic", "tiff", "tif", "bmp":
    "photo"
  case "zip", "gz", "tar":
    "archivebox"
  default:
    "doc"
  }
}

/// A file, directory or image sitting on the composer tray before submission.
public struct ComposerAttachment: Identifiable {
  public enum Source: Equatable, Sendable {
    case fileURL(URL, isDirectory: Bool, isImageFile: Bool)
    case pastedImage(Data)
    case sampleOnly
  }

  public let id: UUID
  public let name: String
  public let detail: String
  public let image: NSImage?
  public let symbol: String
  public let source: Source

  public init(
    id: UUID = UUID(),
    name: String,
    detail: String,
    image: NSImage?,
    symbol: String,
    source: Source = .sampleOnly
  ) {
    self.id = id
    self.name = name
    self.detail = detail
    self.image = image
    self.symbol = symbol
    self.source = source
  }

  public var isImage: Bool {
    switch source {
    case .fileURL(_, _, let isImageFile): isImageFile
    case .pastedImage: true
    case .sampleOnly: image != nil
    }
  }

  public static func fromURL(_ url: URL) -> ComposerAttachment {
    let standardized = url.standardizedFileURL
    let values = try? standardized.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey, .isDirectoryKey])
    var isDirFlag: ObjCBool = false
    let exists = FileManager.default.fileExists(atPath: standardized.path(percentEncoded: false), isDirectory: &isDirFlag)
    let isDirectory = values?.isDirectory ?? (exists && isDirFlag.boolValue)
    let contentType = values?.contentType ?? UTType(filenameExtension: standardized.pathExtension)
    let isSVG = contentType?.conforms(to: .svg) == true || standardized.pathExtension.lowercased() == "svg"
    let isImageFile = !isDirectory && !isSVG && (contentType?.conforms(to: .image) == true)
    let preview = isImageFile ? NSImage(contentsOf: standardized) : nil
    let size = values?.fileSize.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) }
    let fileName = standardized.lastPathComponent.isEmpty ? standardized.path(percentEncoded: false) : standardized.lastPathComponent
    return ComposerAttachment(
      name: fileName,
      detail: isDirectory ? "文件夹" : (size ?? ""),
      image: preview,
      symbol: isDirectory ? "folder" : fileSymbol(for: fileName),
      source: .fileURL(standardized, isDirectory: isDirectory, isImageFile: isImageFile)
    )
  }

  public static func fromPastedImageData(
    _ data: Data,
    name: String = "粘贴的图片",
    preview: NSImage? = nil
  ) -> ComposerAttachment {
    ComposerAttachment(
      name: name,
      detail: "",
      image: preview ?? NSImage(data: data),
      symbol: "photo",
      source: .pastedImage(data)
    )
  }

  /// Reads file/directory URLs or pasted image bytes from `pasteboard`. Returns `nil` for plain text pastes.
  public static func fromPasteboard(_ pasteboard: NSPasteboard) -> [ComposerAttachment]? {
    if let urls = pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
      !urls.isEmpty
    {
      return urls.map(fromURL)
    }
    guard pasteboard.string(forType: .string) == nil else { return nil }

    let preferredImageTypes: [NSPasteboard.PasteboardType] = [
      .png,
      NSPasteboard.PasteboardType(UTType.jpeg.identifier),
      NSPasteboard.PasteboardType(UTType.gif.identifier),
      NSPasteboard.PasteboardType(UTType.webP.identifier),
      .tiff,
    ]
    for pasteType in preferredImageTypes {
      if let data = pasteboard.data(forType: pasteType), !data.isEmpty,
        let source = CGImageSourceCreateWithData(data as CFData, nil),
        CGImageSourceGetCount(source) > 0
      {
        return [fromPastedImageData(data)]
      }
    }
    if let image = NSImage(pasteboard: pasteboard), let tiff = image.tiffRepresentation, !tiff.isEmpty {
      return [fromPastedImageData(tiff, preview: image)]
    }
    return nil
  }
}

/// Prepared protocol payload fields extracted from composer tray attachments.
public struct PreparedAttachments: Equatable, Sendable {
  public let images: [MessageImage]
  public let files: [String]

  public init(images: [MessageImage] = [], files: [String] = []) {
    self.images = images
    self.files = files
  }
}

public enum AttachmentPreparationError: Error, Equatable, Sendable {
  case imagesNotSupported(modelLabel: String?)
  case tooManyImages(Int)
  case tooManyFiles(Int)
  case unreadableFile(String)
  case invalidImage(String)
  case imageTooLarge(String)
  case invalidFilePath(String)

  public var composerNotice: ComposerNotice {
    switch self {
    case .imagesNotSupported(let label):
      if let label, !label.isEmpty {
        return ComposerNotice(message: "\(label) 看不了图片，请切换支持图片的模型或移除图片。", action: .configureModel)
      }
      return ComposerNotice(message: "当前模型看不了图片，请切换支持图片的模型或移除图片。", action: .configureModel)
    case .tooManyImages:
      return ComposerNotice(message: "一条消息最多带 \(AttachmentLimits.maxImages) 张图片，请先移除多余图片。")
    case .tooManyFiles:
      return ComposerNotice(message: "一条消息最多附带 \(AttachmentLimits.maxFiles) 个文件或文件夹，请先移除部分附件。")
    case .unreadableFile(let name):
      return ComposerNotice(message: "无法读取附件“\(name)”，请确认它仍存在且可访问。")
    case .invalidImage(let name):
      return ComposerNotice(message: "图片“\(name)”无法解析，请移除或换一张图片。")
    case .imageTooLarge(let name):
      return ComposerNotice(message: "图片“\(name)”压缩后仍超过大小上限，请裁剪后再发。")
    case .invalidFilePath(let name):
      return ComposerNotice(message: "附件“\(name)”的路径无效或过长。")
    }
  }
}

public enum AttachmentPreparation {
  /// Validates and encodes tray attachments into wire `MessageImage`s and normalized file/directory paths.
  public static func prepare(
    _ attachments: [ComposerAttachment],
    projectCwd: String?,
    imagesSupported: Bool?,
    modelLabel: String? = nil
  ) throws -> PreparedAttachments {
    guard !attachments.isEmpty else { return PreparedAttachments() }

    let imageItems = attachments.filter(\.isImage)
    let fileItems = attachments.filter { !$0.isImage }

    if !imageItems.isEmpty, imagesSupported == false {
      throw AttachmentPreparationError.imagesNotSupported(modelLabel: modelLabel)
    }
    if imageItems.count > AttachmentLimits.maxImages {
      throw AttachmentPreparationError.tooManyImages(imageItems.count)
    }
    if fileItems.count > AttachmentLimits.maxFiles {
      throw AttachmentPreparationError.tooManyFiles(fileItems.count)
    }

    var encodedImages: [MessageImage] = []
    encodedImages.reserveCapacity(imageItems.count)
    for item in imageItems {
      switch item.source {
      case .fileURL(let url, _, _):
        guard let data = try? Data(contentsOf: url), !data.isEmpty else {
          throw AttachmentPreparationError.unreadableFile(item.name)
        }
        encodedImages.append(try encodeImageData(data, name: item.name))
      case .pastedImage(let data):
        guard !data.isEmpty else {
          throw AttachmentPreparationError.invalidImage(item.name)
        }
        encodedImages.append(try encodeImageData(data, name: item.name))
      case .sampleOnly:
        guard let tiff = item.image?.tiffRepresentation, !tiff.isEmpty else {
          throw AttachmentPreparationError.invalidImage(item.name)
        }
        encodedImages.append(try encodeImageData(tiff, name: item.name))
      }
    }

    var formattedFiles: [String] = []
    formattedFiles.reserveCapacity(fileItems.count)
    for item in fileItems {
      switch item.source {
      case .fileURL(let url, _, _):
        let path = try formatFilePath(url, name: item.name, projectCwd: projectCwd)
        if !formattedFiles.contains(path) {
          formattedFiles.append(path)
        }
      case .pastedImage, .sampleOnly:
        throw AttachmentPreparationError.unreadableFile(item.name)
      }
    }

    return PreparedAttachments(images: encodedImages, files: formattedFiles)
  }

  /// Normalizes raw image data into PNG/JPEG/GIF/WebP with longest side `<= 2000px` and base64 length `<= 4,500,000`.
  public static func encodeImageData(_ data: Data, name: String = "图片") throws -> MessageImage {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      CGImageSourceGetCount(source) > 0
    else {
      throw AttachmentPreparationError.invalidImage(name)
    }

    let sourceType = CGImageSourceGetType(source) as String?
    let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
    let propWidth = props?[kCGImagePropertyPixelWidth] as? Int
    let propHeight = props?[kCGImagePropertyPixelHeight] as? Int
    let orientation = (props?[kCGImagePropertyOrientation] as? Int) ?? 1

    let wireType = wireMediaType(forUTType: sourceType)
    if let wireType,
      let width = propWidth, let height = propHeight,
      width > 0, height > 0,
      max(width, height) <= AttachmentLimits.maxImageSide,
      orientation == 1,
      base64Length(forByteCount: data.count) <= AttachmentLimits.maxImageBase64Chars
    {
      return MessageImage(mediaType: wireType, data: data.base64EncodedString())
    }

    guard let baseImage = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
      throw AttachmentPreparationError.invalidImage(name)
    }
    let rawMaxSide = max(propWidth ?? baseImage.width, propHeight ?? baseImage.height)
    guard rawMaxSide > 0 else {
      throw AttachmentPreparationError.invalidImage(name)
    }

    // Fast path when properties omitted pixel dimensions on a valid supported image within bounds.
    if let wireType,
      rawMaxSide <= AttachmentLimits.maxImageSide,
      orientation == 1,
      base64Length(forByteCount: data.count) <= AttachmentLimits.maxImageBase64Chars
    {
      return MessageImage(mediaType: wireType, data: data.base64EncodedString())
    }

    let targetMaxSide = min(rawMaxSide, AttachmentLimits.maxImageSide)
    let cgImage = renderedImage(from: source, fallback: baseImage, maxSide: targetMaxSide, orientation: orientation)
    let prefersLossless = wireType != .imageJpeg

    if prefersLossless,
      let pngData = encodeCGImage(cgImage, type: UTType.png.identifier, quality: nil),
      base64Length(forByteCount: pngData.count) <= AttachmentLimits.maxImageBase64Chars
    {
      return MessageImage(mediaType: .imagePng, data: pngData.base64EncodedString())
    }

    let opaqueImage = flattenedOpaqueImage(from: cgImage) ?? cgImage
    for maxSide in [targetMaxSide, min(targetMaxSide, 1_400), min(targetMaxSide, 1_000)] {
      let candidate = maxSide == targetMaxSide ? opaqueImage : (scaledCGImage(opaqueImage, maxSide: maxSide) ?? opaqueImage)
      for quality in [0.88, 0.72, 0.55, 0.4, 0.25] {
        if let jpegData = encodeCGImage(candidate, type: UTType.jpeg.identifier, quality: quality),
          base64Length(forByteCount: jpegData.count) <= AttachmentLimits.maxImageBase64Chars
        {
          return MessageImage(mediaType: .imageJpeg, data: jpegData.base64EncodedString())
        }
      }
    }

    throw AttachmentPreparationError.imageTooLarge(name)
  }

  /// Formats a validated file or directory URL as project-relative when inside `projectCwd`, or canonical absolute otherwise.
  public static func formatFilePath(_ url: URL, name: String? = nil, projectCwd: String?) throws -> String {
    let label = name ?? (url.lastPathComponent.isEmpty ? url.path(percentEncoded: false) : url.lastPathComponent)
    let rawPath = url.standardizedFileURL.path(percentEncoded: false)
    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: rawPath, isDirectory: &isDir),
      FileManager.default.isReadableFile(atPath: rawPath)
    else {
      throw AttachmentPreparationError.unreadableFile(label)
    }

    let resolvedFile = url.resolvingSymlinksInPath().standardizedFileURL.path(percentEncoded: false)
    let formatted: String
    if let projectCwd, !projectCwd.isEmpty {
      let resolvedRoot = URL(filePath: projectCwd).resolvingSymlinksInPath().standardizedFileURL.path(percentEncoded: false)
      let prefix = resolvedRoot.hasSuffix("/") ? resolvedRoot : resolvedRoot + "/"
      if resolvedFile.hasPrefix(prefix) {
        let relative = String(resolvedFile.dropFirst(prefix.count))
        formatted = relative.isEmpty ? resolvedFile : relative
      } else {
        formatted = resolvedFile
      }
    } else {
      formatted = resolvedFile
    }

    var trimmed = formatted.trimmingCharacters(in: .whitespacesAndNewlines)
    if isDir.boolValue, trimmed != "/", !trimmed.hasSuffix("/") {
      trimmed += "/"
    }
    guard !trimmed.isEmpty,
      trimmed.count <= AttachmentLimits.maxFilePathChars,
      !trimmed.unicodeScalars.contains(where: { $0.value < 0x20 })
    else {
      throw AttachmentPreparationError.invalidFilePath(label)
    }
    return trimmed
  }

  private static func base64Length(forByteCount bytes: Int) -> Int {
    ((bytes + 2) / 3) * 4
  }

  private static func wireMediaType(forUTType identifier: String?) -> MessageImage.MediaType? {
    guard let identifier else { return nil }
    if identifier == UTType.png.identifier { return .imagePng }
    if identifier == UTType.jpeg.identifier { return .imageJpeg }
    if identifier == UTType.gif.identifier { return .imageGif }
    if identifier == UTType.webP.identifier { return .imageWebp }
    return nil
  }

  private static func renderedImage(
    from source: CGImageSource,
    fallback: CGImage,
    maxSide: Int,
    orientation: Int
  ) -> CGImage {
    if max(fallback.width, fallback.height) <= maxSide, orientation == 1 {
      return fallback
    }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: maxSide,
    ]
    if let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) {
      return thumbnail
    }
    return scaledCGImage(fallback, maxSide: maxSide) ?? fallback
  }

  private static func scaledCGImage(_ image: CGImage, maxSide: Int) -> CGImage? {
    let longest = max(image.width, image.height)
    guard longest > maxSide, maxSide > 0 else { return image }
    let scale = Double(maxSide) / Double(longest)
    let width = max(1, Int((Double(image.width) * scale).rounded()))
    let height = max(1, Int((Double(image.height) * scale).rounded()))
    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    guard let context = CGContext(
      data: nil,
      width: width,
      height: height,
      bitsPerComponent: 8,
      bytesPerRow: 0,
      space: colorSpace,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return nil }
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return context.makeImage()
  }

  private static func flattenedOpaqueImage(from image: CGImage) -> CGImage? {
    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    guard let context = CGContext(
      data: nil,
      width: image.width,
      height: image.height,
      bitsPerComponent: 8,
      bytesPerRow: 0,
      space: colorSpace,
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ) else { return nil }
    context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: image.width, height: image.height))
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    return context.makeImage()
  }

  private static func encodeCGImage(_ image: CGImage, type: String, quality: Double?) -> Data? {
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data as CFMutableData, type as CFString, 1, nil) else {
      return nil
    }
    var properties: [CFString: Any] = [:]
    if let quality {
      properties[kCGImageDestinationLossyCompressionQuality] = quality
    }
    CGImageDestinationAddImage(destination, image, properties.isEmpty ? nil : (properties as CFDictionary))
    guard CGImageDestinationFinalize(destination) else { return nil }
    return data as Data
  }
}
