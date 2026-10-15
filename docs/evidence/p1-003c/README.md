# P1-003C: standalone advisory memory consolidator

Implements [Issue #35](https://github.com/Yeman-sker/Wivyn/issues/35) under the frozen [Issue #32 contract](https://github.com/Yeman-sker/Wivyn/issues/32), based on merged PR #31 (`0972e33026ce78f3c1243665bc50856f40d89204`).

**Standalone advisory consolidation planner; no autonomous writes or app integration yet.** No memory behavior changes in the running Desktop. Owner review is requested before merging; this track must not be described as completed automatic learning.

## Scope and API

Only new `apps/engine/src/memory/consolidator.ts`, `consolidator.test.ts` and this evidence page are owned by this track. Shared status, architecture, security, contracts, manifests, store, native task registration and Desktop code remain exclusively assigned to the other tracks by #32/#35.

`planAutomaticMemories({ candidates, existingRecords, suppressedIdentities, suppressedFingerprints })` returns at most three `add`, `update`, `noop` or `skip` decisions. Local structural mirrors compile on the merged v1 baseline without importing unmerged A/B code. The record projection needs only id/category/scope/identity/text/authority/revision; full canonical records with source and timestamps can be supplied structurally. Provenance never grants authority. The function performs synchronous computation only; its sole import is the built-in SHA-256 implementation. No database, Harness, model, filesystem, network, clock or random source is used.

Inputs are Engine-validated candidates, at most 256 validated active records, and a validated finite policy snapshot. More than three candidates or 256 records throws `RangeError('planner_input_limit')`; invalid identity keys throw `RangeError('invalid_identity')`. Empty/oversized candidate content produces `skip`. The planner cannot validate a quote against a real user turn because the original turn is deliberately outside its API; evidence origin, exact-substring matching, sensitivity and extraction validation remain B/D responsibilities.

## Deterministic rules and coverage

| Requirement | Implementation and test evidence |
| --- | --- |
| Identity isolation | JSON tuples of exact trimmed scope, category and NFKC/lowercase/trim keys; 1–80 normalized Unicode code points; preserves project case and separates global/project/category. Tests cover mixed Chinese/English, fullwidth keys, expansion, supplementary-plane limits and delimiter collisions. |
| Equivalent content | NFKC/lowercase/trim plus collapsed Unicode whitespace. Same identity/content is `noop`, independent of source or turn IDs. |
| Batch collisions | Sort by identity/content/serialized candidate, independent of caller order. Equivalent same-identity candidates yield one proposed result and remaining `noop`; conflicting values all `skip`. Repeated references to the identical object are covered. Nearby content with different batch identities skips. |
| Manual authority | Equivalent manual legacy content yields `noop`; nearby content yields `skip`. An exact user-owned identity never updates, even with auto provenance. Conflicting active identities skip regardless of record order. |
| Explicit corrections | Only a small anchored set of affirmative whole sentences supports replacement, including `We have now switched to Tauri` and `我们正式决定改为 Tauri`. The complete proposed text must equal the evidence after content normalization and optional final sentence punctuation. A concrete single ASCII identifier (1–80 characters) is required as the new value. Differing text alone, conditions, uncertainty, negation, questions, quotes, alternatives and unrelated evidence skip. Target id/revision come exclusively from the active record. |
| Suppression | Identity and scoped normalized-content fingerprint block replay, including fresh source/request IDs, changed keys, case/fullwidth/whitespace changes, and otherwise valid corrections. No suppression mutation or manual restore exists here. |
| Snapshot safety | Deep-frozen input tests, permutation/repeat stability, source metadata spoofing checks and replan after concurrent user edit. Revision overflow skips. A full store skips adds without eviction; room is reserved for earlier proposed adds. |

The lexical nearby check detects containment or at least two shared word/CJK-bigram tokens covering half the smaller token set. It is a conservative suspicion signal and always skips; it never proves semantic equivalence or authorizes updates. It can skip unrelated facts with shared vocabulary and miss paraphrases with different vocabulary. No perfect paraphrase suppression or semantic classifier is claimed. Unrecognized corrections, multiword/non-ASCII replacement values and normalized fact rewrites that differ from the evidence are intentionally omitted until reviewed fixtures justify extending the grammar.

## Integration handoff to #36

These string encodings are **local planner adapter formats**, not a change to A's persisted policy schema:

- `consolidatorIdentityKey(value)`: `JSON.stringify([scopeTuple, category, normalizedSubject, normalizedAttribute])`, where the scope tuple is `["global"]` or `["project", exactTrimmedProjectKey]`.
- `consolidatorFingerprint(value)`: lowercase hex SHA-256 of UTF-8 `JSON.stringify([scopeTuple, category, normalizedContent])`.

D must consolidate structural mirrors onto A's canonical types and map the validated policy snapshot to these encodings, or replace the helpers consistently with A's canonical encoding. Never pass a differently encoded suppression snapshot and assume it is effective. Do not change or discard existing deletion intent during that adaptation.

**Every ADD/UPDATE is advisory.** A/D must atomically recheck latest enablement and valid policy, suppression, identity uniqueness, user authority, target id/revision, capacity and sticky `everWritten` inside native commit. The same Engine first-memory/HTTP coordination used by manual creation must protect automatic creation. Persisting the extraction checkpoint and processing completion/idempotency is outside this pure module. Replaying an old plan is never authorization to overwrite a later user edit or deletion. Replanning against the supplied updated user-owned revision skips; actual race/SQLite commit tests belong to A/D.

## Validation

Local environment: macOS 27.0.1 ARM64, Node 22.22.3, pnpm 10.6.0; pinned Pi Durable/Pi AI/Chord 1.2.0, Electron 44.7.2 and Playwright 1.64.1. All fixtures use synthetic offline data; no configured provider calls or private user data are required. No performance or model-quality claim is made.

| Check | Command | Result |
| --- | --- | --- |
| Frozen dependencies | `pnpm install --frozen-lockfile` | Passed; lockfile unchanged. pnpm reported ignored dependency build scripts; no approval/configuration changes were made. |
| Pure planner | `pnpm exec tsx --test apps/engine/src/memory/consolidator.test.ts` | 15/15 passed. |
| Typecheck | `pnpm typecheck` | Passed, including Desktop test types. |
| Default tests | `pnpm test` | 108/108 TypeScript tests plus 3/3 lifecycle tests passed; includes existing real Pi Durable/SQLite integration suites. |
| HTTP baseline | `pnpm smoke` | Passed. |
| Build | `pnpm build` | Passed; existing upstream Zod annotation warnings only. |
| Bundle boundary | `pnpm bundle-check` | Passed, both frontend bundles and production host. |
| Documentation | `node scripts/check-docs.mjs` | Passed: 45 Markdown files, 179 local links. |
| Actual Electron baseline | `pnpm e2e:desktop` | 27/27 passed in 1.3 minutes, one worker, zero retries; real Electron + Engine utilityProcess + Pi Durable/SQLite. |

The Electron binary download attempt exceeded the command deadline. The exact pinned 44.7.2 binary already installed in the original checkout was reused through an ignored local dependency symlink/path file; no source, manifest or lockfile adjustment. The initial foreground Electron test invocation was interrupted by the command deadline after 18 passing tests; its remaining app was terminated gracefully. The full suite was then launched in the background to permit completion. Final full-run results are recorded above; the partial run is not counted as a pass.

Generated artifacts remain ignored in `test-results/desktop-report.json`, `test-results/desktop/` and `playwright-report/desktop/`. No SQLite data, traces or transcripts are committed. Pure C tests intentionally do not apply any plan to SQLite; native writes/recovery and feature-level Electron acceptance belong to #36 after A/B/C merge. Windows, native IME, OS screen readers, packaging and semantic recall quality remain unverified.
