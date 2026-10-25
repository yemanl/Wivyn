# Wivyn Electron host

WIVYN-47 starts with a centered 1440×900 normal window, reduced to the available primary work area with margins. Main saves normal geometry atomically with mode 0600 in `desktop-window-state.json` beside its other desktop preferences. Relaunch, hidden-window restoration, and display changes fit the saved bounds to an available work area. Maximized and fullscreen geometry does not replace normal bounds. Invalid or unwritable geometry preferences warn without blocking Heartwood. No renderer filesystem access or new bridge method is added.

Private v19 model probes use the fixed settings bridge, owning-frame checks and correlated bounded replies. Provider requests stay in Heartwood. See [configuration](../../docs/FILE-CONFIGURATION.md).

WIVYN-33 removes file Action IPC operations. The shared confirmation card remains for Ask and frozen Task/Routine adapters. Main accepts only version-2 pending journals; obsolete single-submission journals fail closed without changing their bytes. Heartwood exposes only private worker IPC and accepts no HTTP transport option.

`chooseConversationProject(conversationId)` opens a Main-owned `openDirectory` dialog after sender, arity, UUID, and membership validation. Cancellation returns null. Only Main forwards a selected path; renderer updates can clear a project but cannot supply a path. Relative answer links use the selected conversation's project cwd, while tilde paths use the owner's home. See [conversation projects](../../docs/CONTRACTS.md#conversation-projects-wivyn-26-and-wivyn-41).

The fixed `composer.get(conversationId)` and `composer.model(conversationId, modelId)` methods use strict private v18 IPC over `wivyn:composer`. Main validates the owning sender, frame, exact arity, schemas, correlation, conversation binding, and byte bounds. Only Heartwood resolves models and reads native context. See [Composer contracts](../../docs/CONTRACTS.md#composer-v18-wivyn-39).

The fixed `settings` preload object adds get/model/skill methods over one `wivyn:settings` channel. Main validates owning sender/top frame/app URL, exact arity, strict v17 schema, correlation and 16 KiB request/1 MB reply bounds. API Keys only flow toward Heartwood; strict reply schemas exclude them. See [configuration and contract](../../docs/FILE-CONFIGURATION.md).

Run `pnpm dev:desktop` from the repository root. With resident mode off (the default), window close triggers graceful Engine shutdown; app Quit and SIGINT/SIGTERM always request shutdown. A working explicitly enabled tray can instead retain the Engine. It builds strict TypeScript and local React assets before opening the actual Electron window. Restart the command after source edits; no Vite HTTP service or external browser is involved. Electron 44.7.2 embeds Node 24.21.0; the development toolchain remains Node 22.22.3. The tested `utilityProcess.fork` loads the built Engine ESM and its actual Pi Durable 1.2.0/node:sqlite storage, without a system Node child.

`src/main.ts` supervises the private Engine port, serves allowlisted assets at `wivyn://app/index.html`, checks IPC sender and schemas, denies external navigation/network/permissions, and keeps the renderer sandboxed. `src/preload.ts` bundles to sandbox-compatible CommonJS and exposes only `getHealth`, `listConversations`, `createConversation`, `selectConversation`, `updateConversation`, `getConversation`, and `submitMessage`, plus the memory methods below. The renderer has no provider or database access.

The default Heartwood data directory is `app.getPath('userData')/engine-v2`; `WIVYN_DATA_DIRECTORY` overrides it. Only the Engine loads the root `.env`. It remains the sole SQLite writer. Main separately stores version-2 private `desktop-pending.json` before transmission: up to 64 unresolved conversation-bound payloads. Only an exact matching durable snapshot clears its own entry. Bare single-v1 payloads are rejected without rewriting the journal. Another conversation can retain/submit independently. On relaunch, a pending payload absent from the snapshot restores the draft and **Retry admission** uses the same UUID and message. Corrupt journals fail closed; investigate them before manual recovery. Normal unsent drafts are kept while the window remains open, not persisted on quit. There is no power-loss guarantee or automatic stale-lock recovery.

On macOS, Coding Agents must use `pnpm e2e:isolated` (OrbStack Docker + Linux/Xvfb); native E2E is guarded and requires explicit owner opt-in. No native fallback is allowed. See [isolated testing](../../docs/E2E.md). Inside the container or Linux CI, `pnpm e2e:desktop` builds the app and a separate `main-e2e.js` host with bounded lost-ACK/before-admission hooks. The normal `main.js` does not accept those flags or expose fault IPC. Never distribute the test host. Playwright's Electron API is experimental; the pinned pair is exercised in [E2E](../../docs/E2E.md). No installer, signing or release packaging is supplied.

The obsolete workspace grant setting and read-only workspace tools are removed. Project directory selection uses the Main-owned picker described above. There is no generic renderer filesystem API.

Main atomically persists the selected UUID in a separate mode-0600 `desktop-selection.json`. Selection validates registry membership; arbitrary snapshot reads do not change it. Invalid journals fail closed. Invalid/unreadable selection preferences warn visibly and remain untouched; selection works in-memory until owner repair. On its first successful list, the renderer preserves a registered saved selection, including an archived entry, or selects the newest active conversation through the same persistence path. Empty or archived-only lists keep the empty state. Sidebar management remains available keyless; archive never deletes or aborts work.

Conversation creation carries a public UUID chosen by the renderer. Concurrent/repeated requests with that UUID return the existing native conversation metadata, including after Engine reopen; the renderer preserves its UUID for an ambiguous in-window creation retry. New intentional creations use fresh UUIDs.

PR #22 review fixes separate short shared journal mutations, per-conversation ordered submissions/ACK waits, and selection writes. A pending A ACK does not block B. At 64 entries, a new conversation receives a validated `pending_journal_full` rejection before write/admission; the UI keeps an editable unsaved draft. Filesystem errors fail journal access closed until relaunch rather than claiming the write did not commit. See [durability details](../../docs/CONTRACTS.md#pr-22-review-fixes-concurrency-and-storage-failures).


The preload also exposes a fixed `memory` object with list/get/search/create/update/remove. Six allowlisted `memory_*` channels validate owner/frame/URL and strict v3 schemas, bound inputs/replies and forward directly to Engine without journal or selection locks. Engine alone validates provenance and commits the native Session document. The test host adds memory lost-ACK/before-execution flags; production excludes them. See [private memory contracts](../../docs/CONTRACTS.md#private-memory-v3-issue-27).


The additional narrow automaticMemory preload object has status/setEnabled methods using strict private v4 IPC. It shares existing sender/frame/schema checks and exposes no native task or memory-write capability to models. The Engine owns persisted policy and future-completion boundaries.


The fixed `capabilities` preload object retains skills/setSkill and attach/poll/detach. WIVYN-33 removes actions/decide. Strict private v5 DTOs, owner/frame/URL checks and bounded replies apply; no generic IPC or execution API is exposed. Main forwards `WIVYN_SKILLS_DIRECTORY` only to Engine and removes it before renderer startup. Only the separate E2E host contains frame-gap faults and a bounded sanitized event observer; the production bundle eliminates them. See [contracts](../../docs/CONTRACTS.md#private-capabilities-v5-p1-004d).


## P1-005D execution integration

Main owns lifecycle, exact sender/frame/app-URL validation and fixed private IPC channels. Sandbox/context isolation stay enabled; Renderer has no Node, raw IPC, process or database access. Preload exposes typed allowlisted operations from compiled `@wivyn/accord`, including private v6 Web/MCP/Tasks management. Configurations, executable authority, provider keys and native identities remain Engine-only.

Production Main forks built `apps/heartwood/dist/desktop.js`. `build:e2e` additionally builds test Main and `desktop-e2e.js` with deterministic offline transport seams; the production build removes that selector. App shutdown joins private operations/MCP/Harness before releasing storage ownership. Run unattended macOS Electron checks only via root `pnpm e2e:isolated`. See [E2E](../../docs/E2E.md) and P1-005D evidence.


## P1-006D resident and private proactive host

Preload now exposes only a fixed typed `proactive` client and read-only `desktopStatus` in addition to existing methods. Main validates operation allowlist, owner/top frame/app URL, bytes, correlation/kind and payloads. Engine alone owns data, desired settings and dispatch. Main-only host messages apply validated settings or create a generic notification; notification clicks re-fetch saved itemId in Engine and only navigate.

Main binds [resident/notification adapters](src/resident/README.md) to the existing app, BrowserWindow factory, Tray and powerMonitor. Resident and notifications default OFF. Only a working tray allows hide/keep-running; loss restores visibility and close-to-Quit. Activate/second-instance recreates only Renderer on the existing worker. Single-instance ownership and the Engine data lock remain independent safeguards. Suspend seals dispatch, resume reconciles elapsed time, and full Quit seals before draining journals/worker/MCP/Harness and releasing resources. No automatic worker/MCP reconnect or login startup is added.

The E2E-only simulated-tray flag is compiled out of production and checked by bundle inspection. Linux/Xvfb tests demonstrate real Engine execution/Inbox with all Renderers destroyed, while OS adapter simulations remain explicitly labelled. Evidence and native platform limits.


PR #72 E2E-only controls additionally drop one committed manual-task admission
ACK and supply synthetic notification handles to the existing notification adapter.
Playwright triggers the synthetic OS click in Main; saved-ID lookup, navigation,
Renderer recreation and Engine are real. These controls are absent from production,
covered by bundle checks, and do not certify native OS delivery or permissions.

## Private conversation pins (Issue #83)

The preload's fixed `pins` object exposes `read()`, desired-state `set()` and
revision-bound `reorder()` (T-13 / Issue #136). Three allowlisted private v8 channels use the existing sender/frame/app-URL checks,
strict schemas, 4,096-byte request/reply bounds and correlation/kind validation.
Pin authority stays in Engine's native Session document; Main adds no file or
journal. V1–v7, selection, pending-message recovery and renderer isolation retain
their existing paths. No pin fault flag or test-host API is added. The ordinary
Electron specs exercise controls, keyless restart and Engine disconnect through
the unchanged shared fixture. See [contracts](../../docs/CONTRACTS.md#private-conversation-pins-v8-issue-83)
and acceptance/execution limits.

## Issue #89: narrow private instruction read

Preload adds only `capabilities.readSkill(id)` and generates a correlation UUID
for a strict private v9 `skill_instructions_get` envelope. It checks exact method
argument count and Skill ID; Main validates its owning sender, top frame, app URL,
exact one-envelope argument count and full request bytes before forwarding. Main
and preload bind correlation, expected reply kind and exact enabled Skill identity.
The fixed error allowlist and complete 4,096-byte request/131,072-byte reply limits
are documented in the [v9 contract](../../docs/CONTRACTS.md#private-skill-instruction-inspection-v9-issue-89).
Existing transport timeout/in-flight limits and v1–v8 operations remain intact.
No generic IPC or filesystem bridge is added. Actual-window regressions use the
unchanged shared fixture; their evidence record
distinguishes source coverage from executed acceptance.

## Filtered Inbox read v10 (Issue #91)

The fixed `proactive.inboxFiltered(input)` method requires exactly one strict
hidden/unread/cursor/limit input and generates a correlation UUID. One new Main
channel accepts exactly one complete v10 envelope from the owning sender/top
frame/app URL. Main/preload validate correlation, expected kind, matching rows
and complete serialized UTF-8 bounds (4,096 request / 4,000,000 reply bytes).
Existing timeout/in-flight limits and all v1–v9 channels remain unchanged. There
is no generic IPC, HTTP route, journal, new host state or test-host fault API.
[Protocol](../../docs/CONTRACTS.md#private-filtered-inbox-pages-v10-issue-91) and
actual validation limits.

## Filtered routine read v11 (Issue #93)

The sole additional preload method `proactive.routinesFiltered(input)` requires
one strict input and generates a correlation UUID. Its fixed Main channel accepts
exactly one full v11 envelope after the existing owning sender/top-frame/app-URL
checks. Main/preload enforce schemas, expected kind, correlation, requested limit,
active predicate and complete UTF-8 byte bounds (4,096 request / 4,000,000 reply).
Worker dispatch uses the existing private-operation drain and timeout/in-flight
limits. No host state, generic IPC, HTTP route or test-host fault API is added.
See [protocol](../../docs/CONTRACTS.md#private-filtered-routine-pages-v11-issue-93)
and validation record.

## Confirmed manual-task custody (Issue #99)

Main saves complete confirmed v7 task admissions in the separate private
`desktop-task-confirmations.json` before worker forwarding. Version 1 holds at
most one unresolved confirmation per origin and 64 total, with a 4 MiB file cap
and unchanged 64,000-byte complete admit/compare request ceiling. Short atomic
mode-0600 file writes are separate from per-origin ordering/IPC waits. Corruption
and uncertain filesystem outcomes preserve the file and fail task custody closed;
ordinary chat uses its existing separate journal. Quit seals and drains custody.

`proactive.confirmations` exposes only bounded summary discovery, exact read,
reconcile, original retry, matched acknowledgement and absent release. No read
forwards work. Main repeats exact comparison before retry/removal; worker arrival
ordering keeps that comparison behind older received admissions after timeout.
The Renderer must accept complete matched proof before acknowledging cleanup.
See the [contract](../../docs/CONTRACTS.md#private-task-confirmation-custody-v12-issue-99)
and execution limits. This is unencrypted
transport custody, without an execution queue or power-loss guarantee.


Production `proactive.admit` now uses the Main-only v12 custody `confirm` request.
A strict correlation/review-bound result distinguishes a summary from a definite
`confirmation_full` preflight proof (`not_attempted`, `persisted: false`). Only
the typed exception raised before capture/forward can produce that proof; an
uncertain file operation or forwarded failure cannot. Preload validates it before
reporting `confirmation_not_attempted`, allowing the exact rejected draft to stay
editable. The legacy v7 protocol and its error set retain their shapes. See
review regressions and pending host checks.

## Exact run status v13 (Issue #115)

The fixed `proactive.occurrence(input)` method generates correlation and accepts
exactly one strict UUID triple. Main accepts exactly one full envelope on
`wivyn:occurrence_get`, validates owning sender/top-frame/app URL and forwards over
the existing bounded worker transport. Both full envelopes are capped at 4,096
UTF-8 bytes; Main and preload validate correlation/kind/exact returned triple.
There is no journal or generic IPC. [Protocol](../../docs/CONTRACTS.md#private-exact-routine-occurrence-v13-issue-115)
and executed boundary tests/pending Electron proof
record the scope and limits.

## Retained Run now custody (Issue #119)

Main keeps a separate version-1 private `desktop-run-now-requests.json` with at most
one unresolved explicit Run now per routine and 64 total. Each entry holds only the
public conversation/routine/expected-revision/control tuple and Main's UTC capture
time. Source is resolved through the existing exact routine read; the tuple is
saved with mode-0600 temporary/chmod/atomic rename before the unchanged v7 mutation
forwards. Corrupt or oversized records and uncertain filesystem outcomes preserve
bytes and fail custody closed until relaunch rereads disk. The file is unrelated to
`desktop-pending.json` and `desktop-task-confirmations.json`.

The fixed `proactive.runNowRequests` bridge supports capture, summary/read,
read-only comparison, original retry, accepted acknowledgement and verified-absence
release. Main repeats ordered comparison before retry/removal and seals then drains
custody before Engine shutdown. Complete custody envelopes are 32,768 bytes; the
worker comparison is 4,096 bytes each way. No generic IPC, storage bridge or
provider/native detail is exposed. See the
[v14 contract](../../docs/CONTRACTS.md#private-run-now-custody-and-exact-comparison-v14-issue-119)
and validation limits.

Legacy allowlisted v7 `proactive.runNow` also enters custody: Main resolves the
immutable source inside per-routine custody ordering, captures it, compares the
committed acknowledgement and returns the unchanged v7 occurrence reply immediately.
The Renderer later retires it with the receiver-initiated
`proactive.runNowRequests.legacyAck({conversationId, routineId, expectedRevision,
requestId, occurrenceId})` only after retaining that exact acknowledgement. There is
no separate top-level acknowledgement route: preload simply returns the v7 reply, so
retirement is always a later explicit Renderer call. Main requires the exact tuple plus a fresh ordered accepted
comparison before removal, so a lost reply — and any absent or mismatched evidence —
leaves custody intact and discoverable across restart.
