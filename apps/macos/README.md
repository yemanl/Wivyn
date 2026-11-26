# apps/macos

The native macOS app ([ADR-0019](../../docs/DECISIONS/0019-native-core.md)). It starts the core as a child process and talks to it only through the protocol, over the core's stdin and stdout ([PROTOCOL](../../docs/PROTOCOL.md#the-channel-wivyn-92)).

| Path | Holds |
| --- | --- |
| `Wivyn.xcodeproj` | The `Wivyn` app target (`Debug` / `Release` / `Nightly` / `UITest` configurations) and the shared `Wivyn` scheme. The target uses a synchronized folder (`Wivyn/`), so adding a file needs no project edit |
| `Wivyn/` | The app: `WivynApp.swift` (entry), `Session.swift` (the live connection and what the window shows), `CoreCommand.swift` (how the core is started), `Theme.swift` (the 藤雾 tokens every view takes its colours and sizes from), the views, and `DesignFixtures.swift` |
| `Wivyn/ContentView.swift` | The window shell: one canvas carries the bottom mist beneath the sidebar and the inset page's rounded corners. The floating sidebar uses the same canvas inside its rounded container. The title strip centres the title over the page |
| `Wivyn/ConversationTitle.swift`, `Wivyn/TitleMist.metal` | The open conversation's title: New York italic and Kaiti on a lacquer shuttle with pointed, brush-stroke ends and wisteria ink sealed in them, drawn by a Metal shader, which carries the run's state (thinking, replying, ended, failed). The app's `-snapshot` does not capture shader effects; check it with a real screen capture |
| `Wivyn/Sidebar.swift` | The sidebar, one row per conversation: search and a new conversation on one line, a line for what Wivyn is working on now, then each project as a heading over its conversations (five, then the rest on request) and the loose ones under 最近; a pinned conversation stays in its group and rises to its top. A working row carries the 10.8-second 藤序 vine loop; an unseen ended run carries a still `O`; the selection's fill slides between rows. Project headings create bound conversations and hold the project menu; chat menus pin, rename and archive. Search includes archived history. Expanded projects survive relaunch. Its texture: wisteria icons that bounce under the pointer, shortcuts as keycaps, section labels in a serif, project names and counts in the italic voice the title uses (`Typeface` in `Theme.swift`), a lightly pressed seal (a hairline frame in the project's colour around its initial), the open conversation as a lifted slip of paper, each row's last-update time, and the window canvas's mist at the foot |
| `Wivyn/SidebarWorkIndicator.swift`, `Wivyn/SidebarWorkGeometry.swift` | The sidebar's shared animation clock and authored vector curves: a W curls into the wisteria icon, opens its staggered petals, unthreads and returns. Filled pressure outlines retain tapered tips with an optical hairline at 24 × 28 pt. A silver highlight with a violet tail follows the pressure outlines by arc length, reaching the petals at offset times. Only the marks redraw; the clock pauses in background windows or when the sidebar is hidden, and Reduce Motion holds a still W |
| `Wivyn/Wisteria.swift`, `Wivyn/Wisteria.json`, `Wivyn/Pages.swift` | The pages with nothing to read on them. `Wisteria.swift` sets the ASCII wisteria (the 372 × 125 art with a tone per cell in `Wisteria.json`, from the WIVYN-48 backdrop) into a bitmap once and moves its rows as layers: growing while the core starts, alive on a new conversation, grey and still when the core is lost. `Pages.swift` has the words under it: the new conversation, the core starting, the core gone with its restart |
| `Wivyn/MindPage.swift`, `Wivyn/MindChrome.swift`, `Wivyn/MindThread.swift`, `Wivyn/MindThreadDock.swift`, `Wivyn/MindPortrait.swift`, `Wivyn/MindMemory.swift`, `Wivyn/MindMemoryDetail.swift`, `Wivyn/MindPrune.swift`, `Wivyn/MindPruneDetail.swift`, `Wivyn/MindStore.swift`, `Wivyn/MindStore+Prune.swift`, `Wivyn/MindWords.swift`, `Wivyn/DesignFixtures+Mind.swift` | Her mind studio ([design](../../docs/design/README.md#the-mind-page)): four airy, high-density facets aligned on a 900pt framed canvas — 脉络 (inline 14-day mood beads, collapsible journal search, smart-folding days beside borderless hairline concerns & explorations), 自画像 (narrative, relationship & borderless typographic disposition index), 记忆 (slim 2-row index with scope/history menu, batch forget dock & context menus beside a weightless reading dossier with breadcrumbs, links & collapsible evidence), and 修枝 (matching timeline & borderless before/after change ledger, sleep nights, reverts & visibility events) |
| `Wivyn/Motion.swift`, `Wivyn/Controls.swift`, `Wivyn/MotionLab.swift` | How things move ([design](../../docs/design/README.md#motion)): the steps every animation takes, the mist things arrive out of, the haze under the pointer and the slip that stretches to the selection; the buttons, switch, choice, field, form sheet and send seal built on them; and the sample page that shows each in every state |
| `Wivyn/Prose.swift`, `Wivyn/ProseBlocks.swift` | A reply's words: the TextKit 2 text view with its typesetter, and the code block and table views that stand in it |
| `Wivyn/TraceView.swift`, `Wivyn/Cards.swift` | A run of tool calls as one line with its steps and their output behind it; the question and plan cards, the failed and stopped notes, the task list on the composer |
| `Wivyn/AgentParticleGeometry.swift`, `Wivyn/AgentWorkIndicator.swift`, `Wivyn/AgentWorkClock.swift`, `Wivyn/TraceActivity.swift` | 凝星 V · 浮游 for live reasoning and tools: 820 persistent particles move through five volumes in an independent 18.8-second loop, with layered gathering and scattering, a silver sweep and local glints. The 24pt drawing stays centred in the trace header's original 18pt slot, including when expanded; a fine flow reaches the active row and a reflection crosses its tool symbol. Each trace owns a clock that preserves its phase across expansion and pauses when inactive, hidden or ended. Reduce Motion holds a still particle field |
| `WivynKit/Sources/WivynKit/Trace.swift` | A tool call as the trace reads it: its kind, state, target and counts, and its output parsed (diff, search hits, web results) |
| `WivynKit/Sources/WivynKit/ConversationLive.swift`, `WivynKit/Sources/WivynKit/AttachmentPreparation.swift` | Live turn, session recovery, interactive card and attachment state machines: `SessionGenerationFence` (connection and selection generation fencing), `CoreSupervisor` (serialized `Core` shutdown before replacement so `engine.lock` never races), `ActivityStreamTracker` (`streamId`/`seq`/`snapshotGeneration` validation and resync), `TranscriptState` (calibrating `conversations.snapshot` with bounded `activity` and `before` cursor pagination), `WaitingAsk` and `ConversationInteractionState` (`ask.answer` option/`allowText`/length validation, Core-backed confirmation and `plan.set` + pinned-`requestId` `plan_ready` execution), `AttachmentPreparation` (picker/drop/paste image resizing within `IMAGE_LIMITS`, PNG/JPEG/GIF/WebP normalization, blind-model checks, and project-relative/external file & directory path formatting), and `ConversationSubmissionState` (per-conversation text/attachment draft ownership, attachment-only sends, single-flight dedupe, lost-ACK idempotent retry and failed-turn rerun) |
| `Wivyn/Composer.swift`, `Wivyn/ComposerInput.swift`, `Wivyn/ComposerPanels.swift` | The composer: the sheet, its tray and foot; the AppKit text view under it (Return, input methods, paste, what the caret's word asks for); the floating panels (model, context, project, suggestions), the thinking meter and scale, and the model marks |
| `Wivyn/SettingsShell.swift`, `Wivyn/SettingsGeneral.swift`, `Wivyn/SettingsModels.swift`, `Wivyn/SettingsTools.swift`, `Wivyn/SettingsStore.swift` | Settings as a page of the window (WIVYN-98): the sections in the sidebar's place and the parts every settings page is built from, with 通用, 外观; 模型 and its provider form; Skills, MCP and 联网; and the store they read and change, on sample data or through the core. Model uses include conversation titles and post-turn introspection (`mind`); changing either preserves the other slot |
| `Wivyn/Assets.xcassets/AppIcon.appiconset`, `AppIconNightly.appiconset` | The owner's purple wisteria artwork as the Stable/Dev app icon (`AppIcon`) and its 漆夜 midnight-lacquer crescent variant (`AppIconNightly`) for `Nightly`, with transparent outer corners and all macOS sizes (16–1024 pixels) |
| `Wivyn/Assets.xcassets/Models` | The model makers' own marks as SVG, from [lobe-icons](https://github.com/lobehub/lobe-icons) (`@lobehub/icons-static-svg` 1.102.0, MIT), with arc commands respaced so CoreSVG reads them. Each is its owner's trademark, used only to name that owner's models |
| `WivynKit/` | A local Swift package with everything testable without a window |
| `WivynKit/Sources/WivynKit/Markdown.swift` | Markdown into the blocks the typesetter lays out, and the mending of text that is still arriving |
| `WivynKit/Sources/WivynKit/Core.swift` | The core process: typed `call`, `events`, `close` |
| `WivynKit/Sources/WivynKit/Wire.swift` | `Method`, `Event`, `CoreError` and the JSON helper types the generated code uses |
| `WivynKit/Sources/WivynKit/Protocol.generated.swift` | Every schema, method and event of `packages/protocol` as Swift types, under `Modules.<Module>.<Method>`. Generated by `pnpm swift`; never edit it |
| `../../scripts/gui-smoke.ts` | Background native GUI smoke suite (`pnpm smoke:gui`) driven by `cua-driver`: launches the isolated `UITest` `Wivyn.app` (`app.wivyn.Wivyn.uitest`) and real `Core` child process in the background against a loopback OpenAI-compatible fixture server in temporary `home`, `data` and `cwd` directories; one of her explorations is seeded between launches through a test core, since a real one waits for a night of sleep |

## Running

### First-time prerequisites

1. **Xcode & Metal Toolchain** (macOS 27+, Xcode 27+): building `TitleMist.metal` requires Xcode's Metal Toolchain:

   ```bash
   xcodebuild -downloadComponent MetalToolchain
   ```

2. **Node.js `22.22.3`**: development builds resolve `node` in order from `WIVYN_NODE`, the pinned fnm installation (`~/.local/share/fnm/node-versions/v22.22.3/installation/bin/node`), `PATH`, `/opt/homebrew/bin/node`, or `/usr/local/bin/node`. Set `WIVYN_NODE=/abs/path/to/node` if your Node `22.22.3` binary lives elsewhere.

3. **Build the core and workspace packages** from the repository root (development builds spawn `apps/core/dist/main.js` over stdio; `pnpm app:stable` and `pnpm app:nightly` bundle a verified `node` `22.22.3` binary and production `core` closure inside `.app/Contents/Resources/`, sign inside-out, and stage atomic installation into `/Applications/Wivyn.app` or `/Applications/Wivyn Nightly.app`):

   ```bash
   pnpm install
   pnpm build
   ```

### Real mode vs. sample mode (`-design NO` vs. `-design YES`)

| Mode | Flag | Behaviour |
| --- | --- | --- |
| **Real mode** (default) | omitted or `-design NO` | Starts the real `Core` child process under the active channel ([ADR-0020](../../docs/DECISIONS/0020-packaging-and-channels.md)): packaged `Release` (`app.wivyn.Wivyn`, Stable) and `Nightly` (`app.wivyn.Wivyn.nightly`) run their bundled `Contents/Resources/bin/node` + `Contents/Resources/core/dist/main.js` with bounded login-shell `PATH` recovery (`LoginEnvironment.swift`); `Debug` (`app.wivyn.Wivyn.dev`) spawns `<repo>/apps/core/dist/main.js` on `~/.wivyn-dev` and `<repo>/data`. Run `pnpm app:stable` / `pnpm app:nightly` to install self-contained bundles into `/Applications`, and `pnpm nightly:seed` for the Owner-operated one-way home and mind snapshot export into Nightly |
| **Sample mode** | `-design YES` | Never starts or contacts `Core`, and never touches `~/.wivyn` or `data/`. Renders local sample fixtures (`DesignFixtures.swift`) for visual and motion review only |

### Launching in real mode

- **From Xcode**:

  ```bash
  open apps/macos/Wivyn.xcodeproj
  ```

  Select the shared **`Wivyn`** scheme (`My Mac`), verify `-design YES` is **not** enabled under *Edit Scheme → Run → Arguments*, and press **⌘R**. On a fresh channel without `<WIVYN_HOME>/config.json` or `WIVYN_MODEL_*`, click **配置模型** on the start page (or press **⌘,** → **模型** → **添加服务商**), fill in an OpenAI-compatible provider (or local Ollama), click **获取模型** and **测试连接**, then **保存**.

- **From the command line**:

  ```bash
  pnpm build
  xcodebuild -project apps/macos/Wivyn.xcodeproj -scheme Wivyn -configuration Debug build
  APP_PATH="$(xcodebuild -project apps/macos/Wivyn.xcodeproj -scheme Wivyn -configuration Debug -showBuildSettings | awk -F ' = ' '/TARGET_BUILD_DIR/ {dir=$2} /FULL_PRODUCT_NAME/ {name=$2} END {print dir "/" name}')"
  open "$APP_PATH" --args -design NO
  ```

  To launch with custom `WIVYN_NODE`, `WIVYN_HOME`, or `WIVYN_DATA_DIRECTORY` from a shell, invoke the binary directly (`"$APP_PATH/Contents/MacOS/Wivyn" -design NO`).

### Design review flags (`-design YES` only)

To look at the design without a model, launch with sample data: `open "$APP_PATH" --args -design YES`. Nothing in that mode reaches the core. `-conversation N` opens on one sample: 0 a coding run that works while you watch, 1 web lookups and a question waiting for an answer, 3 every kind of block and then a reply arriving, 4 a stopped turn and a failed one, 5 a plan to start. `-expand YES` opens every trace and step. `-page new|starting|failed|lost` opens on a page without a transcript: a new conversation, the core starting, the core that never came up, the core that exited (重新启动 there plays a start and comes up). `-composer long|files|mention|command|project|context|model|thinking` opens the composer on one of its states. `-page settings -section general|appearance|models|skills|mcp|web|motion` opens a second-level page (`motion` is the motion sample page: the app's controls in every state, with a bar that slows them down; on sample data only); `-sheet provider|mcp` opens a settings form part way through, `-skill <name>` one Skill, `-sheet rewind` the rewind sheet over the sample conversation. `-page mind -mind empty|first|long|events|sleeping|exploring -facet thread|memory|prune` opens her mind page on one of its sample states (`-node <id>` or `-node none` picks the memory shown); `-presence none` leaves the new-conversation page without the line she woke up with. On sample data a sent message plays out a short turn, so sending and stopping can be felt. A debug build also takes `-snapshot <name> -after <seconds>`: it writes the window to `<name>.png` in the temporary folder, prints the path and quits, so a review needs no screen. The theme is chosen in 设置 (⌘,) → 外观: follow the system, light or dark. `-look light|dark` on the command line opens the app in that theme without changing the choice.

## Checks

After changing a schema in `packages/protocol`, run `pnpm swift`; `pnpm test` fails while the generated file is stale. `WivynKit` tests drive the real core over stdio, and `pnpm smoke:gui` drives the real `Wivyn.app` + `Core` child process in the background via `cua-driver` against an isolated loopback fixture server without stealing focus or touching `~/.wivyn` or `data/`:

```bash
pnpm build && (cd apps/macos/WivynKit && swift test)
```

```bash
xcodebuild -project apps/macos/Wivyn.xcodeproj -scheme Wivyn build
```

```bash
pnpm smoke:gui
```

No third-party Swift packages: each needs the owner's approval first.

The old file-memory page, store, project menu and sidebar entry are removed (WIVYN-150). The native mind page is live through the protocol in all three facets (WIVYN-172–175, WIVYN-221).

`rewind.apply` accepts optional `eraseMind` (default false); generated Swift carries the field. The core journals the choice and coordinates mind effects after restoring/forking. The rewind sheet exposes the switch, off by default (WIVYN-175).

Explorations open read-only without a composer or rewind/retry actions; evidence navigation loads older pages until the referenced turn is visible. Changeset kinds come from the core and are rendered in Chinese. A waking line is acknowledged only when the blank page actually shows it. Owner acceptance in the running app remains the release gate; see the [0.3.0 checklist](../../docs/RELEASE-030.md).
