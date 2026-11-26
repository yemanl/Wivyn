import AppKit
import AVFoundation
import Foundation
import ScreenCaptureKit

/// Records a single macOS window by CGWindowID via ScreenCaptureKit (`desktopIndependentWindow`),
/// capturing at native 60fps Retina resolution even while the window sits behind other apps (zero focus steal).
/// Usage: record-window <window_id> <output.mp4>
/// Send SIGINT or SIGTERM to cleanly finalize the MP4 and exit.
final class WindowRecorder: NSObject, SCRecordingOutputDelegate, @unchecked Sendable {
  let windowId: CGWindowID
  let outputURL: URL
  private var stream: SCStream?
  private var recordingOutput: SCRecordingOutput?
  private let finishedSemaphore = DispatchSemaphore(value: 0)
  private var stopping = false

  init(windowId: CGWindowID, outputURL: URL) {
    self.windowId = windowId
    self.outputURL = outputURL
  }

  func start() async throws {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    guard let target = content.windows.first(where: { $0.windowID == windowId }) else {
      throw NSError(domain: "record-window", code: 404, userInfo: [NSLocalizedDescriptionKey: "Window \(windowId) not found"])
    }

    let filter = SCContentFilter(desktopIndependentWindow: target)
    let config = SCStreamConfiguration()
    // Capture at clean 2x Retina even dimensions (required by H.264 yuv420p)
    let scale = max(1, Int(filter.pointPixelScale.rounded()))
    let rawW = Int(target.frame.width.rounded()) * scale
    let rawH = Int(target.frame.height.rounded()) * scale
    config.width = max(2, rawW - (rawW % 2))
    config.height = max(2, rawH - (rawH % 2))
    config.minimumFrameInterval = CMTime(value: 1, timescale: 60)
    config.showsCursor = false
    config.capturesAudio = false
    config.queueDepth = 6

    if FileManager.default.fileExists(atPath: outputURL.path) {
      try? FileManager.default.removeItem(at: outputURL)
    }

    let recConfig = SCRecordingOutputConfiguration()
    recConfig.outputURL = outputURL
    recConfig.outputFileType = .mp4
    recConfig.videoCodecType = .h264

    let recOut = SCRecordingOutput(configuration: recConfig, delegate: self)
    let scStream = SCStream(filter: filter, configuration: config, delegate: nil)
    try scStream.addRecordingOutput(recOut)
    try await scStream.startCapture()

    self.stream = scStream
    self.recordingOutput = recOut
    FileHandle.standardOutput.write(Data("RECORDING_STARTED \(config.width)x\(config.height)\n".utf8))
  }

  func stop() {
    guard !stopping else { return }
    stopping = true
    Task {
      if let stream = self.stream {
        if let recOut = self.recordingOutput {
          try? stream.removeRecordingOutput(recOut)
        }
        try? await stream.stopCapture()
      }
    }
  }

  func waitUntilFinished() {
    _ = finishedSemaphore.wait(timeout: .now() + 8.0)
  }

  func recordingOutputDidFinishRecording(_ recordingOutput: SCRecordingOutput) {
    finishedSemaphore.signal()
  }

  func recordingOutput(_ recordingOutput: SCRecordingOutput, didFailWithError error: Error) {
    FileHandle.standardError.write(Data("RECORDING_ERROR \(error.localizedDescription)\n".utf8))
    finishedSemaphore.signal()
  }
}

guard CommandLine.arguments.count >= 3,
      let wid = UInt32(CommandLine.arguments[1]) else {
  FileHandle.standardError.write(Data("Usage: record-window <window_id> <output.mp4>\n".utf8))
  exit(2)
}

let _ = NSApplication.shared
let outputURL = URL(fileURLWithPath: CommandLine.arguments[2])
let recorder = WindowRecorder(windowId: CGWindowID(wid), outputURL: outputURL)

signal(SIGINT, SIG_IGN)
signal(SIGTERM, SIG_IGN)

let sigIntSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
let sigTermSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
let handleStop = {
  recorder.stop()
  DispatchQueue.global().async {
    recorder.waitUntilFinished()
    exit(0)
  }
}
sigIntSrc.setEventHandler(handler: handleStop)
sigTermSrc.setEventHandler(handler: handleStop)
sigIntSrc.resume()
sigTermSrc.resume()

Task {
  do {
    try await recorder.start()
  } catch {
    FileHandle.standardError.write(Data("START_FAILED \(error.localizedDescription)\n".utf8))
    exit(1)
  }
}

RunLoop.main.run()
