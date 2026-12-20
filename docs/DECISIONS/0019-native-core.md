# ADR-0019: The desktop becomes a native macOS app

> **Accepted** Native macOS, stdio and fixed Core.

Status: accepted, 2026-11-13 (proposed 2026-11-09; accepted with WIVYN-86 and WIVYN-104). Supersedes [ADR-0006](0006-electron-desktop-e2e.md), [ADR-0011](0011-frontend-v2.md), [ADR-0015](0015-naming.md) and [ADR-0017](0017-trellis.md), and amends [ADR-0010](0010-lean-verification.md) and [ADR-0014](0014-v2-architecture.md). Packaging, channel isolation and signing are specified in [ADR-0020](0020-packaging-and-channels.md).

## Context

The goal of this change is the desktop's quality of feel. [PRODUCT](../PRODUCT.md) asks for an app that is light, always at hand and gracefully out of the way, where every state change, panel and message moves smoothly and nothing jumps or stalls, and where the restraint of the type, colour and spacing carries the nobility. Wivyn runs on the owner's Mac only.

Electron caps how far that can go. The window chrome is imitated: the traffic lights overlapped the main card in the first shell. Materials, vibrancy, scrolling physics, text input and menus are web approximations of what macOS gives a native app for free, and each one needs code to keep up with the system. The React layer (about 10k lines in Pergola) was rewritten a month ago and still sits on a library scaffold that [PRODUCT](../PRODUCT.md) and the owner already treat as temporary.

Three earlier choices also make a rewrite bigger than it needs to be, and are cleared out first:

- **A plugin platform for one user.** ADR-0017 made every feature a hot-replaceable Vine with switches, `requires`, `essential`, name-typed apis and contribution points. Nobody else will write Vines; Skills, the shell and MCP already let Wivyn extend itself; and a native interface cannot load plugin UI at run time anyway.
- **Poetic aliases.** ADR-0015's wisteria names (Heartwood, Pergola, Accord, Trellis, Vine, Tendril, Mien, Hiraeth, Graft, Burgeon, Vesper, Rings) have to be translated back by every reader, including the agent. The brand belongs in what the owner sees, not in module names.
- **Features beyond the core.** The owner wants the core solid before it grows. Features that are not core are pruned now and grown back later on the same skeleton, so the new app is built against a small, stable protocol.

What does not change: Pi Durable is the only agent runtime; one long-lived core process owns the harness and the only SQLite database; identity, memory and skills are files in `~/.wivyn`; the agent is not gated.

## Decision

### 1. A native macOS app

`apps/desktop` and `apps/pergola` are replaced by `apps/macos`, a SwiftUI app that drops to AppKit where SwiftUI falls short (text input, the transcript if measurements call for it, window behaviour). It renders everything itself and talks to the core only through the protocol. It owns what needs the operating system: starting and watching the core, the folder picker, opening links, the menu bar, shortcuts and windows.

The core is not rewritten. It runs as a child process of the app on a Node runtime bundled inside the app.

### 2. Feel: judged by the owner

The app is accepted when the owner, using it on their Mac, says it feels right. Nothing else signs it off: not a checklist, a test or a measurement. The points below are a starting direction drawn from earlier owner decisions, not acceptance criteria; the owner adds, drops or overrides any of them as they use the app.

- **Native frame.** Real window chrome and toolbar, the system sidebar and its materials, the Linear-like shell already chosen: a title strip with the traffic lights and a sidebar toggle that never moves, a hidden sidebar that peeks on hover and docks on click, an inset main area. The window remembers its size, position and sidebar state.
- **At hand, then gone.** A global shortcut brings Wivyn forward with the composer focused, and Escape or the same shortcut sends it back. The core is invisible while it works; only a lost connection gets a quiet line.
- **Keyboard first.** Every command is in the menu bar with a shortcut, and a command palette reaches all of them. The composer is safe with input methods (Chinese first), and takes paste and drag and drop of files and images.
- **Motion.** Every state change animates with system springs, can be interrupted midway, and follows Reduce Motion. A streaming reply grows in place: no layout jumps, no scroll fights, and selection keeps working while it streams.
- **Type.** The system font, one comfortable body size for the agent and the owner alike (about 15 pt), separated by colour and position, never by size. Code in the system monospaced font.
- **Colour.** The 藤雾 palette moves into the asset catalogue as named colours, light only. Light violet is the theme itself, not an accent on neutral grey. No colour is written outside the catalogue.
- **Own components.** The library scaffold (shadcn, AI Elements, prompt-kit) ends here. Each component is built for Wivyn from system controls and the tokens above, around one generic schema per kind (one confirmation, one tool card), never one design per case.
- **Speed.** Cold start, idle memory and scrolling a long transcript are measured in the spike against the Electron build, so a claim that the app is faster has numbers behind it. The numbers inform; they do not accept.

Design work happens in the app itself: builds the owner runs and reacts to, changed from their feedback, round after round.

### 3. One channel over stdio

The envelope from ADR-0017 stays: `Call { id, module, method, input }`, `Reply { id, ok, value | code }`, `Event { module, event, payload }`, with the same byte limits and failure codes that never carry a message. It travels as newline-delimited JSON over the child's stdin and stdout; the core logs to stderr or files, never to stdout. The app checks envelope shape and size; the core validates each method's input and output with its zod schema.

`packages/protocol` (formerly Accord) stays the single source of truth for every method and event. Swift types are generated from it (zod → JSON Schema → Swift `Codable`) by `pnpm swift` and committed, and a test fails when the committed file is stale; nobody writes a Swift mirror by hand. A feature touches three places: a core module, its protocol contract and its view.

### 4. Groundwork: a fixed core, plain names, a pruned feature set

**No plugin host.** The dynamic half of Trellis goes: user extensions and `~/.wivyn/extensions`, `~/.wivyn/vines.json`, switches, `requires`, `essential`, hot replacement, Settings → Vines, `@wivyn/vine` as a public API, and the self-written-extension module (Burgeon). Name-typed `use(name)` and contribution points stay for now, resolved once over the fixed table: they already keep modules from importing each other, and turning them into plain imports would touch every module without changing behaviour. They become plain imports only if the indirection gets in the way. Tests and evaluations leave a module out with an `off` option on the core; it is not an owner setting. What stays is the shape of a module, because pruned features need it to come back: tools with their `effect` metadata, prompt sections, Pi Durable hooks, wraps and tasks, methods and events, `start` and `stop`. One static module table in a fixed order (context first, then memory); `core/runtime` installs the modules' Pi Durable parts once, opens the harness, starts the modules and dispatches calls. A behaviour that can be turned off, such as automatic titles, is an ordinary setting of its module.

**Plain names.** The glossary is deleted:

| Was | Now |
| --- | --- |
| Heartwood | `apps/core`, the core process ("核心服务" in the interface) |
| Pergola | `apps/macos`, the app |
| Accord | `packages/protocol` |
| Trellis | `apps/core/src/runtime` |
| Vine | module (`apps/core/src/modules/<name>`) |
| Tendril | `tools` |
| Mien | `context` |
| Hiraeth | `memory` |
| Graft | `skills` |
| Vesper | memory consolidation (pruned) |
| Burgeon | removed |
| Rings | the database (`wivyn.sqlite`) |

Wivyn stays the product name; external packages (`pi-durable`, `chord`, `pele`) keep theirs; model-facing tool names are already plain. No data is migrated (owner decision, 2026-11-09): the database becomes `wivyn.sqlite` and the per-module directories `~/.wivyn/modules/<name>`, both starting empty, so earlier conversations are left behind in `rings.sqlite`. The identity, memory and skill files keep their paths and carry over untouched. Stored document kinds already had plain names. `packages/vine` is folded into the core as `runtime/module.ts`, since nothing outside the core writes a module.

**Pruned, not abandoned.** These leave the tree now and come back later as modules on this skeleton, with the old code as reference only:

| Feature | What it did | Needs from the skeleton |
| --- | --- | --- |
| `task` | sub-agents for exploration and parallel work | spawning a child conversation and returning its result (Pi Durable sub-agents) |
| `changes` | the files each turn changed | wraps on tools with `effect: 'files'`, a turn-end hook |
| `rewind` | back to just before a message, files and conversation | `changes` |
| `review` | the Git changes panel | methods and events |
| consolidation (Vesper) | notes before compaction, daily review into curated memory, Skill drafts | a pre-compaction hook, tasks, a skill-draft write in `skills` |
| `diagram_check` | Mermaid validation tool (the `pele` seed) | registering a tool |

They were removed in WIVYN-87; the last commit that still contains them is `e247d5f`. Until `changes` and `rewind` return, Git is the only undo for the ungated agent, as ADR-0014 already accepted.

The core keeps `conversations`, `models`, `tools`, `context`, `memory`, `skills`, `mcp`, `web` (from the seed), `processes`, `plan`, `todo`, `ask` and `title`; `task`, `changes`, `rewind` and `notifications` were added back during the 0.1.0 work. `pins` and `activity` stay separate modules for now: folding them into `conversations` changes protocol method names, and the native spike redesigns that part of the protocol anyway (polling or pushed events for activity), so they are folded, or not, then.

### 5. Verification

`pnpm typecheck && pnpm test && pnpm build && pnpm run docs` stays the gate for core and protocol changes; the core's fixture tests already drive it through protocol contracts. The Docker, Xvfb and Playwright desktop suite, the browser preview and its stand-ins went with Electron (WIVYN-90). The app gets Swift Testing (`swift test`) for the client and transport, and one background native GUI smoke suite (`pnpm smoke:gui`, driven by `cua-driver` rather than XCUITest per owner decision in WIVYN-106) for the journeys ADR-0010 lists (send and receive, survive a quit, a visible provider failure, conversation management, memory durability). The cases in which it must run carry over from ADR-0010, reworded for the app and the stdio channel.

### 6. Order of work

1. **Groundwork.** Prune, remove the plugin layer, rename, migrate storage. Only the core and protocol change, and the core's tests guard each step. It is kept short: it exists so the app is built once, against the final protocol. After the plugin layer went (WIVYN-88) the owner chose to delete the Electron app at once (WIVYN-90, 2026-11-09) instead of keeping it working through the groundwork; the last commit that has it is `1f27b5e`. Until the native app runs there is no window.
2. **Native spike.** `apps/macos` starts the core and runs one journey end to end: the shell, the conversation list, a streaming transcript, the composer with input methods, `@` and `/`. The owner uses it and decides whether native is worth it; the measurements go alongside.
3. **Build out.** Build the rest of the app screen by screen from the owner's feedback, and accept this ADR.

### 7. Project and dependencies (owner decisions, 2026-11-09)

- **macOS 27 and later**, the version the owner runs. No availability branches for older systems.
- **An Xcode project plus local Swift packages.** `apps/macos` holds the `.xcodeproj` for the app itself; logic that can be tested without a window (the protocol client, the stdio transport, generated types) lives in a local Swift package beside it. No project generator.
- **System frameworks by default.** A third-party Swift package is added only after the owner approves it, case by case, with the reason and the alternatives stated; its version is pinned.

## Open questions

Resolved during build-out and in [ADR-0020](0020-packaging-and-channels.md):

- **How the transcript renders.** Decided by the owner on 2026-11-09: a reply's words are one TextKit 2 text view (`Prose.swift`), for selection across blocks and for arriving text that is appended without laying the reply out again; the views around it stay SwiftUI, with cached column heights so trackpad scrolling stays 1:1 (WIVYN-95).
- **Light and dark palette.** Expanded in WIVYN-95 from the initial light-only starting point into warm OKLCH light and dark 藤雾 themes in `Theme.swift`, chosen in 设置 → 外观.
- **How Node is bundled, code signing and updates.** Resolved in [ADR-0020](0020-packaging-and-channels.md): a checksum-verified `node` `22.22.3` binary and production ESM closure inside `Contents/Resources/`, signed locally for personal use with full physical isolation across `stable`, `nightly`, `dev` and `uitest` channels.

## Consequences

- Wivyn runs only on macOS.
- The interface is rewritten again, a month after Frontend v2. Its visual direction (the 藤雾 palette, the backdrop, the Linear-like shell) carries over; its React components and library stack do not.
- Adding a feature needs a module directory, a line in the module table, a protocol contract and a view; no plugin contract, switch or window registry.
- Wivyn can no longer extend itself with code at run time; it extends itself with Skills, scripts and MCP servers.
- The renderer security invariants (sandbox, context isolation, narrow preload) no longer apply because there is no renderer. Provider secrets still stay in the core, and the app never reads the database.
- GLOSSARY, VINES and the design component stack are deleted or rewritten; historical ADRs keep their old names with a note at the top.
- Review if Wivyn ever needs to run on another platform or for another user.
