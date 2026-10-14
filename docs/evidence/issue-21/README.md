# Issue #21: durable multi-conversation evidence

Base: merged `main` **59cff6d** (PR #20). This is an owner-review candidate, not a release. Synthetic inputs only; no private SQLite, prompts, provider credentials or workspace files are committed.

## Runtime API verification

Frozen install retains Pi Durable, Pi AI and Chord **1.2.0**. Installed `dist/harness/types.d.ts`, `dist/harness/harness.js`, and `dist/types.d.ts` confirm:

- `createConversation({ ownership: { kind: "ownerless" }, agent?, init? }, context)` runs agent configuration and `init(tx, nativeId)` inside the native creation commit.
- `conversation(nativeId, context)` reopens stateless handles; native IDs are branded **numbers**, not public UUIDs.
- Session-scoped `defineDoc` uses `tx.doc(token)` and `harness.snapshot(token, context)`; conversation docs keep their explicit native ID.
- `submissionByRequest(nativeConversationId, requestId)` scopes deduplication. Submit enables session scheduling, so every handle is configured before recovery submits begin.

The app adds only `wivyn.conversations` version 1 as a session document. Root keeps its exact app UUID and admissions v1. Additional ownerless conversations, ledgers and registry mappings commit atomically. No upstream schema/table writes or new dependencies.

## Reproduction and results

Local environment: macOS arm64, Node **22.22.3**, pnpm **10.6.0**; real Electron **44.7.2**, embedded Node **24.21.0**, Playwright **1.64.1**. Deterministic local HTTP/SSE provider; no external model key/network model call. These are correctness tests, not speed/model-quality measurements.

| Gate | Command | Result |
| --- | --- | --- |
| Frozen dependency install | `pnpm install --frozen-lockfile` | Pass; no lockfile/runtime version change |
| Strict types | `pnpm typecheck` | Pass |
| Contracts/Engine/offline integration | `pnpm test` | 28/28 plus 3/3 lifecycle tests pass |
| HTTP diagnostic compatibility | `pnpm smoke` | Pass |
| Production build | `pnpm build` with fake key sentinels | Pass; nonfatal upstream Zod annotation warnings |
| Renderer secret/runtime boundary | `pnpm bundle-check` | Pass |
| Documentation links | `node scripts/check-docs.mjs` | Pass |
| Actual Electron | `pnpm e2e:desktop` | 21/21 pass locally (real Electron); all original sixteen retained |
| Hosted Linux | Existing CI uses `xvfb-run -a pnpm e2e:desktop` | Branch run linked below |

## Acceptance matrix

| Requirement | Observable evidence |
| --- | --- |
| Genuine durable conversations | Fresh root + concurrently created B/C, concurrent same-UUID creation retries and post-reopen retry converge, native provider execution and reopen, stable metadata/order, rename trim/bounds, archive/restore |
| Legacy SQLite upgrade | `fixtures/legacy-agent.ts` is the pre-change adapter from `59cff6d`; it generates a committed root turn, interrupted second turn and legacy single-pending journal. New adapter preserves exact public UUID, request IDs/order, committed answer and pending outcome across two keyless migrations, then resumes/retries once |
| Context and request isolation | A/B/C use one identical request UUID with distinct prompts/answers; provider messages contain only the owning chat's prior turns; duplicate B converges; changed B conflicts; unknown IDs reject |
| Independent recovery | A provider held open while B/C settle; two independently pending native tasks also recover together; archived A remains pending and recovers after configured restart; B/C committed answers do not replay; second B request includes only B context |
| Corruption / immutable journal | Invalid registry fails startup without replacing its contents or root UUID. Legacy journal loads unchanged; v2 entries roundtrip separately with mode 0600; duplicates/corrupt JSON fail closed without changing the stored file |
| Navigation / lost ACK | Real Electron retains original A while B submits; restart reconciles each independently. Before-admission case retains two original entries through graceful Engine disconnect and full restart; UI retries preserve IDs and payloads |
| Selection and drafts | Main-only selection file; reads do not change selection. Real UI preserves in-window drafts while switching, restores archived selection after restart, disables new archived inputs, then restores |
| Workspace / private boundaries | New authorized native conversation executes actual read tool; root stays empty. Revoked grant omits tools in a new conversation and native ToolTask rejects fabricated reads. Prior grant still prevents HTTP startup; existing sender/sandbox/CSP/cleanup tests remain |
| Existing desktop behavior | Eleven original scenarios retained, including keyboard/IME guards, native clipboard cap, theme, forced colors, reduced motion, 760×560/900×700 geometry and process/lock cleanup |

## Artifacts and hosted CI

The final local report is `playwright-report/desktop/index.html`; JSON is `test-results/desktop-report.json`. Each actual launch captures synthetic screenshots, trace ZIP, runtime versions and whole process-tree observations. CI uploads these as `electron-desktop-e2e` with seven-day retention. SQLite and runtime prompt records are not uploaded. Hosted job links for the exact candidate are recorded in the Draft PR. [Branch CI history](https://github.com/Yeman-sker/Wivyn/actions?query=branch%3Acodex%2Fissue-21-conversations) retains each run and its downloadable `electron-desktop-e2e` artifacts. The initial implementation `9ef0b1a` passed [verify](https://github.com/Yeman-sker/Wivyn/actions/runs/38633103171/job/116089417236) and [all sixteen hosted Electron scenarios](https://github.com/Yeman-sker/Wivyn/actions/runs/38633103171/job/116089417816); the creation-idempotency follow-up uses the same gates.

## Limits requiring owner review

- Review migration/root UUID preservation, session creation commit, journal migration and selection separation before merging.
- Archive is reversible metadata, not cancellation/deletion/erasure; pending archived work can resume against the configured provider. Review this deliberate behavior and compact sidebar usability.
- 64 unresolved conversations maximum in main's journal; lists/transcripts remain full snapshots without pagination or a large-history benchmark. Ordinary unsent drafts/scroll positions survive navigation only while the window stays open.
- Creation retries reuse a caller-supplied public UUID and return existing metadata. The renderer retains that creation UUID in-window; after restart, use the persisted list to find a previously created conversation. No automatic model naming.
- No long-term memory, writable tools, new grants, installer, Windows verification, native IME/screen-reader certification, hostile-filesystem isolation, exactly-once provider calls, power-loss claim or automatic stale-lock cleanup.

## Selected actual-window captures

![Archived B with retained history at 900×700](multi-archived-900.png)

![Existing compact reading/composer layout with real sidebar at 760×560](compact-760.png)


## PR #22 review follow-up

The follow-up addresses both blocking findings and both non-blocking comments from [review 5524535029](https://github.com/Yeman-sker/Wivyn/pull/22#pullrequestreview-5524535029). Submission/ACK ordering is per conversation; only short journal mutations share a queue. Snapshot IPC is outside that queue and clears only exact current matches. Selection uses its own file queue. New-capacity failures return a strict definite-rejection DTO before write/admission and leave an editable unsaved draft. Uncertain write failures fail journal access closed until disk reread on relaunch. Corrupt selection preferences warn/preserve/fall back without blocking valid history; contract version prose now reflects private v2 and HTTP v1.

Five new [actual-Electron regressions](../../E2E.md#pr-22-review-regressions) prove B commits before A's ACK promise settles, 64/65 capacity plus retained-input restart/retry, corrupt-selection history, concurrent journal writes/retries and a real filesystem failure. Existing migration, A/B/C isolation, native recovery, authorized/revoked tools, sandbox/CSP, keyboard/IME, compact layout and archive/restore tests remain unchanged. Frozen install, typecheck, 28 contracts/Engine tests, 3 lifecycle tests, smoke, sentinel build, bundle scan, docs and 21 Electron tests pass locally on macOS arm64 with offline fixtures. Exact machine-readable desktop results are in [local results](local-results.json). The final commit's hosted Linux CI/run/artifact links are recorded in the existing PR #22 and Issue #21 verification comment.

Known limits remain: ordinary unsent drafts are not saved across quit; capacity is 64; uncertain filesystem failure requires reopen/investigation; corrupt selection preferences require owner repair for persistent selection. No power-loss, exactly-once provider, installer, Windows or native OS IME/accessibility certification is claimed.
