# P1-005C / Issue #55 verification

Independent Track C module based on main `3099e6b` (PR #51), checked against latest
`origin/main` at start. Owner review pending. The service, contracts and controlled
unmounted React task center are implemented; production wiring belongs to #56.
Per #52/#55 strict ownership, this PR does not edit STATUS, Agent bootstrap,
shared exports/test globs, Electron/IPC, other tracks or the lockfile. Track D
must update the global status/architecture/security/contracts when wiring lands.

## Acceptance evidence

| Requirement | Reproducible evidence |
| --- | --- |
| Real pinned Harness/SQLite create/dedupe/conflict | Native module test concurrently retries normalized payloads, rejects task/request identity conflicts, inspects one native hidden conversation and one index row |
| Independent chat/private history | Held task emits provisional SSE while ordinary root chat commits; root context excludes task content; public DTOs exclude native IDs and permissions |
| Binding and controlled capability restrictions | Atomic conversation binding matches task/origin/request/content; retargeting index to ordinary root fails; exact tool arrays required; new tools do not expand prior snapshots; broadened MCP permission ceiling rejects on restart |
| Native cancellation/finality | Real generation abort confirms cancelled; completed answer remains completed; held unsafe tool keeps cancellation pending until actual native idle, with terminal attention status rather than rollback claims |
| Cold recovery | Fully closed/reopened Harness factories retain committed answer and pending identity; keyless reopen never resumes model work; configured reopen reuses one admission |
| Full process interruption | Synthetic subprocess admits a real task; parent observes the local model request, SIGKILLs child, reopens SQLite in a fresh Harness, recovers same task/hidden conversation; only interrupted provider request repeats |
| Registry/submit crash gap | Injected policy-port failure after atomic reservation and before submit, then full reopen; same native ID, one provider admission, two total conversations including ordinary root |
| Missing provider, capacity, retention | Four keyless reservations reject fifth; queued cancel frees a slot; 64 lifetime records reject new identities without eviction and still accept original exact retries |
| Corruption/failure | Duplicate index rejects list/create and preserves corrupt data; invalid bindings reject; actual provider 401 becomes fixed native_failed without diagnostic text; committed-answer schema rejects false completion |
| Unsafe replay | Actual unsafe native ToolTask held across Harness close/reopen becomes needs_attention; neither native tool nor model continuation is replayed; current-provider task state is verified before global resume |
| Isolated component | Static React markup/callback tests cover escaped content/answers, origin/task cancellation binding, empty/busy submission suppression, lifecycle disclosure and requested-vs-confirmed cancellation |
| D handoff | [Module README](../../../apps/engine/src/tasks/README.md) specifies startup ordering, HTTP privacy marker/queue, invocation permission gates, Action provenance, exports, IPC, Activity and actual mounted Electron acceptance |

## Commands and results

Environment: macOS arm64, Node **22.22.3**, pnpm **10.6.0**, frozen Pi Durable /
Pi AI / Chord **1.2.0**. SQLite is the actual installed node:sqlite backend.
Only synthetic local model SSE, fake credentials and temporary fixture data.

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | pass, lockfile unchanged |
| `pnpm typecheck` | pass across contracts, Engine, web, renderer, desktop and desktop tests |
| `pnpm exec tsx --conditions=development --test apps/engine/src/tasks/*.test.ts apps/renderer/src/features/tasks/*.test.ts` | **16/16 pass**, 14 native/service tests and two isolated React tests; [TAP](module-tests.tap) |
| `pnpm test` | **276/276** core/integration + **20/20** script tests pass; shared test discovery intentionally unchanged |
| `pnpm smoke` | pass: health/configuration/input/CORS/Host/body/loopback checks |
| `pnpm build` | pass |
| `pnpm bundle-check` | pass: both frontends exclude provider/runtime; production host excludes fault flags |
| `node scripts/check-docs.mjs` | pass |
| `pnpm e2e:isolated` | **40/40 pass**, exit 0, actual Electron 44.7.2 + Playwright 1.64.1 on OrbStack Linux/aarch64/Xvfb; [result](electron-result.json) |

Local isolated artifacts: `e2e-artifacts/run-nGkJuC/`, including
`test-results/desktop-report.json`, screenshots/traces and
`playwright-report/desktop/index.html`. Container
`wivyn-e2e-3e75186a-7e6e-4e85-9f14-9da2c9ec0343` and its temporary image tag
were removed by the runner; filtered Docker process check returned no container.
The 40 Electron journeys are existing product regressions; this module is not
mounted and no new background-task Desktop journey is claimed. E2E ran against
the unchanged production entrypoints; later module-only test/schema hardening
does not change those entrypoints.

## Installed 1.2.0 API checks

Read installed `dist/types.d.ts`, `dist/harness/types.d.ts` and actual
`harness/{harness,submissions,scheduler,tool,generation}.js` sources:

- `Tx.createConversation({ownership:{kind:'ownerless'}})` plus `tx.doc` index and
  binding writes share a Session atomic commit. No raw SQL/table edits.
- `Conversation.submit` durably deduplicates by request identity, but does not
  compare immutable content; the service does that itself before native submit.
  Submit enables **global** Harness scheduling before admission.
- Conversation `abort({background:true})` marks/withdraws and awaits reached work.
  `abortTask` durably marks without itself enabling scheduling. This distinction
  permits all unsafe recovery marks before the first global resume.
- Built-in run task name is `pi.generation`; explicit abort produces an aborted
  native outcome and unanswered submission. Submission state and same-conversation
  committed assistant stop reason determine public completion.
- `pi.tool` v2 commits execute intent before dispatch and replays only stored AND
  currently safe tools. An unsafe execute checkpoint is an ambiguous effect;
  service quarantines the entire task before allowing model continuation.

## Limits

No always-on execution, Cron, daemon, second queue/database, tool grant copying,
automatic uncertain retry or retention deletion. Configured tools/permissions are
trusted injected Engine ports; current execution-time workspace/MCP/Action gates
remain mandatory. The standalone module does not secure an unwired HTTP adapter;
D must consume the sticky marker and first-create queue before exposing it.

Native SIGKILL test opens isolated Harness storage directly and does **not** use
or bypass the production Agent's ownership lock. It proves SQLite/native identity
recovery, not automatic stale-lock reclamation or power-loss durability. Real
Engine lock cleanup/recovery policy is unchanged. No arbitrary child-conversation
or subagent orchestration, finite model-cost guarantee, OS sandbox/security
certification, native macOS IME/accessibility, Windows, installer or performance
improvement is claimed. Attention tasks retain capacity until a future explicit
owner-reviewed resolution/retention workflow. Inspection over 512 native records
fails closed and must stop integration startup rather than resume partial state.
