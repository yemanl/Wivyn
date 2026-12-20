# First launch on a Mac

Use the project's macOS and Xcode 27 development setup. Install Node 22+ (22.22.3 for packaged
builds) and pnpm 10.6.0 as declared in [package.json](../../package.json). Run commands from the
checkout root.

## See the window without a model

1. If Xcode lacks the Metal compiler, run `xcodebuild -downloadComponent MetalToolchain`.
2. Install dependencies and build the TypeScript packages.

   ```sh
   pnpm install --frozen-lockfile
   pnpm build
   open apps/macos/Wivyn.xcodeproj
   ```

3. Choose **Wivyn** and **My Mac**. In **Edit Scheme → Run → Arguments**, add `-design YES`.
   Press **⌘R**. The window uses [sample data](../../apps/macos/Wivyn/DesignFixtures.swift)
   without starting Core. Use this to inspect layout and motion.

## Complete a real turn

1. Stop the sample run. Disable `-design YES`, keep Debug selected and press **⌘R**.
   Debug runs the built Core from this checkout. Its [data and home](../architecture/storage.md)
   are separate from Stable.
2. [Connect a model gateway](configuration.md#connect-a-model-gateway). Use a disposable working
   directory for your first task. The agent can run commands and modify files.
3. Send a short message. Wait for the reply to settle, quit and reopen. You should be able to select
   the conversation and read the same answer.

## Enable parallel project work

Project-bound execution subagents and the full test suite need both LayerFS executables.
With Git and the Rust toolchain (Cargo) installed, run `pnpm layerfs:build`. The
[builder](../../scripts/build-layerfs.ts) fetches the current upstream branch and installs
`layerfs` and `layerfs-daemon` in `~/.wivyn/bin`. Rebuilding replaces those copies.
For an alternate location use `pnpm layerfs:build --out /absolute/path` and set
`WIVYN_LAYERFS_BIN` and `WIVYN_LAYERFS_DAEMON` to the respective executable paths.
See [parallel tasks](../architecture/conversations.md#child-work).

## If startup fails

- Missing Core entry or old behavior after a TypeScript change? Run `pnpm build` again.
- Node unavailable in Xcode? Set `WIVYN_NODE` to the absolute Node executable in the scheme's environment.
- Unexpected sample conversations? Check Run arguments. An empty real channel is normal on first launch.
- Store already in use? Check [directory ownership](../architecture/storage.md#when-core-cannot-open).
