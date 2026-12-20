import Foundation
import Testing
import WivynKit

@Test func channelResolutionAndSkillDraftFollowActiveChannel() {
  let userHome = "/Users/tester"
  let repo = URL(filePath: "/Users/tester/Developer/Wivyn")

  let stable = AppChannel.resolve(
    bundleIdentifier: "app.wivyn.Wivyn",
    infoDictionary: ["CFBundleShortVersionString": "0.1.0"],
    environment: [:],
    userHome: userHome,
    repositoryRoot: repo
  )
  #expect(stable.channel == .stable)
  #expect(stable.homeURL.path == "/Users/tester/.wivyn")
  #expect(stable.dataDirectoryURL.path == "/Users/tester/Library/Application Support/Wivyn")
  #expect(stable.displayHome == "~/.wivyn")
  #expect(stable.displayDataDirectory == "~/Library/Application Support/Wivyn")
  #expect(stable.version == "0.1.0")
  #expect(AppChannel.skillCreationDraft(skillsDisplayPath: stable.skillsDisplayPath).contains("~/.wivyn/skills"))

  let nightly = AppChannel.resolve(
    bundleIdentifier: "app.wivyn.Wivyn.nightly",
    infoDictionary: ["CFBundleShortVersionString": "0.1.0", "WivynGitSHA": "abc1234"],
    environment: [:],
    userHome: userHome,
    repositoryRoot: repo
  )
  #expect(nightly.channel == .nightly)
  #expect(nightly.homeURL.path == "/Users/tester/.wivyn-nightly")
  #expect(nightly.dataDirectoryURL.path == "/Users/tester/Library/Application Support/Wivyn Nightly")
  #expect(nightly.displayHome == "~/.wivyn-nightly")
  #expect(nightly.version == "0.1.0-nightly.abc1234")
  let nightlyDraft = AppChannel.skillCreationDraft(skillsDisplayPath: nightly.skillsDisplayPath)
  #expect(nightlyDraft.contains("~/.wivyn-nightly/skills"))
  #expect(!nightlyDraft.contains("~/.wivyn/skills"))

  let dev = AppChannel.resolve(
    bundleIdentifier: "app.wivyn.Wivyn.dev",
    infoDictionary: ["CFBundleShortVersionString": "0.1.0"],
    environment: [:],
    userHome: userHome,
    repositoryRoot: repo
  )
  #expect(dev.channel == .dev)
  #expect(dev.homeURL.path == "/Users/tester/.wivyn-dev")
  #expect(dev.dataDirectoryURL.path == "/Users/tester/Developer/Wivyn/data")
  #expect(AppChannel.skillCreationDraft(skillsDisplayPath: dev.skillsDisplayPath).contains("~/.wivyn-dev/skills"))
}

@Test func sanitizedCoreEnvironmentClearsWebAndProviderKeysAndSetsLegacyMigrationOnlyForStable() {
  let userHome = "/Users/tester"
  let legacy = URL(filePath: "/Users/tester/Developer/Wivyn/data")
  let baseEnv: [String: String] = [
    "WIVYN_CLEAR_PROVIDER_ENV": "1",
    "WIVYN_MODEL_ENABLED": "1",
    "WIVYN_MODEL_API_KEY": "secret-model",
    "WIVYN_WEB_API_KEY": "secret-web",
    "WIVYN_BRAVE_API_KEY": "secret-brave",
    "WIVYN_TAVILY_API_KEY": "secret-tavily",
    "WIVYN_EXA_API_KEY": "secret-exa",
    "WIVYN_SEARXNG_BASE_URL": "https://searx.invalid",
    "NODE_OPTIONS": "--inspect",
    "NODE_PATH": "/tmp/custom-node-path",
  ]

  let nightlyPaths = AppChannel.resolve(
    bundleIdentifier: "app.wivyn.Wivyn.nightly",
    infoDictionary: nil,
    environment: [:],
    userHome: userHome
  )
  let nightlyEnv = AppChannel.sanitizedCoreEnvironment(base: baseEnv, paths: nightlyPaths, legacyCheckoutDataURL: legacy)
  #expect(nightlyEnv["WIVYN_WEB_API_KEY"] == nil)
  #expect(nightlyEnv["WIVYN_MODEL_API_KEY"] == nil)
  #expect(nightlyEnv["WIVYN_BRAVE_API_KEY"] == nil)
  #expect(nightlyEnv["NODE_OPTIONS"] == nil)
  #expect(nightlyEnv["NODE_PATH"] == nil)
  #expect(nightlyEnv["WIVYN_CHANNEL"] == "nightly")
  #expect(nightlyEnv["WIVYN_HOME"] == "/Users/tester/.wivyn-nightly")
  #expect(nightlyEnv["WIVYN_DATA_DIRECTORY"] == "/Users/tester/Library/Application Support/Wivyn Nightly")
  #expect(nightlyEnv["WIVYN_LEGACY_DATA_DIRECTORY"] == nil)

  let stablePaths = AppChannel.resolve(
    bundleIdentifier: "app.wivyn.Wivyn",
    infoDictionary: nil,
    environment: [:],
    userHome: userHome
  )
  let stableEnv = AppChannel.sanitizedCoreEnvironment(base: [:], paths: stablePaths, legacyCheckoutDataURL: legacy)
  #expect(stableEnv["WIVYN_CHANNEL"] == "stable")
  #expect(stableEnv["WIVYN_LEGACY_DATA_DIRECTORY"] == "/Users/tester/Developer/Wivyn/data")
}

@Test func uitestBundleOverridesInheritedStableChannel() {
  let merged = AppChannel.mergingUITestArguments(
    ["Wivyn", "-wivynHome", "/tmp/h", "-wivynDataDirectory", "/tmp/d"],
    into: ["WIVYN_CHANNEL": "stable"],
    bundleIdentifier: "app.wivyn.Wivyn.uitest"
  )
  #expect(merged["WIVYN_CHANNEL"] == "uitest")
  #expect(merged["WIVYN_ISOLATED_TEST"] == "1")
}
