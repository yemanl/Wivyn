# P1-003A — standalone Memory Store / Policy v2

Scope: [Issue #33](https://github.com/Yeman-sker/Wivyn/issues/33), following the frozen [Issue #32](https://github.com/Yeman-sker/Wivyn/issues/32) contract. Based on merged `main` at `0972e33026ce78f3c1243665bc50856f40d89204` (PR #31). Review-only Draft PR; do not merge automatically.

**Storage/Policy v2 is not yet connected to background learning or desktop**.

This branch provides native Session storage and Engine-private policy/transaction ports. Existing manual CRUD uses the migrated store and atomic deletion suppression. There is no background scheduler, provider call, automatic Desktop operation, disclosure, enablement control or live automatic HTTP integration. Those belong to sequential [Issue #36](https://github.com/Yeman-sker/Wivyn/issues/36), after all three standalone modules merge. No sibling branch was imported.

## Delivered behavior

- `wivyn.memory.store` is a native Pi Durable `defineDoc` at version 2 with `scope: "session"`. Native `migrate(value, fromVersion)` accepts strictly valid version 1 only. Migration preserves memory UUIDs, timestamps, revisions, original manual create payloads and sticky `everWritten`; it adds only `authority: "user"`. It invents no automatic identity or provenance.
- Strict validation checks the old shape before migration, then canonical v2 state and original provenance. Present values must already be normalized. Unknown fields, malformed values, duplicate UUIDs/identities, false privacy markers and unsupported newer native versions fail closed without SQL mutation, reset or truncation.
- Public records accept manual and automatic sources, authority, normalized optional identity and optional `latestAutoEvidence`. Authority is optional for legacy public consumers only; every persisted v2 row requires it. Desktop `MemoryCreateSchema` remains strict/manual-only and rejects renderer-supplied authority or automatic source. Existing v3 operations are unchanged.
- Automatic rows start with `authority: "automatic"`. Automatic updates preserve initial `source` and record current automatic provenance in `latestAutoEvidence`. Any accepted manual edit, including an unchanged text or empty patch, locks an automatic row to `authority: "user"` and increments its revision. Manual edits preserve initial source and cannot introduce a duplicate canonical identity.
- An automatic add validates live identity uniqueness, existing normalized content (including legacy manual rows), scope, suppression, enablement and the 256-active-row limit. It also checks the original automatic identity of every active user-owned row, returning `skipped/user_owned` if a user moved that fact to another scope/category. This protects the original identity before deletion, without changing original provenance or adding suppression entries. It never evicts a row. Updates additionally require the same canonical identity, target UUID, current optimistic revision and automatic authority. An already-applied identical update replay is a no-op; stale competing updates conflict.
- Store list/get/search expose all active rows with metadata, including automatic rows; returned objects cannot mutate stored state. Initial automatic creation sets sticky `everWritten`, which deletion never clears.

## Policy and deletion semantics

`wivyn.memory.policy` is a separate native version-1 Session document, initially `{ automaticEnabled: true, suppressionOverflow: false, suppressions: [] }`. `createMemoryPolicy(harness)` is Engine-private and exposes keyless `get()` and `setAutomaticEnabled(boolean)`. It adds no IPC or HTTP method. Enabling changes only the policy; it schedules no backfill.

Suppression is a deduplicated set of at most **1024** tagged SHA-256 keys. Canonical identity hashes an unambiguous tuple of scope, category, NFKC/lowercase/trim subject and attribute keys (1–80 Unicode code points each). Project labels retain their exact case. Scope serialization is independent of object property order. Legacy content fingerprints hash scope plus NFKC/lowercase/trim/whitespace-collapsed text, across categories within that scope. These are structural matching rules, not a semantic or tenant-security boundary.

Manual deletion checks revision, records suppression and removes the active row in the **same native commit**. Automatic-origin rows suppress their canonical identity; legacy manual rows suppress a normalized-content fingerprint. Both the current record and original create payload are considered, so editing text/scope/category before deletion does not let an original request restore its original key/content. A subsequent manual create remains allowed and never clears suppression. Different automatic request IDs and restart do not bypass matching suppression.

A full suppression set blocks automatic writes. If a delete needs another key when full, deletion still succeeds atomically and latches `suppressionOverflow: true, automaticEnabled: false`; old keys remain intact. That latch cannot be cleared by enabling. Recovery needs a separately designed explicit policy-management/migration action; this slice offers no reset. If policy is corrupt or from an unsupported native version, automatic writes and enablement changes fail closed; deletion also fails without removing the row, because it cannot safely persist delete intent. Manual create/edit and store reads remain available when only policy is corrupt.

This does **not** claim perfect paraphrase suppression or secure erasure. Historical SQLite deltas/WAL, backups, transcripts and provider copies remain outside active deletion guarantees. A different identity and different normalized content can evade structural suppression; the consolidator/integrator must remain conservative.

## Transaction handoff to Issue #36

`applyAutoDecisionInTx(tx, decision, trustedEvidence)` in `apps/engine/src/memory/store.ts` accepts the structural decisions frozen in #32, with separate strict Engine-internal schemas. It returns `{ outcome, reason, record? }`, where outcome is `added`, `updated`, `noop`, `skipped` or `conflict`. Validation/provenance-shape errors and corrupt documents throw; there is no automatic retry loop.

The caller must:

1. Validate actual terminal/answered committed user input, exact normalized quote, sensitivity, public registered conversation/request IDs and Engine-derived evidence hash. The port defensively validates strict shapes, UUIDs, hash format and candidate/evidence quote equality; it cannot authenticate completed input from UUID/hash syntax alone. Never pass an extractor's claimed source as trusted evidence.
2. Enter the **same Engine HTTP-admission coordination mechanism as manual first-memory creation** around the native final commit. Do not call this port behind that guard in a running HTTP-capable Engine. Do not hold that queue while calling a model.
3. Invoke the port inside the native Task's `runtime.commit` callback, using its supplied transaction, and persist the decision outcomes/processing receipt or checkpoint in that **same commit**. The port neither opens another Harness nor starts a nested commit. A receipt failure must roll back both memory and sticky marker; a test demonstrates this with an intentionally failed combined native commit. The integrator owns bounded completion receipts/cursors and scheduling dedupe; this module does not add a growing decision ledger.
4. Respect final outcomes and replan/skip stale revisions. A final commit after disablement checks live policy and ignores the in-flight result. The port performs no LLM call and cannot undo a provider call already sent.

Replay/concurrent add converges through live canonical identity checks. Repeated updates with the same applied evidence/text are no-ops; other stale plans conflict. The port does not autonomously delete or clear suppression. All provider scheduling, task registration, provenance authentication and HTTP coordination remain integrator responsibilities.

**Existing read-tool/UI integration limit:** `memory/extension.ts` still projects only the original manual record fields/source, and its prompt describes manual memory. It does not yet carry automatic source request/hash/authority/identity metadata. D must upgrade and verify that projection plus the mounted Desktop UI before admitting automatic work. Store-level get/search/list support automatic rows now; this branch makes no end-to-end automatic tool-recall claim.

**Planner key integration limit:** the current C planner (#37) uses a different identity/fingerprint encoding from A's hashed persisted suppression keys. D must adapt those at the integration boundary and use A's transactional live checks as the final authority; do not compare the two encodings as interchangeable keys or change either frozen track unilaterally.

## Review correction — original identity after user edit

The [blocking review](https://github.com/Yeman-sker/Wivyn/pull/38#discussion_r4282144527) identified that moving an automatic memory to a new category/scope and changing its text left the original identity available for another automatic add **before deletion**. The ADD transaction now checks persisted `entry.original` for all active user-owned automatic-origin rows before allowing insertion, returning `skipped/user_owned` for the former identity. No migration, suppression mutation, manual API or integration wiring change is required. Original provenance and manual create idempotency remain intact.

The new real Pi Durable + SQLite regression has six subcases: category-only, scope-only and combined changes, each with auto-first and edit-first competing native commits. Before the fix all six subcases failed. After the fix they all pass: replaying the original evidence or submitting the old fact with a different request ID produces no second active row, both before and after a full Harness close/reopen. The test also verifies the edited row's authority/revision/source, unchanged original payload and absence of deletion/suppression changes. The full suite now passes **118** unit/integration tests plus **3** lifecycle tests.

## Tests and compatibility fixture edits

`apps/engine/src/memory/policy.test.ts` and `store.test.ts` use installed real Pi Durable **1.2.0**, Pi AI/Chord **1.2.0**, native Harness transactions and **node:sqlite** in isolated temporary directories, without credentials or external model calls. The v1 migration fixture is created through an actual native version-1 Session document, closed and reopened with v2, then checked again after a subsequent restart. No hand-edited SQLite tables or fake store are used.

Coverage includes edited and untouched manual v1 records, original-create retries and empty sticky v1 state; strict corruption/no-repair checks; automatic provenance, concurrent identity adds and revision updates; same-identity replay, conflicting content and scope; user authority locking, duplicate-identity manual-edit rollback; deletion/restart/different request suppression; original payload suppression after manual edits; fingerprint normalization and exact project case; manual re-add; keyless toggle and final-write refusal; capacity/no eviction; full/unsupported/corrupt policy; malformed evidence and whole-commit rollback.

Only these preexisting schema-sensitive fixtures change:

- `store.test.ts`: the unsupported future version moves from 2 to 3 because 2 is now implemented.
- `memory-integration.test.ts`: assert the existing saved manual source discriminator before resending it to the intentionally manual-only create API. HTTP test behavior is unchanged.
- `memory/extension.test.ts`: narrow the existing manual fixture source before create, and explicitly expect the existing manual-only tool projection rather than spreading new store metadata into its expected wire response. Existing replay, timestamps and revision assertions remain intact. Automatic tool projection is assigned to D, not silently claimed here.

Shared status/architecture/security/roadmap/E2E docs, app wiring, Desktop code, package manifests and the contracts barrel are untouched as required by #32/#33. This scoped evidence is the status/handoff record for the standalone branch.

## Reproducible validation

Local environment: macOS ARM64, Node **22.22.3**, pnpm **10.6.0**, Electron **44.7.2**, Playwright **1.64.1**. Desktop tests run the real Electron executable and utilityProcess with offline synthetic provider data; no browser-only substitute or real provider access. SQLite experimental warnings and upstream Zod/Rollup annotation warnings are expected.

| Check | Command | Result |
| --- | --- | --- |
| Frozen dependencies | `pnpm install --frozen-lockfile` | Passed; no dependency/lockfile changes |
| Typecheck | `pnpm typecheck` | Passed |
| Unit/integration/lifecycle | `pnpm test` | Passed: 118 unit/integration tests + 3 lifecycle tests, zero failures |
| Diagnostic smoke | `pnpm smoke` | Passed |
| Production build | `pnpm build` | Passed |
| Bundle boundary | `pnpm bundle-check` | Passed |
| Documentation links | `node scripts/check-docs.mjs` | Passed: 48 Markdown files, 179 local links |
| Existing actual Desktop regression | `pnpm e2e:desktop` | Review-fix rerun passed: all 27 actual-Electron tests, zero retries (1.5 minutes) |

Electron artifacts remain in ignored `test-results/desktop-report.json`, `test-results/desktop/` and `playwright-report/desktop/`; hosted CI uploads its synthetic screenshots/traces/reports using the existing workflow. No private databases or transcripts are committed. No performance or model-quality claim is made. Local actual-Electron regression is not evidence of the future automatic HTTP race or automatic Desktop experience; D must add that acceptance coverage. Windows, power loss, SIGKILL recovery, native IME/screen-reader certification, release packaging and secure erasure are not verified here.
