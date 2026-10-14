# P1-002A — standalone native Session memory store

Issue: [#24](https://github.com/Yeman-sker/Wivyn/issues/24). Frozen architecture/interface: [#23](https://github.com/Yeman-sker/Wivyn/issues/23).

Base: merged `main` **0438e29**, including PR #22. This slice adds only `apps/engine/src/memory/domain.ts`, `store.ts`, `store.test.ts` and this evidence page. **The store module exists; it is not connected to desktop or Agent.** Shared status, entry points, IPC, contracts, renderer, default test scripts and sibling modules are unchanged. No sibling branch was imported.

## Native storage and API evidence

Installed `@earendil-works/pi-durable` **1.2.0** README “Your Own State”, `dist/documents.d.ts` / `documents.js`, Harness declarations, and existing Wivyn Session-document usage were inspected. `defineDoc` accepts Session scope; `harness.snapshot(token, context)` returns `undefined` for an absent document; `harness.commit` serializes native transactions; `tx.doc(token)` supplies a mutable tracked overlay. Throwing commit callbacks roll back. Installed document materialization rejects newer versions and older versions without a migration.

`MemoryStoreDoc` defines **wivyn.memory.store v1**, Session scope. The document contains `everWritten` and at most **256** active entries. Each entry retains its public `MemoryRecord` and normalized original create payload for retry comparison after edits. No SQL statements, native schema migration, new database, provider calls, embedding/index service or dependency was added. Reads use snapshots and do not initialize an absent document. Present malformed or non-normalized state fails closed; incompatible native versions propagate an error without resetting data.

`createMemoryStore(existingHarness, context?)` returns the frozen `MemoryWritePort` plus store-only `hasEverStored()`. It owns no Harness lifecycle or storage open. Returned records are detached from native tracked overlays before commit settlement. The canonical domain exports strict Zod schemas and structural types; manual provenance permits only an optional valid public conversation UUID. Content/query/project-key bounds count Unicode code points after trimming. Source is preserved through edits; created timestamps and IDs remain stable. Genuine edits increment revision, identical edits are no-ops, and even no-ops enforce the expected revision. Active deletes enforce the expected revision; an already absent UUID returns `{ deleted: false }`.

Create retries compare the **original normalized payload**, including source, rather than current edited fields. A matching retry returns the current record; a changed payload conflicts. Deletion removes both active record and original retry payload. A later explicit create with the removed UUID is a new creation; this bounded v1 store has no unbounded tombstone ledger. `everWritten` becomes true in the first successful create commit and never clears through any store operation, including removal of the final active record.

Search normalizes text/query with Unicode NFKC and locale-independent lowercase. Full query substring matches rank ahead of records containing every whitespace-separated query token. Chinese substrings require no word segmenter. Scope/category filters use exact labels; project keys remain case-sensitive organizational labels. Equal scores sort by public UUID using code-unit comparison; list uses the same UUID order. Search defaults to ten full records and permits limits 1–10. No memory is injected into prompts by this module, and it installs no tools.

## Acceptance evidence

Tests open actual Node SQLite storage and the actual pinned Harness with empty native model and extension registries. All inputs are synthetic; no API keys or model endpoint are used.

| Requirement | Demonstrated by `store.test.ts` |
| --- | --- |
| Cross-conversation Session authority | Distinct root A and ownerless native B read the same Session record through their actual native commits; both handles exist after reopen |
| Keyless persistence | Close/reopen uses empty `createModels()`; reads, search, retry and deletion need no provider |
| Idempotency | Simultaneous identical creates through two adapters converge; normalized retry succeeds; changed original payload conflicts; original retry after edits and reopen returns current record |
| Optimistic concurrency | Overlapping edits have one winner; stale delete conflicts; update/delete overlap has one winner; missing update is explicit `not_found` |
| Bounds and capacity | 256 concurrent creates succeed, 257th fails; duplicate retry at capacity succeeds; deletion frees one slot; two competing creates yield one success |
| Search | English case/fullwidth normalization, separated tokens, Chinese substring, all categories, global/Alpha/Beta exact filters, deterministic ties, top ten, explicit limit and identical ordering after restart |
| Provenance and validation | UUID/manual-only source, preserved source/creation time, unknown-field rejection, positive safe revisions, ISO UTC timestamps, trimmed Unicode text/key/query limits |
| Active deletion/privacy history | Final removal is absent from get/list/search after reopen; sticky `everWritten` stays true before and after reopen |
| Corruption | Invalid shape, unknown fields, missing marker, untrimmed persisted text, duplicate identities, false marker with records, changed source, invalid revisions/timestamps reject without overwriting; native version 2 is preserved across failed v1 access and reopen |
| Snapshot-only reads | Missing list/get/search/privacy reads leave native Session document absent |

## Local verification

Environment: macOS ARM64 (`Darwin arm64`), Node **22.22.3**, pnpm **10.6.0**, Pi Durable/Pi AI/Chord **1.2.0**, Electron **44.7.2**, Playwright **1.64.1**. Executed in an isolated worktree based on the merged commit, without sibling code.

| Check | Command | Result |
| --- | --- | --- |
| Frozen dependencies | `pnpm install --frozen-lockfile` | Passed; lockfile unchanged |
| Typecheck | `pnpm typecheck` | Passed across workspaces and desktop test types |
| Memory integration | `pnpm exec tsx --conditions=development --test apps/engine/src/memory/store.test.ts` | 17/17 passed (7 top-level tests plus 10 subtests) |
| Existing tests | `pnpm test` | 28/28 native/contracts tests and 3/3 lifecycle tests passed |
| HTTP smoke | `pnpm smoke` | Passed |
| Build | `pnpm build` | Passed; existing upstream Zod annotation warnings |
| Bundle/privacy scan | `pnpm bundle-check` | Passed |
| Documentation | `node scripts/check-docs.mjs` | Passed: 41 Markdown files, 158 local links |
| Existing actual Desktop baseline | `pnpm e2e:desktop` | 21/21 passed on actual Electron (1.3m) |

The first Desktop setup attempt stalled downloading Electron before tests ran and was stopped. The isolated dependency installation reused the already-installed pinned Electron 44.7.2 distribution (version verified); the subsequent full `pnpm e2e:desktop` run passed all 21 scenarios with zero test retries. The expected Node experimental SQLite warning is present. No performance/model-quality improvement is claimed. The root `pnpm test` glob does **not** discover nested memory tests; the explicit command above is mandatory on this slice. Issue #27 owns adding nested tests to the default test/CI gate. Existing production build entry points do not import this standalone module yet.

## Integration handoff and limits

Issue #27 must validate optional source UUID membership against registered user conversations, authorize deliberate user writes over private IPC, reconcile sibling structural interfaces with this canonical domain, and install the read-only memory extension. Before resuming model recovery or exposing any HTTP surface, it must call `hasEverStored()` and reject unauthenticated HTTP for every ever-written store, including empty stores after deletion. This module returns that marker; it does not enforce transport authorization by itself. Project tags confer no filesystem permission or tenant isolation. Memory is untrusted reference data, never system instructions.

Deletion removes **active recall** immediately and durably on graceful reopen. It does **not** promise forensic erasure from SQLite historical deltas, WAL, backups, previous model context, transcripts or logs. Native WAL synchronous NORMAL is unchanged; power-loss survival, SIGKILL lock reclamation, encryption, retention/export/delete UI and integrated memory Electron E2E are outside this slice. No Desktop memory feature or hosted Linux proof is claimed here. Shared status remains owned by the sequential integrator.
