# Architecture

Where everything lives, and where to look for a given question. The design decisions behind it are in [ADR-0014](DECISIONS/0014-v2-architecture.md) and [ADR-0019](DECISIONS/0019-native-core.md).

## Processes

- **The core** (`apps/core`, Node.js) is the only process that runs the agent. It owns the Pi Durable harness, the primary SQLite database (`wivyn.sqlite`, plus the derived session FTS index) and the provider secrets. It is a fixed table of modules.
- **The app** (`apps/macos`) is a native macOS app. It starts the core as a child process and talks to it only through the protocol. It never reads the database or the secrets.
- **The protocol** (`packages/protocol`) is the zod schema of every call, reply and event between them, carried as one JSON object per line over the core's stdin and stdout. A call is `{ id, module, method, input }`; a reply is `{ id, ok, value | code }`; an event is `{ module, event, payload }`.

Identity and the neutral subjectivity base are code constants. Skills are home files (`~/.wivyn` on Stable); [ADR-0022](DECISIONS/0022-mind.md) specifies module SQLite mind state. Alongside conversations and the derived session index, memory, emotion, self and pulse now own their module databases ([CONFIGURATION](CONFIGURATION.md)).

## Repository map

```text
apps/core/                  the core process
  src/main.ts               process entry
  src/runtime/              the module table host: open, start, dispatch, stop
    runtime.ts              opens the harness, starts every module, routes calls
    module.ts               the shape of a module (defineModule, ModuleContext, tools, sections, hooks)
    serve.ts, channel.ts    the stdio channel: calls in on stdin, replies and events out on stdout
    lock.ts                 exclusive directory locks (engine.lock, home.lock, install.lock)
    channels.ts, seed.ts    channel path isolation, Stable migration, and nightly:seed
    packager.ts             macOS bundle verification, signing and staged install
  src/modules/<name>/       one folder per module (table below)
  src/testing/              test helpers: openCore, a fake model gateway, an MCP server
apps/macos/                 the native app
  Wivyn.xcodeproj, Wivyn/   the app target and its sources
  WivynKit/                 local Swift package: the core process, typed calls, generated protocol types
packages/protocol/
  src/wire/                 the envelope (envelope.ts) and contracts (contract.ts)
  src/modules/<name>.ts     each module's methods, events and schemas
  src/swift.ts              generates the app's Swift types (pnpm swift)
evals/coding/<task>/        coding evaluation tasks (run with pnpm eval)
scripts/<command>.*         one file per pnpm command: test, docs, smoke, gui-smoke, eval, swift, seed-nightly, package-macos
docs/                       this documentation; docs/archive holds outdated pages
```

## Naming rules

- A module has one name everywhere: its folder `apps/core/src/modules/<name>/`, its protocol file `packages/protocol/src/modules/<name>.ts` (a folder with `index.ts` when it is large), and its entry in `apps/core/src/modules/index.ts`.
- A module's entry is `index.ts`. Other files in its folder are named for what they hold (`search.ts`, `transcript.ts`).
- Tests sit beside the code they cover as `<file>.test.ts`; a module's end-to-end test is `<module>.test.ts`.
- Plain industry names only, no aliases. Old names survive only in ADRs and `docs/archive`.

## Modules

In install order, which is the order of their prompt sections and tools:

| Module | What it does | Protocol |
| --- | --- | --- |
| `context` | Identity and the neutral subjectivity base (code constants), project instructions (`AGENTS.md`/`CLAUDE.md`) and the environment in every prompt | none |
| `memory` | SQLite mind graph, evidence-position forgetting barriers and participant; `memory_recall`, optional title/cue vectors and similarity edges; session-only FTS and `session_search` | `memory.ts` |
| `tools` | The computer: `read`, `write`, `edit`, `bash`, `find`, `grep`, and files a message `@`-mentions | `tools.ts` |
| `todo` | `todo_write`, the task list for multi-step work | `todo.ts` |
| `plan` | Plan mode: only tools that change nothing (plus `task` with `kind: "explore"`), then `plan_ready` hands the plan in | `plan.ts` |
| `ask` | `ask_owner`, a question the owner answers durably | `ask.ts` |
| `task` | `task`, single-level `explore` and `general` subagents; root-only tools/sections excluded and child recall limited to concepts/procedures | `task.ts` |
| `changes` | Per-turn file baselines, post-states and bounded content-addressed blobs | `changes.ts` |
| `rewind` | Coordinated file restore and conversation fork before a chosen message | `rewind.ts` |
| `mcp` | MCP servers from `mcp.json`, with deferred tool discovery | `mcp.ts` |
| `web` | `web_fetch`, `web_search`, and web search settings (`web.json`) | `web.ts` |
| `skills` | File Skills from `<WIVYN_HOME>/skills` and a project's `.agents/skills` / `.wivyn/skills` | `skills.ts` |
| `feature-map` | Project-local UI terminology map (`.wivyn/feature-map.json`): schema validation, safe screenshot path resolution, prompt terminology injection, and native visualization | `feature-map.ts` |
| `processes` | Background processes: `process_start`, `process_output`, `process_kill` | `processes.ts` |
| `models` | Model configuration, readiness, discovery and probes; provides the models to the harness | `models.ts` |
| `pins` | Pinned conversations and their order | `pins.ts` |
| `title` | Names a new conversation from its first message | none |
| `notifications` | Announces finished, failed and waiting turns of every conversation for system notifications | `notifications.ts` |
| `activity` | The live tool activity of the conversation on screen | `activity.ts` |
| `emotion` | Decayed mood, one-pass resonance, ordinal appraisal proposals, drives, habituation and concerns; root-only mind participant | `emotion.ts` |
| `self` | Root-only SQLite participant, immutable next-local-day narrative/relationship versions steady ground and quoted expectation settlements/Brier scores and attributed stance events and six-hour owner-state inference; context keeps the base available to children | `self.ts` |
| `pulse` | Mind changeset journal, durable job queue and watermarks, preflight rollback and participant replay before conversation recovery; frozen root input thoughts, differential injection records, explicit `memory_remember`/`memory_revise` tools, queued batch introspection and background cue embedding, workspace scenes and durable forgetting context edits and sanitized compaction with persisted summaries/local fallback; yielded background startup hash verification with visible tamper events, cached-tail commits and SQL rollback conflict checks; safe paged app methods and owner budget settings | `pulse.ts` |
| `conversations` | The registry, admission, the transcript, cancel and the owner's selection | `conversations/` |

Folder picking and opening links use native AppKit/SwiftUI directly; no desktop IPC contract remains. Per-module detail is in the [core README](../apps/core/README.md); every method is described in [PROTOCOL](PROTOCOL.md).

## Native mind views

The sidebar opens 心智 with three facets. `MindStore` calls the memory/emotion/self/pulse contracts and refreshes on their changed events. 脉络 shows daily tone/felt, unfinished concerns, portrait and explorations; 记忆 pages graph nodes with independent edge/evidence cursors and journaled owner revise/forget; 修枝 pages changesets and visibility events, groups each sleep night and reports skipped compensation. Changeset kind is a closed core-owned enum; the app renders Chinese words without matching journal summaries.

Explorations open read-only. Evidence navigation loads transcript pages until the original turn is visible. The blank conversation page acknowledges waking text only when actually displayed. Rewind exposes `eraseMind`, off by default; exploration budgets live in general settings. AppKit owns folder panels and link opening; the app reads no mind SQLite or provider secrets. See the [native README](../apps/macos/README.md) for files and sample flags.

## Where to look

| Question | Look in |
| --- | --- |
| What a tool does or what the model is told | `apps/core/src/modules/<module>/index.ts` (tools and prompt sections) |
| What a method accepts and returns | `packages/protocol/src/modules/<module>.ts` |
| How a method is handled | the `methods` of `apps/core/src/modules/<module>/index.ts` |
| Startup, shutdown, module order | `apps/core/src/runtime/runtime.ts`, `apps/core/src/modules/index.ts` |
| The envelope, size limits, error codes | `packages/protocol/src/wire/envelope.ts` |
| Home file formats (`config.json`, `mcp.json`, `web.json`) | [CONFIGURATION](CONFIGURATION.md) |
| How the app starts and calls the core | `apps/macos/WivynKit/Sources/WivynKit/Core.swift`, [apps/macos](../apps/macos/README.md) |
| How a test drives the core | `apps/core/src/testing/core.ts` |
| What works today | [STATUS](STATUS.md) |
| Why something is the way it is | [DECISIONS](DECISIONS/README.md) |

## Background reconciliation (WIVYN-180)

Pulse reconciles all root conversations once at startup, then only conversations with settlement notifications. Failed reads retain their dirty conversation for retry; idle worker ticks read no histories. Memory journals global evidence entry order alongside new evidence; missing legacy order counts as earlier than every new entry, with no startup backfill. Cue metadata and hashes update only when relevant node/vector rows change. WIVYN-183 separates normalized, yielded source comparisons and bounded commits, with durable source checkpoints and model cleanup. Its 50 ms gate is measured independently. All four participants maintain derived incremental Merkle digests; temporary SQLite dirty-key triggers cover direct pulse writes as well as journal application. Startup digest/graph/cue scans yield, and hash-chain verification runs in the background; see [ADR-0023](DECISIONS/0023-bounded-cue-weaving.md).

Pulse owns bounded segmented checkpoint summaries and sanitized fallback; models supplies key-free default completion limits. WIVYN-181's Gemini 3.8 Flash matrix passed nine long-dialogue runs without degradation; its historical injected-clock limit was 73 seconds; the current WIVYN-198 limit is 40 seconds.

Forgetting stabilizes affected node IDs across asynchronous context planning, then logs a fresh synchronous memory plan. Historical row replay projects removed columns while new proposals remain strict against the current schema; this keeps the journal recoverable after a column removal ([ADR-0024](DECISIONS/0024-journal-row-projection.md)).

Context shares one prompt-preparation clock snapshot between self ground and the environment date, including a rollover between section renders.

Calendar dates share `runtime/local-day.ts`: local date, local midnight and next midnight use the core machine timezone, including 23/25-hour daylight-saving days. Environment, self ground validation/selection and memory injection dates use this helper. Context keeps its single per-request clock snapshot, so a render crossing local midnight changes date and ground together on the next request (WIVYN-185).

Self bounds introspection reads to eight unresolved/unexpired expectations and twelve held stances, prioritizing opaque IDs from the current injected node set. Early settlements retain exact batch quotes. Expiry decisions produce journaled `expectation_voids` rows before application. Owner-state differential rendering uses existing active-context injection epochs, including compaction resets (WIVYN-186).

Pulse sleep uses the existing worker and sessionless jobs. Four phase slots commit independently; a journal append atomically advances the night and queue checkpoint. Foreground activity yields at a phase boundary after committing the running phase. Reverse night compensation resumes from journal reverts links after a crash and retains external edit conflict checks. Triggering reads metadata, persisted activity and pressure since the last completion; restart starts a new 20-minute idle interval. All four stages are implemented: consolidation, self review, emotional adaptation and optional waking preparation (WIVYN-158–161, WIVYN-165).


Sleep phase 1 now replays at most 40 evidence-backed episodes since the last completion and up to eight graph neighbors per episode through one mind-slot completion, plus at most one invalid-JSON retry. The full request is capped at 16,000 estimated tokens using the shared ceil(UTF-8 bytes/3) estimator plus 1,000 framing tokens; whole related episodes are dropped least relevant first, then whole neighbors and replay episodes until it fits. Reflected neighbors expose version metadata only, never the previous body. Reflections reuse original episode evidence rows at their conversation/request/quote offsets, require two independent episodes and cannot supersede told/observed facts. Reflected-to-reflected regeneration increments generation from evidence and permits unchanged evidence positions. Same reflection means the sorted unique set of original conversation/request positions. Independent episodes have disjoint request IDs (including inherited requests); shared conversations additionally require six hours between episode creation timestamps, selected deterministically by timestamp/id.

Rollback preflights `MindParticipant.revertEffects` before appending compensation: memory adds reflection-position tombstones in the same immutable record as inverse operations. Ordinary node/turn barriers block overlapping turns, while reflection tombstones block only the exact complete evidence set, so adding independent evidence permits another generation. Cold replay therefore cannot remove a reflection without also installing its barrier. Archival is code-only: at most 128 active nodes older than 90 days, with base activation log(0.5 + sum((1 + accessAgeDays)^-0.4)) below log(0.6), are archived. Stage 1 journals replayed IDs for later emotional reevaluation (WIVYN-159).


Sleep phase 3 is pure code. Emotion uses a 14-local-day window (today and 13 prior local dates), sample mean/population variance and distinct active dates. With at least five active dates, temperament moves by 0.02 times the PAD error clipped to [-1,1], additionally capped by remaining cumulative absolute movement of 0.02 per local day and 0.1 per local calendar month. Gain follows G*exp(2*(0.18^2-variance)), clipped to [0.5,2], when samples exist. Sensitivities use the blueprint's 0.02 centered impact update, then project onto the sum-4 plane within [0.6,1.4] and remaining absolute monthly movement of 0.1 per drive; bounded residual correction handles floating-point error. Level-decay timestamps are retained when changing sensitivity. Habituation decays with its existing 24-hour half-life; replayed episode arousal is multiplied by 0.9, with valence unchanged. Every step journals active-day count, means, variance, movement and the actual phase changeset ID in temperament_history. Sleep preassigns ChangesetDraft.id so this reference is decided before append. No samples/no sleep leave the initial baseline at zero (WIVYN-160).


Sleep phase 2 retrieves citable related episodes for existing dispositions, active inferred/reflected beliefs and replayed episodes before one mind completion, plus at most one invalid-JSON retry. It completes a separate verdict pass with explicit supporting/opposing episode IDs before parsing proposals; an unknown/unjudged/dropped candidate cannot produce a disposition, autobiography entry, relationship event or belief revision. Held dispositions require at least three pairwise independent non-rewound episodes across three local dates, counted from opaque metadata supplied by pulse. Self never imports memory. Input, including underlying tables and evidence, shares the conservative 16,000-token cap; prior narrative/relationship bodies are absent. The current underlying table selection is bounded (64 dispositions, 32 autobiographical rows, 64 relationship events, 24 candidates) and rows/episodes are removed whole if necessary.

Relationship starts at zero. Each evidenced, judged event supplies ordinal impacts -2..2 for trust/ease/resonance, with no fixed direction by event kind. Code applies clip(0.01*sum(impact), +/-0.02) per dimension, then clips the new value to [-1,1]; metrics and freshly reconstructed summaries activate next local day. `ground_basis` journals every summary version's episode IDs; `relationship_impacts` retains event ordinals without changing historical row shapes. New relationship event support is a JSON ID array in its existing `episode` field.

Forgetting is coordinated by pulse: memory and self operations share one changeset. Self removes forgotten IDs from support/counters, demotes under-supported dispositions, deletes unsupported autobiographical entries/events and their impacts, and drops all affected version basis references. If a current or future summary depended on the episode, a newer empty version immediately covers its effective date; original version rows remain immutable. Current blank versions are the sole exception to next-day validation and require a genuine memory forgetting draft. Child conversations still receive only the base. Narrative/relationship summaries are reconstructed from underlying records, never rewritten from prior summaries (WIVYN-161).


Rewind now persists `eraseMind` (off by default), the exact undone turn IDs and each `rewind.after` contribution checkpoint in its existing journal. Pulse installs that contribution and uses journaled `rewind_steps` markers so a crash after effects but before the rewind acknowledgement cannot repeat them. Remember mode marks affected episodes rewound and halves salience, lowers fact/reflection confidence by 0.7, dormants origin concerns, voids unresolved origin expectations, marks stance events and clears a withdrawn current owner inference. Continuous emotion state is retained.

Erase mode compensates non-memory operations in reverse record/order, selecting each operation's own request identity rather than a batch's last turn; new operations persist `Op.turn`, with existing self row/evidence identities also used. Appraisals are removed while continuous mood/samples/drives/habituation are retained. Memory always follows the existing turn-forgetting path, including self evidence cleanup and ContextEdit. A sleep reflection touching a withdrawn evidence turn is downweighted in remember mode and forgotten with that turn in erase mode. Pending/running introspection excludes withdrawn requests without dropping retained requests from a merged job; an affected running introspection aborts and retries the retained subset. Review rechecks current episode metadata after its model call to prevent concurrent forgetting from reintroducing removed support.

Forks share the original inherited request evidence, create no mind copies and start a watermark at the cut. Handler replay is idempotent even before conversations resume on startup. The protocol exposes optional `rewind.apply.eraseMind`; the native confirmation switch remains C3 work (WIVYN-162).


WIVYN-183 moves cue vectors out of journal operations and truth digests into memory-owned derived storage. Memory writes/clears at most 16 cache rows per transaction with yields; similarity edges retain bounded journal commits. A node-delete trigger cleans vectors during ordinary deletion, forgetting and rollback. Historical vector operations are skipped only when applying already committed history; new vector proposals are rejected. Truth-only rollback dependency checks exclude derived cache tables. The resident digest now carries `merkle-v3:` to distinguish the changed truth scope; v1/v2 applied records remain immutable.

A weave task reads keyed pages into continuous normalized Float32 pools with per-64-dimension suffix norms. Cauchy-Schwarz safely rejects candidates whose full dot product cannot reach 0.75; the full score/top-eight/tie definition is unchanged. The comparison loop checks a 4 ms yield budget every 64 pairs; source cursors remain durable after every source, with a prepared UPDATE. GC entries, event-loop delay histograms, maximum heartbeat intervals and cursor writes are measured together. Five independent processes must satisfy the unchanged 50 ms gate; candidate samples alone do not close it.

Local-day arithmetic resets to the target date's actual midnight after changing calendar dates. This matters when a timezone skips midnight itself: America/Santiago on 2026-09-06 begins at 01:00, but the following day, 14-day window start and month start must independently resolve to their own midnight. Fixed-zone regressions cover both version eligibility and monthly movement budgets (WIVYN-185, WIVYN-160).


Mind jobs now retry transient and deterministic failures indefinitely using the injected clock: 30, 60, 120, 240, 480, 960, 1,920 seconds, then 3,600 seconds per attempt. Earlier conversation ranges remain a barrier, including while backed off; pending introspection blocks sleep. Model setting changes wake backed-off jobs immediately. A job reaching hourly backoff records one `mind_backoff` event and completion records one `mind_recovered` event. An appended migration removes the terminal failed queue state and restores old failed jobs to pending. Malformed introspection and sleep output becomes a journal rejection; mood settlement and sleep phase advancement continue (WIVYN-187).


Self review persists drop/weaken verdicts for existing dispositions and rejects autobiography/relationship events unless their support includes an episode unused by that record class. Relationship events, ordinal impacts and metric updates require an accepted summary together. Pulse journals candidate review timestamps: up to 24 candidates alternate existing dispositions/beliefs (oldest review first) and new episodes, filling spare positions when either category runs out; budget trimming removes candidates from the tail and reclaims orphaned evidence. Both modules accept opaque review times from pulse; neither depends on the other. Sleep orchestration skips phase 1/2 model work when no new evidence-backed episodes and no empty learned ground await reconstruction; phase 3 still runs. Forgetting removes event support without reversing previously applied relationship movement (WIVYN-188).


Pulse now includes other active owner windows in admission thoughts, with current titles/directories and journaled scenes. Scene/activity changes are differential within the existing injection epoch; compaction recalculates them under the same 400-token cap. Archived roots, children and pulse-origin exploration are excluded. `workspace` retains its historical scene row shape; `workspace_activity` is a runtime companion with title/cwd and owner/assistant activity times, avoiding a historical journal rewrite. Conversations exposes internal `workspaces()` with origin metadata; public metadata omits that internal field. Time gaps use local calendar dates (including DST) for days, and hours within the same day. The unchanged pre-turn fixture measured p50/p95 4.084/5.218 ms; see the benchmark README (WIVYN-164).


Sleep phase 4 uses one bounded mind completion to sort open concerns, select an existing open curiosity and optionally compose a waking line. Code accepts only a new supported reflection, an unresolved concern that is due or has intensity >=0.6, or a selected curiosity at >=0.6. With no sources it stays empty without a model call. Full input uses the same shared estimator with an 8,000-token budget including 1,000 framing tokens; output is at most 2,000 tokens and the line at most 400 characters. Presence, concern changes and selection metadata commit before sleep completes and participate in whole-night compensation. Internal presence reads are pure; a separate timestamp-checked acknowledgement journals shown_at, so stale views cannot consume a newer line and restart cannot redisplay a shown one. The existing presence event emits only when visible text changes. The native blank-conversation page renders presence and acknowledges it only when actually shown (WIVYN-175); curiosity execution is implemented by WIVYN-166.


Truth digest reconciliation now compares the startup scan against the last compatible applied digest before replay, and independently rebuilds in yielded slices before sleep. Matching-scope mismatches produce stable-ID tamper events without repair or write gates; crash replay and runtime writes have deterministic zero-false-positive coverage. Current scope tags distinguish schema changes from tampering; old scope records get a current reference on the next normal application. Derived vectors/FTS and instance runtime records (workspace, injections, ContextEdit delivery, scheduling and caches) are excluded; all journaled memory access counters remain included. The original failed 50k-node startup measurements remain archived; the background-initialization follow-up below passes the unchanged gates. Exact scope and retained samples are in ADR-0023 and the benchmark README.


Memory/emotion protocol handlers now serve graph browse/search, bounded detail/evidence, versioned owner revision and forgetting, daily tone/original felt, paged unfinished concerns and owner release. Reads leave mind state unchanged. Pulse owns owner write orchestration through memory.actions/emotion.actions contributions, preserving dependency direction. All writes retain owner origin and participant changed events; views omit continuous affect/relationship/graph scores. Schemas and generated Swift add detail cursors, revised nodeId and concern pagination. Native UI is unchanged (WIVYN-170).


Self/pulse contracts now serve effective portraits, held dispositions, pure presence reads and separate seen acknowledgements, paged journal/detail/visibility views, rollback with skipped reasons and persistent exploration budgets. Text projections and event allowlists omit raw emotion/relationship values. Selecting any sleep stage rolls back its whole night and journals a receipt of skipped operations; completion state and timeline follow the compensation. The default budget is 80,000 tokens per run and 300,000 per day; changing it does not initiate exploration. Existing backoff/recovery and compaction/forgetting visibility events are available alongside tamper/escape. Generated Swift is updated; native UI remains separate work (WIVYN-171).

Self's pre-log validation treats relationship summaries/events/impacts as one review group: if any member fails current-schema or ground-date validation, all members are rejected before append. This covers a local-day rollover between planning and commit, in addition to plan-time summary rejection (WIVYN-188 follow-up).

Pulse phase 4 rechecks live source eligibility after its asynchronous completion. A forgotten reflection cannot reappear through the immutable phase-1 payload; invalidated sources are rejected before logging presence (WIVYN-165 follow-up).


WIVYN-183 is now Done under its architecture verdict: twenty serial independent identical-full rebuilds on source 72f7347 had no >50 ms gap or commit (maximum gap 18.851 ms, commit 13.083 ms). Benchmark-only transaction/native-COMMIT/CPU/NOOP frame instrumentation preserves every process and trace. The verdict's environment-jitter branch closes the prior 4.5-second pause after one occurrence in ten earlier identical-full runs and zero in the later twenty; historical failures remain archived. Automatic checkpoint time is included in native COMMIT and cannot be separately isolated; the slowest commit's memory COMMIT was 12.272 ms with a 1006-frame checkpoint. This attribution adds no production timing, durability, commit-path, worker-placement or SQLite-setting change. See ADR-0023 and the benchmark README for all segments and source limits.

Self distinguishes deliberate blank ground (basis retained) from forgotten ground awaiting reconstruction (empty version without basis). Pulse's no-new-input gate uses that distinction, preventing repeated model calls merely because a supported summary is intentionally empty (WIVYN-188).


WIVYN-168 moves all four truth-digest trees to lazy, yielded background initialization after module startup. Protocol readiness and local admission activation do not await them. Pulse owns one FIFO around journal commit/revert/replay; after the queue drains, validation through application remains synchronous. Initialization compares captured truth before tail replay, then recovers pending ContextEdits before the conversations recovery contribution allows saved runs to resume. Sleep subscribes and starts its idle clock immediately; its rollback and the queue finish initialization in the background. Shutdown waits for these tasks. Internal `PulseApi.whenReady()` lets recovery fixtures observe completed background initialization without adding a write.

The unchanged 50k-node/80k-edge/50k-log/50k-injection fixture now reaches its first protocol call in 730.857 ms versus 41.215 ms empty (+689.642 ms); longest loaded startup interval 7.168 ms. Four initial scans take 682.666 ms total, with readiness at 1405.509 ms from startup and a 12.997 ms longest interval through tree completion. The unchanged pre-turn fixture gives p50/p95 3.259/3.841 ms. These warm local Apple M4/Node 22.22.3 samples pass the existing gates; full method and retained data are in the benchmark README. Tools arriving during initialization wait and preserve order with owner writes; SQLite edits, restart deduplication and SIGKILL replay retain their checks. No protocol or native UI changes.


WIVYN-169 implements one-way mind seeding with ordered read-only VACUUM exports (memory, emotion, self, pulse), a validated `mind-seed.json`, retained target database/sidecar backups, runtime cleanup and `--blank`. Source main files and WALs remain unchanged; SQLite may rebuild the source SHM index. Pulse uses the imported log boundary to omit old runtime operations during tail replay, preserving cleanup while all four truth participants converge. Jobs, watermarks, injections, workspace/activity, ContextEdit delivery, summary cache, budgets/settings and sleep scheduling are cleared; truth, visibility events and immutable journal records remain. The source conversation database and session index stay outside the export channel. The script accepts `WIVYN_SEED_SOURCE_DATA_DIRECTORY` for isolated fixtures as well as the existing home/target overrides. Only temporary source and target directories were exercised; applying seed to installed channels remains an owner operation.


WIVYN-166 implements one-curiosity introspection proposals (code limits each batch to one; ordinal intensity 1/2/3 maps to 1/3, 2/3, 1), and persistent idle exploration through existing `explore` jobs. Completed sleep phase 4 supplies the selected ID. Pulse fixes cwd to the channel sandbox and submits an English brief directly into a pulse-origin root's admissions, with the full tool set and self ground but no turn-layer contribution. The brief is marked as pulse-origin input and cannot become owner evidence. Exploration facts are forced to observed source; assistant quotations retain the exploration request identity, so ordinary forgetting/rewind evidence handling applies.

Owner admission emits an explicit `onWorking` activity message even when the root was already working. Pulse immediately aborts an active exploration, retains its root and job budget, and continues with a new admission in that same conversation after the next 20-minute owner-idle interval (including across core restart). Pulse activity does not reset idle time or interrupt sleep. Sleep pressure now adds 0.2 per open/exploring curiosity. Public conversation lists, project discovery, session search, default IDs/pins, title and system notifications omit exploration; workspace thoughts already omit it. Internal cwd/blob/Skill/rewind lookups use the inclusive root metadata API, and evidence lookup explicitly includes exploration IDs.

Budget settings default to 80,000 tokens per selected job and 300,000 per local calendar day. A run captures its per-run limit; daily settings are checked at each start/resume/retry. Reaching the daily budget defers new work to the next local midnight, while an already running attempt stops at its run limit. Terminal responses are metered before abort can prevent their native entry from being saved, deduplicated by generation task/attempt; the greater of this ledger and native cumulative usage (including child conversations) establishes spend. A 25 ms worker monitor and generation boundaries stop further requests at the per-run threshold; an in-flight response can finish before usage is reported. Unavailable models use the existing unlimited backoff. Recovery aborts unscheduled pulse work and schedules it through the same idle/budget checks. This is scheduling, with no tool filtering, approval or capability layer.

An appended pulse migration adds budget, exploration_runs and exploration_responses as runtime tables; seed clears all three and excludes imported historical runtime operations. Curiosity status/session links are journaled truth. The isolated fake-provider owner-admission-to-connection-close sample was 15.511 ms on Apple M4/Node 22.22.3 (elapsed timing from performance.now; state time is injected). It verifies yield, restart, same-session continuation, no inner block in user input, full tools, no exploration notices, observed evidence and forgetting. Separate fake-clock cases cover per-run stopping, daily exhaustion, forced-due retries, unavailable-model backoff, next-local-day eligibility and the 14/15-question sleep-pressure boundary. No external model request was made.


WIVYN-167 observes each exploration attempt's project directories, including hidden entries in projects.json, with asynchronous `git status --porcelain=v1 -z --untracked-files=all`. Each subprocess has a 1,000 ms SIGKILL timeout and a 1 MiB output cap; up to four directories are sampled concurrently. Optional Git locks and fsmonitor are disabled for this read. Non-repositories, missing directories, unavailable Git, timeouts and oversized output yield no comparable summary and do not produce an escape event. Comparable changed output produces an idempotent pulse escape event with project path, request identity and before/after hashes, entry counts and bounded filename samples. This reports a status change during the interval; it does not establish who changed it, block tools or restore files. Content changes that leave an already-dirty git status output unchanged are outside this status-only observation.

The appended exploration_observations migration persists the before snapshot across interruption. Normal completion, owner yield, budget stopping and startup recovery finish it once before clearing the runtime receipt. Seed clears this table too; it is excluded from truth digests with other scheduling state. The pulse status projection preserves the textual before/after summaries through the existing protocol.

The exploration brief directs reusable drafts to sandbox skills/<name>/SKILL.md. Pulse scans that sandbox after the attempt, opens an existing emotion concern with the draft path and exploration turn as origin, and never installs it into home. A deterministic changeset identity per path/content hash prevents duplicate concerns after crash or repeat scanning, including after the owner releases the concern. File content remains in the sandbox; foreground work decides any installation.

Temporary real-core/fake-model tests exercise a real write outside the sandbox (one visible event, modified file retained), normal sandbox work (zero events), an actual Skill draft with one durable concern and no home installation, persisted-before recovery without repeat events, and all three invalid-directory/Git cases. Apple M4/Node 22.22.3 isolated samples: git status 5.996 ms, configured timeout 1,000 ms, observed hung-process return 1,002.389 ms. Under the full suite the corresponding observations were 19.626/1,003.333 ms; these are independent elapsed samples, not a speed comparison. New English prompt text passes the persona check. No native UI or protocol schema changed.


WIVYN-168 follow-up preserves recovery order for an early owner admission: calculating admission contributions still does not await the truth trees, but native submission waits for conversation recovery preparation, because native submission itself enables saved Pi Durable scheduling. Recovery preparation is created even without a configured model. The new fake-provider regression fails on 01fc7a0 with one premature provider call while the digest barrier is held, and passes with zero calls before release and one after it. Protocol list readiness remains immediate. After all four issues, the unchanged startup fixture measured empty/loaded 42.718/684.093 ms (+641.374 ms), longest loaded startup gap 9.639 ms and longest gap through tree completion 14.668 ms. The four scans took 660.463 ms total, with background ready at 1,334.995 ms from startup. The unchanged pre-turn fixture p50/p95 is 4.248/5.015 ms; earlier independent samples remain retained rather than treated as a speed comparison.

WIVYN-198 sets shared mind completions to 192 seconds from three long-output samples: (maximum first text 19.442456 s + 6,000 / minimum visible generation rate 55.496313 tokens/s) ×1.5, rounded up. Waking's 2,000-token limit shares that deadline. Complete compaction uses 40 seconds from the maximum of three entire 300k-window hooks (26,172.231 ms) ×1.5, rounded up. Each used two leaf summaries plus a merge without fallback. The older WIVYN-192 200k-window observations remain historical evidence in EVALS. Output limits, temperature and transient retry rules are unchanged; typed length and permanent HTTP rejection finish mind phases durably, while compaction keeps sanitized fallback. No protocol schema changes.

Pulse curiosity lifecycle is code-owned (`curiosities.ts`): admission rejects duplicates; at 32 unresolved rows it atomically replaces the weakest/oldest open question when the new intensity reaches the queue minimum, protecting exploring rows and refusing weaker arrivals; phase 4 drops never-explored questions older than 30 local dates and prunes existing over-cap queues. Selection/exploration protection and full before/after rows keep sleep compensation reversible. No extra model call, cross-module dependency or schema migration is needed (WIVYN-190).

## Admission scaling (WIVYN-193)

Pulse reconstructs per-conversation/context node exclusions, window lines and the last owner-state line once, then incrementally absorbs its own admission writes. Temporary SQLite generation triggers invalidate that derived cache on edits, deletion or compensation; external connection writes also invalidate it through `data_version`. An epoch change replaces the cached context. Restart rebuilds from the durable injection rows. The cache owns no mind truth and adds no persistent schema.

Conversations exposes internal `ownerWorkspaces()`: an index into its append-only registry discovers newly appended owner roots once, then reads their current metadata. Pulse uses it for workspace refresh, keeping exploration/child accumulation out of that admission scan. Inclusive `workspaces()` remains the internal route for exploration and file/evidence consumers.

The trigger automaton returns at most the 64 most recently created active nodes per matched term (creation time descending, ID ascending for ties). Memory maintains sorted membership as journaled node/trigger rows change, including archival, forgetting and compensation. Automaton invalidation and rebuilding retain their existing policy. Lexical retrieval and activation parameters retain their existing rules. Measurements and remaining scaling belong in EVALS.

## Candidate lifecycle and shared input estimates (WIVYN-196)

`runtime/mind-tokens.ts` owns the admission estimator, `ceil(UTF-8 bytes / 3)`. Sleep phases 1/2/4 use it for the full system plus JSON input and retain a 1,000-token framing reserve inside the unchanged 16,000/16,000/8,000 limits. Stage 2 alternates existing and new candidates before tail trimming, reclaims orphaned episode bodies and removes whole related episodes least relevant first. Existing candidates retain oldest-review rotation.

Self merges proposals into a non-retired disposition with the same lowercase/whitespace/punctuation-normalized statement and unions support. Multiple proposals for that target coalesce into one final row operation. The appended self migration adds nullable `last_evidence_at`; every new row supplies it, and weakening does not refresh it. Historical rows start at SQL NULL; their first phase-2 plan journals the old `updated_at` as a conservative known bound before applying age/cap decisions. Historical replay itself makes no evidence-age decision. The generic row projection permits omitted nullable columns with SQL NULL semantics while keeping current proposals strict; required/custom defaults remain unsupported (ADR-0024).

Phase 2 retires candidates strictly after 30 local dates without new support, then keeps at most 64 by retiring weakest/oldest-evidence rows first. Held dispositions have no total cap. The existing 64-row model projection is a separate input limit. Maintenance runs even when that phase skips its model or rejects malformed/truncated output; all decisions join the phase-2 changeset, so whole-night compensation restores them and their evidence clocks.

## Atomic curiosity replacement (WIVYN-194)

Internal `Op.group` marks the two curiosity operations as one logical admission. Commit propagates a member's validation rejection to the group and revalidates remaining operations. Compensation propagates later-edit/current-image conflicts and refuses partial selection before append. The journal remains the commit point; normal replay only applies the decided set. Both curiosity rows apply inside pulse's existing participant transaction. See [ADR-0025](DECISIONS/0025-atomic-operation-groups.md).

Remember rewind retains both ordinary curiosity admissions and capacity replacements: the new row remains and the displaced row stays dropped. Only erase runs per-turn compensation and restores the pair through its unchanged atomic group (WIVYN-199). The original memory/emotion policies, sleep phase-4 expiry/pruning, 32-row cap and 30-local-day age are unchanged. The replacement target excludes exploring rows, while the queue's minimum intensity still includes them.


## Bounded lexical seeds (WIVYN-197)

Memory admits at most 32 query terms across the existing trigram and CJK bigram indexes, in ascending document frequency, with a cumulative posting budget of 128. Terms individually over budget are omitted. Trigram frequency uses the least frequent constituent trigram as a conservative upper bound. FTS5 instance vocabulary reads stop after 129 distinct documents, so detecting a common term does not enumerate its entire posting list. No independent frequency cache or truth table needs replay or compensation; SQLite maintains the underlying FTS transactionally. Queries within both limits retain the existing per-index bm25 ranking and one-point seed contribution. Trigger and directory seeds retain their existing path and coefficients. Appended memory migrations create the two vocabulary views; an appended pulse migration indexes injections by conversation and creation time, allowing reverse index order to satisfy the rowid tie break.


## Auxiliary completion failures (WIVYN-198)

Pi AI converts SDK HTTP errors into assistant error messages without a structured status. Core's existing shared redirect-safe fetch now observes the response status inside a request-scoped AsyncLocalStorage context owned by `models.complete`. `CompletionHttpError.status` preserves that number across all four configured API families; concurrent auxiliary requests cannot overwrite each other's status. No error-message parsing, provider-specific exception or global fetch replacement is involved. Foreground requests keep their existing transport behavior.

Pulse turns HTTP 4xx other than 401/403/408/429 into a durable `model_http_rejected_<status>` rejection, completing introspection or the current sleep phase through the existing truncated-output path. Those four exceptions, 5xx, connection failures, unavailable models and timeouts retain unlimited queue backoff and configuration-change recovery. Caller cancellation remains cancellation. Compaction does not retry a permanent HTTP rejection and returns its sanitized fallback. Output limits and queue ordering remain unchanged.


## Yielded archival planning (WIVYN-200)

Memory's internal `archive(now, signal?)` returns a promise of row operations. It reads active records strictly older than 90 days through the appended `(status, created_at, id)` index, using `(created_at,id)` keyset pages of 64. Each full page yields to the event loop and checks cancellation before proceeding. Hot rows consume scan work but no archival allowance. The oldest 128 eligible cold rows are the nightly maximum; the activation formula and `log(0.6)` threshold are unchanged. No column or persistent scan cursor is added.

Pulse awaits planning on every phase-1 path, including code-only nights and rejected model output. The operations still join the original phase-1 changeset, with complete before-images, participant validation and whole-night compensation. No decision moves into replay or application. Foreground input can run between pages; the existing kernel lets the current phase finish, then pauses before phase 2. Aborted planning leaves truth unchanged. The 50k/20k-old fixture and backlog/rollback evidence are in EVALS and the benchmark README.


Lexical seed queries fix FTS as the outer loop with `CROSS JOIN`, then look up each node by rowid and filter active status. Both trigram and CJK bigram paths retain the existing posting budget, bm25 ordering and seed weights. A full-migration query-plan regression guards against status-index scans after future node indexes (WIVYN-201).

Pulse's `model-input.ts` projects known timestamp fields only when serializing mind requests (introspection, sleep 1/2/4 and exploration). It adds one clock snapshot as `now` and `localDate`, using the same machine timezone as `localDay`; each instant carries its own offset, including DST. Internal `SettledRun.at` carries the persisted core admission timestamp in milliseconds. Storage, log replay and validators retain numeric time (WIVYN-203).

`completeMind` retries exactly once after JSON parsing fails, using the unchanged request, for introspection and sleep 1/2/4. Each attempt passes through the existing models usage accounting. Sleep review supplies `summaryBasisEpisodes` from prior accepted records intersected with surviving input episodes; accepted proposals may add summary evidence under self's unchanged validator. Stance output is a discriminated operation union (assert forbids a target; hold/revise require one), without changing the ledger's evidence or attribution rules (WIVYN-205).

WIVYN-204 replaces phase 2's implicit lexical counterexamples with citable related episodes. Memory exposes ranked evidence-backed active episodes through `relatedEpisodes(statement, excluded, before, limit)`; pulse supplies at most 24 old episodes in phase 1 (four per replay) and 32 in phase 2 (eight per candidate), pruning least relevant first within the existing 16k request budget. Verdicts explicitly classify supportingEpisodes/opposingEpisodes; self stores support/counter accordingly, preserving independence and held thresholds. [ADR-0026](DECISIONS/0026-related-sleep-episodes.md) records the choice; reflected neighbor bodies remain absent.


Conversations persist `admittedAt` from `ctx.now()` on owner and pulse admission. `settledRuns` requires this field and excludes legacy admissions rather than reading transcript timestamps; startup reconciliation uses the same boundary. Pulse accepts offset ISO dates for `settleBy` and `horizonAt`, persisting UTC milliseconds (WIVYN-207).


Pulse checks decision coverage before the journal: `missing_settlement_decision`, `missing_stance_decision` and `missing_candidate_verdict`. Settlement output adds `outcome: "no_evidence"`; stance output carries `requestId` and adds `op: "none"`. Stance limits are one per turn (at most six per merged batch). Review only checkpoints candidates with accepted verdicts (WIVYN-208).


`pulse/completeMind` projects identifier fields through `model-aliases.ts` after time serialization, then restores the parsed result before deterministic module validation. JSON-encoded support/counter/episode arrays are included, while evidence text is unchanged. Unknown alias references map to a call-local opaque unknown UUID and fail the existing validator without alias leakage. `CompletionRequest.jsonObject` enables `response_format: {type: "json_object"}` via pi-ai `onPayload` only for `openai-completions`. Invalid JSON retains one identical-input retry; no JSON repair or schema relaxation (WIVYN-209).


The introspection and sleep-1/2/4 prompt constants require all generated natural language to use the source owner conversation language, including recall cues and triggers; they remain English constants. Exact evidence quotes are unchanged. The paired memory-language evaluation observes each admission injection from the pulse database and uses independent Terra judgment of stored fact associations and answers; all evaluation stores are temporary (WIVYN-210).


`pulse/completion.ts` exports `prepareMindCompletion` and a weakly held `mindCompletionView(request)` for observing the canonical input and the exact production ID restoration function at the model boundary. Production still uses one preparation/parse/validation path. Evaluations can reconcile wire aliases with real database IDs without guessing or copying ID logic; this introduces no protocol field or persisted state (WIVYN-211).


Pulse reconstructs unresolved review IDs from the latest phase2 journal rejections, filters removed/retired sources, and prioritizes them before ordinary candidate selection. Missing fresh episode candidates are retrieved by their real IDs beyond replay(since, now). Only phase2 treats these unresolved decisions as a model trigger; phase1 keeps the original new-evidence gate. No queue table or module dependency is added (WIVYN-208 follow-up).


C2 evaluation separates canonical model observations from wire aliases using the production completion view. Candidate support/opposition is stored as aggregate distributions; explicit none/no-evidence decisions do not inflate state-operation proposal counts. Criteria use mapped target sequence for Brier halves and include uncreated expectations in settlement coverage. Chinese lexical comparison reuses memory bigrams. Evaluation transport closes completed SSE at DONE, bounds stalled requests by the existing20-minute case limit and can abort one fixture without stopping unrelated items; production completion limits are unchanged (WIVYN-212).

The models auxiliary completion adapter consumes streaming deltas with a separate request abort controller. Its wall-clock timer covers dispatch through stream termination; a suffix of more than 1,000 whitespace characters fails immediately. Neither failure aborts the caller task signal, so pulse distinguishes retryable completion failures from task cancellation (WIVYN-214).

Pulse owns one attribution paragraph reused by introspection, sleep, exploration and memory-write descriptions. The prompt/validator audit in MIND-PROMPT-VALIDATION.md documents model-visible requirements and code-only concurrency/state checks; no schema or validator changed (WIVYN-216).

Pulse appends a migration for injections.window_versions, runtime-only JSON holding versions of successfully rendered windows. injectionHistory reconstructs that metadata by epoch and keeps existing transactional/external invalidation. Rendering prioritizes memories and due concerns, owner state/mood, elapsed time, then newest windows in remaining budget; the mood_written gate still records successful insertion only (WIVYN-217).

The injections.window_versions migration is followed by an appended migration to nullable/no-default storage, preserving existing JSON. Historical injection journal rows can therefore apply and compensate through ADR-0024 without inventing a version. NULL represents no recorded rendered-window metadata.
