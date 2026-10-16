# Actual implementation status

Integration base: fetched `origin/main` **c4bb67141a0fa63a432a8c65178af30c0027fc1e**, merged PR #61 (Issue #56); parent #52 is closed. Stage 0 #63 prepares the next contracts without activating production features. No release or production-security claim.

| Capability | State | Evidence |
| --- | --- | --- |
| Pinned runtime and tooling | Pi Durable / Pi AI / Chord 1.2.0; Node 22.22.3; pnpm 10.6.0 | Frozen lockfile, installed declarations/source, offline integration tests |
| Electron desktop | Electron 44.7.2 / Playwright 1.64.1; Engine utilityProcess with Node 24.21.0 | Actual window tests, process cleanup, [E2E](E2E.md) |
| Durable conversations | Merged PR #22: create, select, rename, archive/restore real ownerless native conversations | [Migration, isolation and recovery evidence](evidence/issue-21/README.md) |
| Existing-data upgrade | Preserves root public UUID, admissions v1, ordered requests, committed answers and pending work; registry bootstrap is idempotent | Historical `59cff6d` adapter generates real SQLite upgrade fixture; repeated keyless reopen |
| Request idempotency | Scoped to conversation; identical normalized retries converge; changed payload conflicts | A/B/C reused UUID, concurrent retry and restart tests |
| Independent recovery | All user conversations configured before scheduling; interrupted calls can replay; archive never aborts work | A held while B/C answer; archived A recovers after reopen |
| Desktop admission journal | Version 2, up to 64 unresolved conversations; legacy single payload accepted; only exact matching snapshot clears its entry; short mutations and per-conversation ACK queues | Atomic mode-0600 writes, corrupt/duplicate rejection, real-window ambiguous/restart scenarios |
| Selection / drafts | Main persists selected UUID separately; corrupt preferences warn/fall back without overwriting; in-window drafts and scroll positions belong to each conversation | Real-window switching and restart tests; ordinary drafts are not saved on quit |
| Read-only workspace tools | Merged PR #20; existing three tools apply to every authorized user conversation | Existing adversarial/replay suite plus new-conversation isolation and revocation tests |
| HTTP diagnostic | v1 root-only, unauthenticated; current/prior workspace binding or sticky memory history prevents startup before recovery/listening; dynamic supplied-Agent checks | Existing native HTTP / process tests retained |
| Security boundary | Renderer sandbox, context isolation, strict sender/payload checks, CSP and private IPC | Existing Electron security assertions retained; [Security](SECURITY.md) |
| Manual long-term memory | Issue #27 integration: Session store, native read tools, private CRUD and existing management UI | [Integration evidence](evidence/issue-27/README.md) |
| Approved text actions | Private exact-preview create/replace; durable intent and startup reconciliation | [P1-004D evidence](evidence/p1-004d/README.md) |
| Local Skills | Explicit Engine directory, default-disabled discovery, persistent enablement, native list/read | [P1-004D evidence](evidence/p1-004d/README.md) |
| Agent activity | Native watch projection over bounded private v5 mailboxes, snapshot reattachment | [P1-004D evidence](evidence/p1-004d/README.md) |
| Shell, installer, release | Not implemented | Separate Issues required |

## Verification and limits

Current memory verification is in [Issue #27 evidence](evidence/issue-27/README.md). Conversation-baseline commands, artifacts and hosted CI links are in [Issue #21 evidence](evidence/issue-21/README.md). Historical evidence remains in [Issue #13](evidence/issue-13/README.md), [Issue #18](evidence/issue-18/README.md), and [Issue #19](evidence/issue-19/README.md). The temporary MonoCode-inspired shell remains the UI baseline, with its conversation sidebar and an entry point to the existing memory panel.

Only the Engine writes SQLite. One Engine, one Harness, one database and one exclusive owner lock remain. Corrupt registries/journals fail closed; no store erasure, UUID replacement or automatic stale-lock removal. Graceful exit/reopen is tested; SIGKILL lock reclamation and power-loss durability are not claimed. SQLite WAL synchronous NORMAL is unchanged. Raw private runtime errors may remain in SQLite; public snapshots contain only committed text and fixed safe failures.

No latency/model-quality improvement is claimed. Lists and snapshots are full and unpaginated; no 1k/10k scalability result. Archive is reversible metadata, not deletion or revocation. New admissions to archived conversations are rejected; existing same-payload retries and pending recovery remain valid. Creation is atomic and idempotent by a caller-supplied public UUID; the renderer retains it through ambiguous replies while the window stays open.

Workspace grants remain database-wide and Engine-only. Removing a grant prevents new reads, not reuse of historical file content. Stable user-controlled trees are required; hostile parent-directory swaps are outside the portable policy. Windows, installer/signing, native IME and OS screen-reader certification remain unverified. Remote authentication, complete retention/export/secure-erasure UX and automatic worker restart remain deferred.

PR #22 review follow-up adds independent progress while another ACK is pending, truthful journal-capacity rejection with editable unsaved drafts, and preserved corrupt selection preferences with visible fallback. Filesystem write uncertainty fails journal access closed until relaunch; no definite-unpersisted claim is made. Regression evidence is recorded in the Issue #21 evidence page.


## P1-002D integration

One Engine/Harness/SQLite owns the Session document `wivyn.memory.store`; memory is shared across independent registered conversations without copying their transcripts. Private conversations receive `memory_search` and `memory_read` alongside only the currently granted workspace tools. Manual private CRUD works keyless; the model has no memory-write tool. Strict v3 envelopes use canonical shared schemas, checked provenance, caller UUID retry semantics and optimistic revisions. The UI remounts on verified selection changes and prevents navigation during unresolved writes.

Active deletion persists across reopen. The sticky `everWritten` marker blocks unauthenticated HTTP even after final deletion, before recovery on HTTP startup and dynamically for supplied Agents and listener requests. Corrupt state fails closed. PR #31 review fix serializes the HTTP privacy check, app reservation and native submission with first-memory creates; a save during a paused HTTP snapshot or before Agent admission returns 403 without admitting the request. Private submissions and model execution do not wait on this queue. Retrieval can send memory to the configured model provider. Historical transcripts, native deltas, WAL, backups and provider data are not securely erased. See [security](SECURITY.md), [contracts](CONTRACTS.md), and [integration verification](evidence/issue-27/README.md).

## Issue #41 isolated desktop testing

`pnpm e2e:isolated` builds a source-allowlisted Linux image and runs the complete
existing Electron suite under Xvfb via OrbStack-compatible Docker. Non-root,
explicit Chromium sandbox, default-deny namespace-aware seccomp, private display,
private IPC/shared memory, runtime network disabled, no host mounts/environment
forwarding. Unique host artifact exports include logs, screenshots, traces and
HTML/JSON reports. Native macOS command, config and shared fixture reject unapproved GUI runs,
including default CLI discovery without `-c`. Local Unix-socket daemon preflight
and a pinned default builder prevent remote context/builder source upload; Linux CI remains unchanged. See [protocol](E2E.md) and
[exact verification/limits](evidence/issue-41/README.md). This infrastructure does
not certify native macOS IME/accessibility, platform integration or packaging.
After integrating PR #40, the complete isolated suite passes **30/30** (including
its three automatic-memory scenarios), with 169 core/integration and 20 script
tests passing. See [review follow-up evidence](evidence/issue-41/review-followup.md)
for exact guard/endpoint checks, artifacts and cleanup.

Historical pre-PR-#40 multi-agent verification passed two and three overlapping full baseline suites
from separate worktrees (27/27 each, exit 0). A deliberate failure returned
exit 1 and cleaned up while its peer remained running and subsequently passed.
Measurements and practical resource limits are recorded in the
[concurrent execution evidence](evidence/issue-41/concurrency.md). Regression
coverage invokes two runner processes against a barrier-controlled fake Docker
CLI, from separate worktrees and from one shared worktree, and checks unique
names/tags/artifacts, failure propagation and cleanup while the peer remains
active. The existing container architecture is unchanged; actual Docker results
are distinguished from these command-level regressions in the evidence.


## P1-003D automatic-memory integration

Private Electron chat now runs default-on, conservative automatic extraction/consolidation/persistence through the native background `wivyn.memory.extract` Task. The answer completes independently of held extraction. Registered independent conversations recall the resulting Session records through actual read-only ToolTasks. Memory Manager exposes ON/OFF, additional-provider-request disclosure, automatic/manual source, original request/evidence hash and user/automatic authority. Manual editing locks authority without replacing original provenance; deletion persists suppression, including the original identity after a scope/category edit.

`wivyn.request-origin` family members classify new admissions atomically with their unchanged v1 ledgers. HTTP and unknown legacy origins never become verified private on retry/restart. A bounded coalesced commit signal drains native cursors/receipts; startup initializes new cursors before resuming submissions. Re-enablement atomically records per-conversation completion cutoffs to exclude disabled-period work. A/C apply and B receipt/task completion share one native transaction under the existing HTTP first-memory coordinator.

[Integration evidence](evidence/p1-003d/README.md) maps connected Engine and actual Electron acceptance to commands/artifacts. The existing standalone A/B/C suites remain part of default tests. Limits: verbatim affirmative facts only; lexical checks can miss facts and do not prove complete prompt-injection resistance. At most two persisted provider attempts, one simultaneous extraction call and 32 active reservations per Session; 256 active memories, 1024 suppression keys, no eviction. Native receipts/history accumulate individually. Admission matching still reads the existing full admission ledger; returned request pages and native entry scans are bounded, but large-history lookup cost is not benchmarked. No power-loss, forensic erasure, Windows or native OS IME/accessibility certification claim.


PR #40 P2 review correction: automatic Task results now count only actual A `added`/`updated` mutations; NOOP, suppression, authority/conflict and other refusals contribute zero. A zero-write task completes with `skipped/count=0` and a skipped receipt. Final memory writes, receipt/capacity and native task outcome remain in the same coordinated transaction. Native regressions inspect outcomes and receipts across restart, including mixed ADD/NOOP batches, duplicates, user-maintained conflicts, suppression and real updates. Already-terminal historical outcomes are not rewritten.


## P1-004D integration (Issue #47, merged PR #51)

The existing Electron context bar opens **Skills & actions**. Local Skills default disabled and retain owner enablement in native Session storage. The actual model can list/read enabled instructions through Pi Durable ToolTasks. Editing/replacing instructions changes identity and defaults the replacement to disabled. A sticky Session marker blocks the unauthenticated HTTP diagnostic even after disablement or configuration/root removal.

With the existing trusted workspace grant, the model receives only `propose_text_action`, never approve/execute. A durable approval whose execution never started is never auto-executed on restart; the owner resolves it through one explicit `action_resume` that revalidates expiry, grant, target and identity on the same single-claim path. Each native invocation resolves its public conversation UUID from the verified registry and ledger. Exact immutable previews reach `ActionReview`; private decisions bind UUIDs and digest. Approval is distinct from executing and durable applied state. Ambiguous replies refresh authoritative state. Startup reconciles executing intents without replay; uncertain outcomes remain terminal. No second execution queue/runtime/database exists.

Native `watch()` and `viewState()` drive safe activity, provisional text and tool statuses. The attach reply pins stream identity before mailbox reads. Per-stream sequence gaps, replacement, overflow or disconnect reattach from a fresh snapshot. Conversation switching detaches observation without aborting work. Final answer text still comes from the existing conversation snapshot, with no duplicate Activity answer presentation.

[Integration evidence](evidence/p1-004d/README.md) records default test discovery, actual Electron scenarios, retained artifacts and command results. No exactly-once filesystem guarantee, hostile-filesystem race protection, historical activity replay, arbitrary Skill scripts, Windows certification, packaged release or native macOS accessibility certification is claimed.


## P1-005 Stage 0 MCP dependency preflight (merged PR #59)

PR #59 pinned `@modelcontextprotocol/client` 2.3.1 and initially exercised it
only in synthetic compatibility tests. That stage did not register production
MCP; merged PR #61 now supplies the opt-in integration described below.
Node 22.22.3, TypeScript 5.9.3, and installed Pi Durable 1.2.0 coexist without
upgrades. Actual Electron 44.7.2 / Node 24.21.0 utilityProcess verification and
all 41 isolated Desktop scenarios pass. Commands, protocol
negotiation and environment-inheritance caveats are documented in
[Stage 0 evidence](evidence/p1-005-stage0/README.md).
The preflight gate is complete. MCP module #60 and sibling Web/Tasks modules are merged; production integration is recorded below.


## P1-005D execution integration (Issue #56, merged PR #61)

The existing **Skills & actions** panel now mounts Web research controls, `McpManager`, and `TaskCenter`. One Engine/Harness/SQLite owns all of them. Shared Web/MCP/Tasks contracts use compiled package exports; default tests discover every module suite. Strict private v6 operations preserve older v1–v5 paths.

Web defaults disabled. Trusted startup configuration selects Brave and supplies its Engine-only key. Installing Web tools requires `WIVYN_WEB_ENABLED=1`, `WIVYN_WEB_PROVIDER=brave`, `WIVYN_WEB_API_KEY`, and an Engine restart. The panel explicitly reports that requirement; once installed it persists owner enable/revoke decisions. Missing configuration fails closed with a fixed configuration error. Every new request checks current access; previously retained sources stay private after revocation/config removal. Production DNS/socket-peer/redirect/resource policy remains unchanged.

MCP startup reads sticky settings even without configured servers. Missing/modified optional executables cannot deny unrelated private chat; their current identity cannot reuse old consent. Configuration/executable/arguments/environment stay Engine-only. Owner server/tool consent and explicit Connect are separate; restart never connects. The explicit child environment and unsafe replay policy remain. Trusted local servers are not OS-sandboxed, and owner read-only attestation is no technical guarantee.

Task creation uses a hidden independent native Conversation, excluded from ordinary chat enumeration and automatic-memory provenance. Stable public task/request IDs bind immutable instructions and the verified originating chat. Tasks get explicit Web/MCP/workspace/Action tool ceilings, with exact permission identities and no memory/Skills expansion. Startup reconciliation and abort marks precede automatic-memory reconciliation and all ordinary native recovery. Dispatch rechecks current policy, including historical prepared execution; attention/cancelled tasks cannot dispatch later tools. Both failed native receipts and committed `isError` tool results conservatively enter attention. Exact owner-approved Actions still own file publication.

Task Activity uses separate bounded attachments and never replaces active chat observation. Switching chats keeps native work alive; full app quit stops work until reopen. Cancellation cannot undo an external operation. Attention has no automatic retry/resume. Up to 64 retained tasks/four active slots and 64 opaque permission identities remain bounded; no retention eviction or cost budget is added. See [integration evidence](evidence/p1-005d/README.md) for commands, connected safety regressions, isolated Electron results and limitations.


PR #61 review correction: running tasks discover only MCP tools inside their persisted exact server/tool identity ceiling, even after the owner approves another tool. Ordinary private chats retain current full discovery; task `mcp_call` identity checks remain enforced. Ordinary registered chat tool dispatch no longer acquires an absent `wivyn.tasks` document, preserving task-free HTTP eligibility. Connected native regressions reproduce both original defects and cover task A-only discovery after B enablement, denied B invocation, ordinary A/B discovery, absent task documents and HTTP startup/read after ordinary memory lookup. See [focused review evidence](evidence/p1-005d/review-61/README.md).


PR #61 second-round correction: MCP discovery now skips a server before any `tools/list` request when none of its current persisted tool grants belongs to the task ceiling. The post-discovery fingerprint filter remains. Connected native healthy/failing-B cases record `tools/list` attempts separately from `tools/call`, prove zero extra B requests and successful A discovery, and verify ordinary chat still sends discovery to both. See [second-round evidence](evidence/p1-005d/review-61-r2/README.md).


## P1-006 Stage 0 (#63, proposed for review)

Pure strict private v7 schemas and Engine-only ports are exported but unregistered.
[ADR-0007](DECISIONS/0007-proactive-task-delivery.md) and the
[frozen parallel contract](P1-006-CONTRACT.md) define A/B/C/D ownership, time,
legacy migration, paged history/results, dispatch budgets and delivery semantics.
Installed Pi Durable/Pi AI/Chord 1.2.0 remain unchanged; Engine pins Temporal
polyfill 0.5.1. Synthetic native SQLite/dispatch/calendar/cursor proofs are in
default test discovery. Temporal also runs in actual Electron utilityProcess.
[Stage 0 evidence](evidence/p1-006-stage0/README.md) records exact checks/limits.
Production Tasks still have 64 lifetime rows and four active slots: no new
migration, scheduler, budget gate, Inbox UI, resident mode or notification wiring
is enabled. A/B/C wait for owner review/merge; #62 remains open until D acceptance.

PR #68 review follow-up adds read-only proposal discovery/lookup and a native
close/reopen synthetic handoff without Renderer payload; task pages and admission
handoffs use summaries with full-envelope escaped/UTF-8 byte-budget tests.
Routine confirmation and Action approval Inbox targets are distinct. The legacy
provider-failure test now covers a fixed UUID containing `401` without treating
that UUID as a diagnostic leak. No production service is activated. See
[review evidence](evidence/p1-006-stage0/review-68/README.md).
