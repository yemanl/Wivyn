# Native desktop technical PoC

Issue #9 validates a native Rust/GPUI window connected to the existing Node.js, TypeScript and Pi Durable engine. The engine owns SQLite. The desktop exchanges bounded, versioned JSON-lines over its child's private stdin/stdout. This package is a technical proof with no product visual design or app distribution.

## Build on macOS ARM64

Use Node.js 22.22.3, pnpm 10.6.0 and Rust 1.98.1. The Rust toolchain file pins Rust; Cargo.lock pins dependency resolution. Install Xcode with the macOS SDK and select its developer directory. The reference run uses `/Applications/Xcode-beta.app/Contents/Developer`; adapt this path to your installation.

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build
cd apps/desktop
cargo fmt --check
cargo test --locked
cargo build --release --locked
```

Both `gpui` and `gpui_platform` use the official Zed revision `c403bc6af644cd0ab60c90045ac6dc3436218809`. The platform enables `font-kit` for glyph rendering and `runtime_shaders` for runtime Metal shader compilation. Its default platform features are disabled.

An initial build with ahead-of-time shaders failed because Xcode could not locate the Metal compiler and requested the Metal Toolchain component. This PoC enables upstream `runtime_shaders` to bypass that build-time compiler dependency. It still requires a working macOS Metal runtime and SDK. If you disable this feature, install the Metal Toolchain through Xcode or `xcodebuild -downloadComponent MetalToolchain` and verify your selected Xcode. Do not replace the pinned GPUI source with a fork to resolve this failure.

## Run without live model credentials

After building both packages, return to the repository root:

```sh
node scripts/desktop-demo.mjs
```

The demo starts a deterministic local fake provider and the actual Pi Durable engine, then opens the release desktop binary. It prints the synthetic temporary data directory. Use Submit, Refresh and Graceful restart to inspect durable admission and the persisted answer. To reopen the same demo history after exiting:

```sh
node scripts/desktop-demo.mjs --data /absolute/path/printed/by/the/demo
```

The launcher checks its synthetic-data marker and temporary-root boundary and refuses an existing ownership lock. It retains synthetic SQLite data outside the repository. A stale lock after SIGKILL requires manual owner verification; the desktop never removes it automatically.

For a keyless engine, provide an explicit trusted Node executable and an isolated data directory:

```sh
WIVYN_POC_NODE=/absolute/path/to/node \
WIVYN_POC_DATA=/absolute/path/to/isolated/data \
apps/desktop/target/release/wivyn-desktop
```

The window reports `not_configured` when the engine has no provider configuration. Optional `WIVYN_POC_ENGINE_ENV` names an absolute engine env-file path. The Rust host passes that path directly to Node; it does not load provider secrets. The host clears the inherited child environment except HOME, TMPDIR, LANG and LC_ALL. See [engine configuration](../engine/README.md).

## Native input and verification

The editable field uses GPUI's native input handler with UTF-16 composition offsets. Enter inserts a newline and never submits. Commit the IME composition before clicking Submit. Admission clears the field only when its contents still match the submitted text. A refusal or disconnected engine preserves the field.

The field supports arrow movement, Home/End, Shift+Left/Right selection, mouse selection, Backspace/Delete, Command+A/C/X/V and the macOS character palette through Control+Command+Space. Clipboard content preserves emoji and newlines. Scroll vertically inside the field for additional lines. Click the field to restore keyboard focus.

For repeatable manual checks, type Pinyin, inspect composition, commit with Enter, verify that no submission occurred, add a newline, paste Chinese and emoji, select/copy/cut/paste, delete a grapheme, resize the window, then submit. Use a synthetic message and Refresh after the answer completes. Select Synthetic 1,000 or Synthetic 10,000 for the local virtualized-list fixture; Persisted returns to engine history.

The current manual IME check covers the installed Doubao Pinyin input method only. Final controlled Pinyin attempts yielded Latin text; stable Chinese candidate placement and commit were not established. The candidate popup itself was not captured. Other Chinese input methods require separate verification. Evidence is under [Issue #9 evidence](../../docs/evidence/issue-9/).

## Measurement and remaining limitations

Run `python3 scripts/desktop-benchmark.py --help` from the repository root for release-process-tree measurements. `WIVYN_POC_METRICS` enables duration-only CSV output. Input edit to next frame, launch to next frame and scroll frame intervals are GPUI callback proxies, not physical display latency. No input text enters the metric file.

- The custom input and buttons do not expose accessibility nodes. Keyboard editing works, but screen-reader navigation and button keyboard activation are incomplete.
- Input has explicit newline layout without soft wrapping or automatic caret scrolling. Long lines can extend beyond the viewport.
- Message rows have a fixed height with clipped overflow. Long persisted content needs a separate rendering gate before product use.
- The PoC has one persisted conversation and manual snapshot refresh. It does not implement streaming, tools, plugins or multi-conversation navigation.
- Only macOS ARM64 has reference verification. There is no bundled Node runtime, `.app`, installer, signing or notarization.

These limits belong in the Go/No-Go decision. A passing build does not establish an installable or accessible product.
