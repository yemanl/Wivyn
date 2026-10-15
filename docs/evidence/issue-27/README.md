# P1-002D — long-term memory integration evidence

Issue [#27](https://github.com/Yeman-sker/Wivyn/issues/27); architecture [#23](https://github.com/Yeman-sker/Wivyn/issues/23). Branch starts from fetched merged main `ac5cd8375d677ea82a68b5ba18353c75e5a3ed78`, after [#28](https://github.com/Yeman-sker/Wivyn/pull/28), [#30](https://github.com/Yeman-sker/Wivyn/pull/30) and [#29](https://github.com/Yeman-sker/Wivyn/pull/29). Their complete descriptions, owner reviews and inline-comment endpoints were inspected before integration. PR #22 is the merged conversation foundation, not an unmerged candidate.

## Delivered integration

One Engine, one Harness and the existing SQLite remain. The existing Session store is the only memory authority; existing native read extension and existing React manager are connected rather than replaced. Canonical schemas moved into the pure contracts package and are re-exported by Engine domain and renderer types. No upstream SQLite schema change, additional index, dependency or Agent loop exists.

Engine installs/configures read tools for root, restored additional and new conversations before scheduling. Workspace tools coexist only under the unchanged grant policy. Manual keyless CRUD uses strict private v3 IPC; Engine checks provenance against registered public user-conversation IDs, preserves original-create UUID retries and optimistic revisions. Memory management bypasses chat/journal queues; shutdown drains its admitted operations.

Both review compatibility fixes are addressed: canonical schema normalization trims project labels before extension delegation/comparison; the panel has a stable client and remounts by verified selected UUID. Busy/unconfirmed writes disable navigation, so remount cannot lose a pending request during ordinary switching.

HTTP uses dynamic Engine-owned memory-history checks, including stale supplied private Agents and requests after listener startup. Sticky `everWritten` blocks HTTP after deletion/restart, before pending work resumes. Corrupt documents reject startup without overwriting data. HTTP-mode Agents install no memory tools or permit management writes.

## Native pinned API verification

Installed package manifests confirm Pi Durable, Pi AI and Chord **1.2.0**. Inspected installed Durable `dist/documents.d.ts`, `dist/harness/types.d.ts`, `define.d.ts`, ToolTask/replay implementation and the three module evidence pages. Native Session `defineDoc`, snapshot, commit and `tx.doc` own storage. Native extension registration, TypeBox parameters, `prepareArguments`, tool `replay: safe`, static sections and conversation configuration use those installed declarations. `Harness` starts paused; `submit` enables scheduling, so all registered handles are configured before the first recovery submission. Existing Chord background context and cancellation handling are retained. No latest-upstream API is assumed.

## Acceptance and regression mapping

| Requirement | Evidence |
| --- | --- |
| Manual A save / independent B recall | Actual Electron UI creates project decision; provider emits native memory_search; subsequent provider tool message contains saved ID/text; answer derives from that result |
| No transcript copy / no whole-store injection | Inspect B provider messages for absence of A-only sentinel; pre-tool request does not contain saved content; histories have independent request counts |
| Real ToolTasks | SQLite terminal `pi.tool` task assertion after full Engine shutdown; existing extension suite also proves native tool receipts and safe replay |
| Restart/read/edit/delete | Full Electron/Engine quit, reopen, memory_read in another conversation, UI edit/revision 2/future read, confirmed UI delete, search/read absence, keyless restart/empty active list |
| Sticky privacy | HTTP open rejects after desktop deletion/restart; Engine tests cover first-save dynamic supplied Agent/listener, final deletion, configured pending work and corrupt documents |
| Keyless provenance/UI | Real mounted selection switch A→B, global Chinese text/HTML-like plain text, B source UUID, zero provider calls |
| Conflict/uncertainty | Real concurrent update while editing; retained stale draft/latest review; test-host lost ACK and ambiguous pre-execution rejection retain/reconcile or retry original request |
| Workspace and slow model | Existing grant/denial/revocation tests retained; five-tool allowlist when granted, two memory tools otherwise; UI CRUD while actual provider request/ACK is held |
| Domain/security/replay | Default suites cover all categories/scopes, CJK/English, normalized labels, 256 capacity, duplicate/conflicting UUIDs, revisions/missing/deleted IDs, corruption, forbidden writable tools, interrupted replay and provider failures |
| Accessibility/layout | Actual Electron focus/Back/Escape/composition guard, forced-colors/reduced-motion and 760×560 / 900×700; memory navigation preserves draft/reading position; existing shell IME/keyboard/CSP/sandbox tests retained |

## Verification

Local environment: macOS ARM64, Node 22.22.3, pnpm 10.6.0; Electron 44.7.2 with embedded Node 24.21.0, Playwright 1.64.1. All fixtures are synthetic; provider traffic is loopback with a fake key. No real model credentials, user transcripts, memories, database or workspace files are committed.

| Check | Command | Result |
| --- | --- | --- |
| Frozen install | `pnpm install --frozen-lockfile` | Passed; lockfile unchanged |
| Typecheck | `pnpm typecheck` | Passed |
| Default tests | `pnpm test` | 91 TypeScript tests + 3 lifecycle passed; nested suites run by default |
| HTTP smoke | `pnpm smoke` | Passed |
| Build | `pnpm build` | Passed; existing upstream Rollup annotation warnings |
| Bundle/privacy | `pnpm bundle-check` | Passed; scans memory fault hooks too |
| Docs | `node scripts/check-docs.mjs` | Passed: 47 Markdown files, 179 local links |
| Actual Electron | `pnpm e2e:desktop` | 27 passed, zero retries, approximately 1.4 minutes |
| Hosted Linux | Existing CI: `xvfb-run -a pnpm e2e:desktop` | Exact final-SHA run/jobs linked in PR |

An initial full Electron run passed all 21 existing scenarios and three new scenarios; two new tests incorrectly used `innerText` on the collapsed Info UUID and were corrected to read its text content. Subsequent test locators were scoped to the visible active-memory panel/latest assistant response after preserving the hidden transcript. A later keyboard test exposed a real focus gap after loading the latest conflicted record; the panel now refocuses its editor when the focused conflict control disappears. Keyboard modality is set explicitly before asserting the forced-colors focus ring. No old assertion or test retry was weakened to hide these failures. The final run is reported separately.

Playwright attaches only isolated synthetic screenshots/traces/runtime metrics, including `memory-cross-conversation-recall` and `memory-keyless-conflict-compact`. Hosted CI uploads `electron-desktop-e2e` with seven-day retention; local ignored HTML/JSON reports are under `playwright-report/desktop` and `test-results`. Do not commit database files or raw provider messages.

## PR #31 review: HTTP admission versus first memory save

Review [5530543919](https://github.com/Yeman-sker/Wivyn/pull/31#pullrequestreview-5530543919) identified a check-to-submit race in supplied private Agents. A configured synthetic Agent with empty memory starts HTTP; the POST pauses inside its root snapshot after the initial privacy check; a private first-memory create commits; the POST resumes. The deterministic regression returned **202 instead of 403** before the fix.

HTTP now tags Agent submissions internally. A short Engine promise queue shared with memory creates encloses the fresh privacy check, app ledger reservation and actual native submit. Installed Pi Durable 1.2.0 exposes these as separate commits, so a check in only the app ledger transaction would leave a gap before native admission. The queue prevents memory creation throughout both commits; it releases on success or failure and never waits for provider completion. Private submissions bypass it; update/delete cannot turn the sticky marker from false to true.

Two deterministic gated tests pause at the HTTP snapshot and immediately before Agent submission. Both return 403 with the fixed error, leave zero app admissions/provider calls, and permit a subsequent memory retry and private submission. Sticky privacy also rejects an existing HTTP request-ID retry after deletion; the private request survives keyless reopen. Existing never-memory HTTP answer, deduplication and smoke tests remain green.

Local follow-up checks: frozen install, typecheck, **93 TypeScript + 3 lifecycle tests**, HTTP smoke, build, bundle scan and docs passed. Actual Electron: **27/27 passed**, zero retries (1.3 minutes). Hosted CI is triggered for the pushed follow-up SHA; its result must be checked separately from these local results. No performance claim is made.

## Limits and follow-ups

Deletion removes active recall, not historical SQLite deltas/WAL, backups, old conversation/tool records or provider-transmitted data. Committed tool results may remain in conversation context after deletion. Project labels are not security boundaries. Search is bounded deterministic lexical matching with exact case-sensitive project labels; there is no vector/index/quality claim. Deleted UUIDs have no permanent tombstones and may be explicitly recreated.

Panel drafts/uncertain identities are in-window only and can be lost on quit; matching refetch is an observation, not proof that a timed-out request committed. No management journal or automatic extraction is introduced. No encryption, secure erase, OS-level adversarial process isolation, hard reader cancellation, power-loss durability, native OS Pinyin/screen-reader certification, Windows, packaging, performance or prompt-injection immunity claim. Parent #23 remains open; future automatic memory is P1-003. Owner review and merge remain separate from this Draft PR.
