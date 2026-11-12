import AppKit
import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
import WivynKit

private let attachmentRepoRoot = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../..").standardized

private func makeAttachmentCoreCommand(root: URL, gateway: LoopbackGateway) -> Core.Command {
  var environment = ProcessInfo.processInfo.environment
  environment["WIVYN_HOME"] = root.appending(path: "home").path
  environment["WIVYN_DATA_DIRECTORY"] = root.appending(path: "data").path
  environment["WIVYN_MODEL_ENABLED"] = "1"
  environment["WIVYN_MODEL_BASE_URL"] = gateway.baseUrl
  environment["WIVYN_MODEL_ID"] = "offline"
  environment["WIVYN_MODEL_API_KEY"] = "offline-test-key"
  let entry = attachmentRepoRoot.appending(path: "apps/core/dist/main.js").path
  return Core.Command(
    executable: URL(filePath: "/usr/bin/env"),
    arguments: ["node", entry],
    environment: environment,
    directory: root.deletingLastPathComponent()
  )
}

nonisolated(nonsending)
private func waitForAttachmentCondition(
  timeoutMs: Int = 10_000,
  _ predicate: () async throws -> Bool
) async throws {
  let attempts = max(1, timeoutMs / 25)
  for _ in 0..<attempts {
    if try await predicate() { return }
    try await Task.sleep(for: .milliseconds(25))
  }
  Issue.record("Timed out waiting after \(timeoutMs)ms")
}

private func makeSolidImageData(width: Int, height: Int, type: UTType = .png) throws -> Data {
  let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
  let context = try #require(CGContext(
    data: nil,
    width: width,
    height: height,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  ))
  context.setFillColor(CGColor(red: 0.42, green: 0.31, blue: 0.78, alpha: 1))
  context.fill(CGRect(x: 0, y: 0, width: width, height: height))
  let cgImage = try #require(context.makeImage())
  let data = NSMutableData()
  let dest = try #require(CGImageDestinationCreateWithData(data as CFMutableData, type.identifier as CFString, 1, nil))
  CGImageDestinationAddImage(dest, cgImage, nil)
  #expect(CGImageDestinationFinalize(dest))
  return data as Data
}

private func decodedPixelSize(of base64: String) throws -> (width: Int, height: Int) {
  let data = try #require(Data(base64Encoded: base64))
  let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
  let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
  return (image.width, image.height)
}

// MARK: - Preparation, resizing, pasteboard & validation unit tests

@Test func attachmentPreparationResizesOversizedImagesNormalizesPasteboardAndEnforcesLimits() throws {
  // 1. Small valid PNG keeps exact original bytes and `image/png`.
  let smallPNG = try makeSolidImageData(width: 64, height: 48, type: .png)
  let preserved = try AttachmentPreparation.encodeImageData(smallPNG, name: "small.png")
  #expect(preserved.mediaType == .imagePng)
  #expect(preserved.data == smallPNG.base64EncodedString())

  // 2. Oversized 2600x1300 image scales proportionally so longest side == 2000 (2000x1000) and stays within base64 limit.
  let oversizedPNG = try makeSolidImageData(width: 2_600, height: 1_300, type: .png)
  let resized = try AttachmentPreparation.encodeImageData(oversizedPNG, name: "wide.png")
  #expect(resized.data.count <= AttachmentLimits.maxImageBase64Chars)
  let dims = try decodedPixelSize(of: resized.data)
  #expect(dims.width == 2_000)
  #expect(dims.height == 1_000)

  // 3. TIFF screenshot bytes (as placed on macOS NSPasteboard) convert to a provider-supported inline format.
  let tiffData = try makeSolidImageData(width: 120, height: 90, type: .tiff)
  let pasteboard = NSPasteboard.withUniqueName()
  defer { pasteboard.releaseGlobally() }
  pasteboard.clearContents()
  pasteboard.setData(tiffData, forType: .tiff)
  let pastedItems = try #require(ComposerAttachment.fromPasteboard(pasteboard))
  #expect(pastedItems.count == 1)
  #expect(pastedItems[0].isImage)
  let preparedPaste = try AttachmentPreparation.prepare(pastedItems, projectCwd: nil, imagesSupported: true)
  #expect(preparedPaste.images.count == 1)
  #expect(preparedPaste.images[0].mediaType == .imagePng)

  // 4. Plain text on pasteboard is ignored by `fromPasteboard` so text input handles it directly.
  pasteboard.clearContents()
  pasteboard.setString("普通文本粘贴", forType: .string)
  #expect(ComposerAttachment.fromPasteboard(pasteboard) == nil)

  // 5. Blind model (`imagesSupported == false`) refuses image preparation with `.configureModel` action.
  #expect(throws: AttachmentPreparationError.imagesNotSupported(modelLabel: "Blind Model")) {
    _ = try AttachmentPreparation.prepare(pastedItems, projectCwd: nil, imagesSupported: false, modelLabel: "Blind Model")
  }
  let blindNotice = AttachmentPreparationError.imagesNotSupported(modelLabel: "Blind Model").composerNotice
  #expect(blindNotice.action == .configureModel)

  // 6. Corrupt image bytes and more than 4 images fail explicitly.
  #expect(throws: AttachmentPreparationError.invalidImage("bad.png")) {
    _ = try AttachmentPreparation.encodeImageData(Data("not-an-image".utf8), name: "bad.png")
  }
  let fiveImages = (0..<5).map { idx in ComposerAttachment.fromPastedImageData(smallPNG, name: "img-\(idx).png") }
  #expect(throws: AttachmentPreparationError.tooManyImages(5)) {
    _ = try AttachmentPreparation.prepare(fiveImages, projectCwd: nil, imagesSupported: true)
  }
}

@Test func submissionStateSupportsAttachmentOnlyLostAckReuseAndInvalidation() throws {
  let png = try makeSolidImageData(width: 16, height: 16, type: .png)
  let wireImage = try AttachmentPreparation.encodeImageData(png, name: "dot.png")
  let id1 = UUID()
  let id2 = UUID()

  var state = ConversationSubmissionState()
  // Empty text + no attachments cannot send.
  #expect(state.beginSend(conversationId: "conv-1") == nil)

  // Attachment-only send succeeds with `message == ""`.
  let maybeFirst = state.beginSend(
    conversationId: "conv-1",
    attachmentIds: [id1],
    images: [wireImage],
    files: ["文档 资料/说明.md"]
  )
  let first = try #require(maybeFirst)
  #expect(first.submission.message == "")
  #expect(first.submission.images?.count == 1)
  #expect(first.submission.files == ["文档 资料/说明.md"])

  // Simulate lost ACK -> retry reuses exact `requestId` and frozen `Submission`.
  state.markUncertain(first, coreLost: false)
  #expect(state.notice?.action == .retrySend)
  let maybeRetried = state.resumeUnconfirmedSendIfMatching(conversationId: "conv-1", attachmentIds: [id1])
  let retried = try #require(maybeRetried)
  #expect(retried.requestId == first.requestId)
  #expect(retried.submission == first.submission)

  // Mark uncertain again, then mutate attachments -> invalidates unconfirmed attempt and allocates a fresh `requestId`.
  state.markUncertain(retried, coreLost: false)
  state.invalidateUnconfirmedAttachmentDraftIfNeeded(currentAttachmentIds: [id1, id2])
  #expect(state.unconfirmed == nil)
  let maybeEdited = state.beginSend(
    conversationId: "conv-1",
    attachmentIds: [id1, id2],
    images: [wireImage],
    files: ["文档 资料/说明.md", "b.txt"]
  )
  let edited = try #require(maybeEdited)
  #expect(edited.requestId != first.requestId)
  let cleared = state.confirmAdmission(edited)
  #expect(cleared == Set([id1, id2]))
}

// MARK: - Real Core + LoopbackGateway end-to-end attachment delivery tests

@Test func realCoreDeliversImagesFilesDirectoriesAndAttachmentOnlySendsAcrossRestart() async throws {
  let gateway = try LoopbackGateway(replies: [
    LoopbackGateway.streamedAnswer("看到图片了。"),
    LoopbackGateway.streamedAnswer("收到全部文件附件。"),
    LoopbackGateway.streamedAnswer("斜杠命令与附件都看到了。"),
  ])
  defer { gateway.close() }

  let root = FileManager.default.temporaryDirectory.appending(path: "wivyn-attach-e2e-\(UUID().uuidString)")
  let projectDir = root.appending(path: "project")
  let docsDir = projectDir.appending(path: "文档 资料")
  let externalDir = root.appending(path: "外部 文件夹")
  try FileManager.default.createDirectory(at: docsDir, withIntermediateDirectories: true)
  try FileManager.default.createDirectory(at: externalDir, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }

  // Prepare real files on disk: Chinese + space relative file, external file, directory, large file, binary file, SVG text file, and oversized PNG.
  let chineseProjectFile = docsDir.appending(path: "需求 说明.md")
  try Data("PROJECT_CHINESE_ATTACHMENT_BODY".utf8).write(to: chineseProjectFile)

  let externalFile = externalDir.appending(path: "外部 纪要.txt")
  try Data("EXTERNAL_CHINESE_ATTACHMENT_BODY".utf8).write(to: externalFile)

  let largeFile = projectDir.appending(path: "huge.log")
  try Data(repeating: UInt8(ascii: "L"), count: 120_000).write(to: largeFile)

  let binaryFile = projectDir.appending(path: "raw.bin")
  try Data([0x00, 0x01, 0x02, 0xFF]).write(to: binaryFile)

  let svgFile = projectDir.appending(path: "icon.svg")
  try Data(#"<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>"#.utf8).write(to: svgFile)

  let droppedImageFile = projectDir.appending(path: "screenshot.png")
  try makeSolidImageData(width: 2_400, height: 1_200, type: .png).write(to: droppedImageFile)

  let pastedPNG = try makeSolidImageData(width: 32, height: 32, type: .png)

  var core: Core? = try Core(makeAttachmentCoreCommand(root: root, gateway: gateway))
  defer {
    if let running = core {
      Task { _ = await running.close() }
    }
  }

  let activeCore = try #require(core)
  // Configure both a vision model (`sees`) and a blind model (`blind`) in Core.
  _ = try await activeCore.call(
    Modules.Models.Save.self,
    ModelInput(
      providers: [
        .init(
          id: "local",
          name: "Local",
          baseUrl: gateway.baseUrl,
          enabled: true,
          apiKey: "offline-test-key",
          models: [
            .init(id: "sees", contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: true),
            .init(id: "blind", contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: false),
          ]
        )
      ],
      defaultModel: .init(provider: "local", modelId: "sees"),
      compaction: .init(enabled: true, thresholdPercent: .v85)
    )
  )

  let list = try await activeCore.call(Modules.Conversations.List.self)
  let conversationId = try #require(list.conversations.first?.conversationId)
  let updatedConversation = try await activeCore.call(
    Modules.Conversations.Update.self,
    .project(.init(conversationId: conversationId, cwd: projectDir.path(percentEncoded: false)))
  )
  let canonicalCwd = try #require(updatedConversation.project?.cwd)

  // 1. Attachment-only send with 1 dropped oversized file image + 1 pasted raw image (`message == ""`).
  let composerInfo = try await activeCore.call(Modules.Models.Composer.self, .init(conversationId: conversationId))
  #expect(composerInfo.images == true)

  let imageAttachments = [
    ComposerAttachment.fromURL(droppedImageFile),
    ComposerAttachment.fromPastedImageData(pastedPNG),
  ]
  let preparedImages = try AttachmentPreparation.prepare(
    imageAttachments,
    projectCwd: canonicalCwd,
    imagesSupported: composerInfo.images
  )
  #expect(preparedImages.images.count == 2)
  #expect(preparedImages.files.isEmpty)
  let resizedDims = try decodedPixelSize(of: preparedImages.images[0].data)
  #expect(resizedDims.width == 2_000 && resizedDims.height == 1_000)

  var subState = ConversationSubmissionState()
  let maybeImageOnlyAttempt = subState.beginSend(
    conversationId: conversationId,
    attachmentIds: imageAttachments.map(\.id),
    images: preparedImages.images,
    files: preparedImages.files
  )
  let imageOnlyAttempt = try #require(maybeImageOnlyAttempt)
  _ = try await activeCore.call(Modules.Conversations.Submit.self, imageOnlyAttempt.submission)
  let clearedImageIds = subState.confirmAdmission(imageOnlyAttempt)
  #expect(clearedImageIds == Set(imageAttachments.map(\.id)))

  try await waitForAttachmentCondition {
    let snap = try await activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
    return snap.turns.first?.status == .answered
  }

  // Verify the actual HTTP body sent to the provider had 2 `image_url` blocks and NO empty `{"type":"text","text":""}` block!
  let firstReq = try #require(gateway.recordedChatRequests().first?.json)
  let firstMessages = try #require(firstReq["messages"]?.array)
  let firstUser = try #require(firstMessages.last { $0["role"]?.string == "user" })
  let firstContent = try #require(firstUser["content"]?.array)
  #expect(firstContent.count == 2)
  #expect(firstContent.allSatisfy { $0["type"]?.string == "image_url" })

  // 2. Attachment-only send with Chinese/space relative file, external file, directory, large file, binary file, and SVG!
  let fileAttachments = [
    ComposerAttachment.fromURL(chineseProjectFile),
    ComposerAttachment.fromURL(externalFile),
    ComposerAttachment.fromURL(docsDir),
    ComposerAttachment.fromURL(largeFile),
    ComposerAttachment.fromURL(binaryFile),
    ComposerAttachment.fromURL(svgFile),
  ]
  let preparedFiles = try AttachmentPreparation.prepare(
    fileAttachments,
    projectCwd: canonicalCwd,
    imagesSupported: composerInfo.images
  )
  #expect(preparedFiles.images.isEmpty)
  #expect(preparedFiles.files.first == "文档 资料/需求 说明.md")
  #expect(preparedFiles.files.contains("文档 资料/"))
  #expect(preparedFiles.files.contains("huge.log"))
  #expect(preparedFiles.files.contains("raw.bin"))
  #expect(preparedFiles.files.contains("icon.svg"))
  #expect(preparedFiles.files.contains { $0.hasSuffix("/外部 文件夹/外部 纪要.txt") })

  let maybeFileOnlyAttempt = subState.beginSend(
    conversationId: conversationId,
    attachmentIds: fileAttachments.map(\.id),
    images: preparedFiles.images,
    files: preparedFiles.files
  )
  let fileOnlyAttempt = try #require(maybeFileOnlyAttempt)
  _ = try await activeCore.call(Modules.Conversations.Submit.self, fileOnlyAttempt.submission)
  _ = subState.confirmAdmission(fileOnlyAttempt)

  try await waitForAttachmentCondition {
    let snap = try await activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
    return snap.turns.count == 2 && snap.turns.allSatisfy { $0.status == .answered }
  }

  let secondBody = String(decoding: try #require(gateway.recordedChatRequests().dropFirst().first?.rawBody), as: UTF8.self)
  #expect(secondBody.contains("PROJECT_CHINESE_ATTACHMENT_BODY"))
  #expect(secondBody.contains("EXTERNAL_CHINESE_ATTACHMENT_BODY"))
  #expect(secondBody.contains("directory attached"))
  #expect(secondBody.contains("too large to attach"))
  #expect(secondBody.contains("binary file"))
  #expect(secondBody.contains("<circle"))

  // 3. Switch to `blind` model: image send is refused without losing text or attachments; non-image + `/skill` send works!
  let blindComposer = try await activeCore.call(
    Modules.Models.Choose.self,
    .init(conversationId: conversationId, modelId: "blind", provider: "local")
  )
  #expect(blindComposer.images == false)
  subState.setDraftText("/review 帮我看下这个需求文件")
  #expect(throws: AttachmentPreparationError.self) {
    _ = try AttachmentPreparation.prepare(
      [ComposerAttachment.fromPastedImageData(pastedPNG)],
      projectCwd: canonicalCwd,
      imagesSupported: blindComposer.images,
      modelLabel: "blind"
    )
  }
  #expect(subState.draftText == "/review 帮我看下这个需求文件")

  // Non-image file + `/skill` text succeeds even on `blind` model!
  let skillFilePrep = try AttachmentPreparation.prepare(
    [ComposerAttachment.fromURL(chineseProjectFile)],
    projectCwd: canonicalCwd,
    imagesSupported: blindComposer.images
  )
  let maybeSkillAttempt = subState.beginSend(
    conversationId: conversationId,
    attachmentIds: [UUID()],
    images: skillFilePrep.images,
    files: skillFilePrep.files
  )
  let skillAttempt = try #require(maybeSkillAttempt)
  _ = try await activeCore.call(Modules.Conversations.Submit.self, skillAttempt.submission)
  _ = subState.confirmAdmission(skillAttempt)
  #expect(subState.draftText.isEmpty)

  try await waitForAttachmentCondition {
    let snap = try await activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
    return snap.turns.count == 3 && snap.turns.allSatisfy { $0.status == .answered }
  }

  let beforeRestart = try await activeCore.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
  let ownerMessages = beforeRestart.items.compactMap { item -> TranscriptItem.Message? in
    guard case .message(let message) = item, message.role == .owner else { return nil }
    return message
  }
  #expect(ownerMessages.count == 3)
  #expect(ownerMessages[0].text == "" && ownerMessages[0].images == 2 && ownerMessages[0].files == nil)
  #expect(ownerMessages[1].text == "" && ownerMessages[1].images == nil && ownerMessages[1].files == preparedFiles.files)
  #expect(ownerMessages[2].text == "/review 帮我看下这个需求文件" && ownerMessages[2].files == ["文档 资料/需求 说明.md"])

  // 4. Restart Core and verify transcript + turns preserve `images` and `files` identically.
  _ = await activeCore.close()
  core = nil
  let reopened = try Core(makeAttachmentCoreCommand(root: root, gateway: gateway))
  core = reopened
  let afterRestart = try await reopened.call(Modules.Conversations.Snapshot.self, .init(conversationId: conversationId))
  #expect(afterRestart.turns == beforeRestart.turns)
  #expect(afterRestart.items == beforeRestart.items)

  _ = await reopened.close()
  core = nil
}
