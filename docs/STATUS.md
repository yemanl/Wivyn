# Actual implementation status

Integration branch for #67: `integration/p1-006d`, from fetched `origin/main` **012434c30576d91e12ec4d1ac80940f61f4a09fe** (merged Stage 0 and A/B/C). Changes below are delivered on this review branch; owner review/merge remains pending. GitHub #62 was independently closed by Yeman-sker at 2026-10-16T15:56:06Z; this integration does not close or reopen it. No release or production-security certification claim.

| Capability | State | Evidence |
| --- | --- | --- |
| Pinned runtime and tooling | Pi Durable / Pi AI / Chord 1.2.0; Node 22.22.3; pnpm 10.6.0 | Frozen lockfile, installed declarations/source, offline integration tests |
| Electron desktop | Electron 44.7.2 / Playwright 1.64.1; Engine utilityProcess with Node 24.21.0 | Actual window tests, process cleanup, [E2E](E2E.md) |
| Durable conversations | Merged PR #22: create, select, rename, archive/restore real ownerless native conversations | [Migration, isolation and recovery evidence](evidence/issue-21/README.md) |
| Existing-data upgrade | Preserves root public UUID, admissions v1, ordered requests, committed answers and pending work; registry bootstrap is idempotent | Historical `59cff6d` adapter generates real SQLite upgrade fixture; repeated keyless reopen |
| Request idempotency | Scoped to conversation; identical normalized retries converge; changed payload conflicts | A/B/C reused UUID, concurrent retry and restart tests |
| Independent recovery | All user conversations configured before scheduling; interrupted calls can replay; archive never aborts work | A held while B/C answer; archived A recovers after reopen |
| Desktop admission journal | Version 2, up to 64 unresolved conversations; legacy single payload accepted; only exact matching snapshot clears its entry; short mutations and per-conversation ACK queues | Atomic mode-0600 writes, corrupt/duplicate rejection, real-window ambiguous/restart scenarios |
| Selected-conversation Find | Issue #75 selected saved-history Find; 59/59 isolated Electron tests and required gates passed at 54647f8 (supplied controller evidence) | [Scope, local checks and acceptance map](evidence/issue-75/README.md) |
| Selection / drafts | Main persists selected UUID separately; corrupt preferences warn/fall back without overwriting; in-window drafts and scroll positions belong to each conversation | Real-window switching and restart tests; ordinary drafts are not saved on quit |
| Read-only workspace tools | Merged PR #20; existing three tools apply to every authorized user conversation | Existing adversarial/replay suite plus new-conversation isolation and revocation tests |
| HTTP diagnostic | v1 root-only, unauthenticated; current/prior workspace binding or sticky memory history prevents startup before recovery/listening; dynamic supplied-Agent checks | Existing native HTTP / process tests retained |
| Security boundary | Renderer sandbox, context isolation, strict sender/payload checks, CSP and private IPC | Existing Electron security assertions retained; [Security](SECURITY.md) |
| Manual long-term memory | Issue #27 integration: Session store, native read tools, private CRUD and existing management UI | [Integration evidence](evidence/issue-27/README.md) |
| Approved text actions | Private exact-preview create/replace; durable intent and startup reconciliation | [P1-004D evidence](evidence/p1-004d/README.md) |
| Local Skills | Explicit Engine directory, default-disabled discovery, persistent enablement, native list/read | [P1-004D evidence](evidence/p1-004d/README.md) |
| Agent activity | Native watch projection over bounded private v5 mailboxes, snapshot reattachment | [P1-004D evidence](evidence/p1-004d/README.md) |
| Proactive plans, budgets and Inbox | P1-006D production entrypoints on this review branch; exact owner confirmation, paged task/result history, default-off resident/notifications | [Connected and Electron evidence](evidence/p1-006d/README.md) |
| Shell, installer, release | Not implemented | Separate Issues required |

## Verification and limits

Current memory verification is in [Issue #27 evidence](evidence/issue-27/README.md). Conversation-baseline commands, artifacts and hosted CI links are in [Issue #21 evidence](evidence/issue-21/README.md). Historical evidence remains in [Issue #13](evidence/issue-13/README.md), [Issue #18](evidence/issue-18/README.md), and [Issue #19](evidence/issue-19/README.md). The temporary MonoCode-inspired shell remains the UI baseline, with its conversation sidebar and an entry point to the existing memory panel.

Only the Engine writes SQLite. One Engine, one Harness, one database and one exclusive owner lock remain. Corrupt registries/journals fail closed; no store erasure, UUID replacement or automatic stale-lock removal. Graceful exit/reopen is tested; SIGKILL lock reclamation and power-loss durability are not claimed. SQLite WAL synchronous NORMAL is unchanged. Raw private runtime errors may remain in SQLite; public snapshots contain only committed text and fixed safe failures.

No latency/model-quality improvement is claimed. Ordinary conversation lists and chat snapshots are full and unpaginated; proactive/task/Inbox history uses bounded signed pages; no 1k/10k scalability result. Archive is reversible metadata, not deletion or revocation. New admissions to archived conversations are rejected; existing same-payload retries and pending recovery remain valid. Creation is atomic and idempotent by a caller-supplied public UUID; the renderer retains it through ambiguous replies while the window stays open.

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

Task Activity uses separate bounded attachments and never replaces active chat observation. Switching chats keeps native work alive; full app quit stops work until reopen. Cancellation cannot undo an external operation. Attention has no automatic retry/resume. That historical integration had 64 retained tasks/four active slots. P1-006D below replaces lifetime retention with paged storage and persistent dispatch allowances; four active slots and at most 64 exact permission identities remain. See [integration evidence](evidence/p1-005d/README.md) for commands, connected safety regressions, isolated Electron results and limitations.


PR #61 review correction: running tasks discover only MCP tools inside their persisted exact server/tool identity ceiling, even after the owner approves another tool. Ordinary private chats retain current full discovery; task `mcp_call` identity checks remain enforced. Ordinary registered chat tool dispatch no longer acquires an absent `wivyn.tasks` document, preserving task-free HTTP eligibility. Connected native regressions reproduce both original defects and cover task A-only discovery after B enablement, denied B invocation, ordinary A/B discovery, absent task documents and HTTP startup/read after ordinary memory lookup. See [focused review evidence](evidence/p1-005d/review-61/README.md).


PR #61 second-round correction: MCP discovery now skips a server before any `tools/list` request when none of its current persisted tool grants belongs to the task ceiling. The post-discovery fingerprint filter remains. Connected native healthy/failing-B cases record `tools/list` attempts separately from `tools/call`, prove zero extra B requests and successful A discovery, and verify ordinary chat still sends discovery to both. See [second-round evidence](evidence/p1-005d/review-61-r2/README.md).


## P1-006 Stage 0 (historical #63, merged PR #68)

At the Stage 0 checkpoint, pure strict private v7 schemas and Engine-only ports were exported but unregistered.
[ADR-0007](DECISIONS/0007-proactive-task-delivery.md) and the
[frozen parallel contract](P1-006-CONTRACT.md) define A/B/C/D ownership, time,
legacy migration, paged history/results, dispatch budgets and delivery semantics.
Installed Pi Durable/Pi AI/Chord 1.2.0 remain unchanged; Engine pins Temporal
polyfill 0.5.1. Synthetic native SQLite/dispatch/calendar/cursor proofs are in
default test discovery. Temporal also runs in actual Electron utilityProcess.
[Stage 0 evidence](evidence/p1-006-stage0/README.md) records exact checks/limits.
At that checkpoint production Tasks still had 64 lifetime rows and four active slots: no new
migration, scheduler, budget gate, Inbox UI, resident mode or notification wiring
is enabled. A/B/C have since merged into the integration base above. Stage 0 required D acceptance before parent closure; the current external #62 state is recorded at the top.

PR #68 review follow-up adds read-only proposal discovery/lookup and a native
close/reopen synthetic handoff without Renderer payload; task pages and admission
handoffs use summaries with full-envelope escaped/UTF-8 byte-budget tests.
Routine confirmation and Action approval Inbox targets are distinct. The legacy
provider-failure test now covers a fixed UUID containing `401` without treating
that UUID as a diagnostic leak. No production service was activated by Stage 0. See
[review evidence](evidence/p1-006-stage0/review-68/README.md).


## P1-006D production integration (#67, owner review pending)

**Routines & inbox** is mounted in the existing Electron shell. A private ordinary chat receives current public capability choices as quoted prompt data and can create an immutable, expiring proposal through `propose_routine`; only the owner can confirm the exact digest/revision. Pending previews are rediscovered after complete Renderer loss. Owners can revise proposed or confirmed definitions, select current public capability UUIDs/labels, inspect precise zone/time/DST/missed rules and persistent allowances, pause/resume/end, run now, and page occurrences. Definition changes require a fresh exact preview. Unknown/HTTP/hidden/reference origins cannot propose; actual HTTP provider payloads omit the proposal tool for those origins.

B is the sole production task writer. Startup opens the existing Harness paused, validates all private stores and ordinary/native identities, upgrades legacy v1 tasks atomically, configures current guards and reconciles/quarantines before ordinary replay or native resume. The legacy evidence is retained. Four occupied slots include unclosed attention; archive is metadata. Summary/result catalogs and exact indexes retain more than 100 completed tasks without raising the old constant or adding eviction. A reserve and B native admission/verifyAndBind are one transaction; lost ACK/start is recovered by stable identities. `reserved`/`blocked` can legitimately have no taskId; queued admission never claims execution.

Every actual task model HTTP send, including SDK retries, and final guarded ToolTask implementation consumes a persistent reservation immediately before dispatch. Native task ID, invocation args/payload hash, current status/permission fingerprints and absolute deadline are checked; refusal commits before throwing. Automatic task compaction is refused because it is outside the reviewed allowance. Ordinary verified chat and automatic-memory requests keep separate attribution. New grants cannot widen a task or routine revision. V7 manual task review freezes public capability selections, allowance and retry-of identity; its digest participates in idempotency, and exact Engine authority resolves in the admission transaction.

A bounded one-second Engine wake reconciles deadlines, A occurrences, B safe starts and C delivery without a Renderer. B events plus existing Action proposals form a durable, deduplicated delivery journal; C retains Inbox facts/read/hidden decisions. `inbox_get` looks up saved item IDs and reauthorizes current result/task/routine/proposal/Action targets. Notification clicks only navigate. Explicit result reference stages quoted untrusted text in the normal draft; owner Send uses a new request ID and existing pending journal. Engine records reference provenance, excluding it from automatic-memory evidence and further routine proposals.

Resident and generic notifications default OFF independently. Main binds the existing controller/adapters to Electron window/tray/power lifecycle. A working tray allows close-to-hide; missing/lost tray shows the window and makes close quit. Activate recreates a Renderer on the same Engine. Full Quit seals new admission/wakes/dispatch, joins operations and closes notifications/tray/MCP/Harness before releasing the owner lock. Sleep seals dispatch; resume reconciles real elapsed time. Already-dispatched work cannot be undone. Approved-but-not-started Actions stay approved across seal/wake and require explicit owner resume; uncertain startup close retains the lock. No login launch, wake timer, separate daemon, automatic MCP reconnect or native macOS certification is claimed.

Proposal, task, Inbox, delivery and settings history remain sticky private through disable/read/hide/archive/end and configuration removal. Empty/default reads remain marker-free. Corrupt stores fail closed; existing first-private-write and supplied-Agent HTTP race protections apply. [Evidence](evidence/p1-006d/README.md) records the exact test counts, failures/fixes, artifacts and remaining platform limits.


### PR #72 review corrections

Global startup reconciliation now completes after every old active scope has been
validated/configured or quarantined, independently of whether any old task can run.
A profile containing only revoked work can close its attention checks and execute
new safe manual/routine work while C continues consuming independent events. Old
quarantined work stays stopped; no MCP connection or replay is added.

A process-local dispatch epoch advances on every seal. Guarded tools recheck it,
closing/sealed state and native cancellation after awaited budget reservation,
immediately before invoking the implementation. The provider carries the same
check through its awaited gate and runs it synchronously immediately before fetch.
A seal/resume cycle cannot revive an older waiting invocation; committed allowance
is conservatively retained.

Manual admission releases its retained attempt only after a strict definite error
and an authoritative task lookup proving absence; unknown replies preserve identity.
The draft remains available for cancel/edit/fresh review. Inbox attention navigation
carries its saved conversation/task binding into independent task detail lookup,
including archived and later-page targets without changing the selected chat.
The selected detail precedes history pages and identifies its public source binding;
mounted assertions check that the target text actually enters the viewport.
[Review regression evidence](evidence/p1-006d/review-72/README.md) separates native
Engine checks, mounted Electron checks and simulated OS notification behavior.

## Local development automation governance

The [local controller policy](AUTONOMOUS-DEVELOPMENT.md) governs an external, owner-local development tool, separate from the Electron product. This governance PR requires owner review/merge; it does not demonstrate a completed autonomous feature cycle or grant release/deployment authority. Controller runtime, private logs and credentials remain outside this repository.


## Issue #75 selected-conversation Find

The renderer adds **Find in conversation**, Ctrl/Cmd+F, a bounded labelled literal
query, occurrence count, highlights and wrapped previous/next navigation over
only the selected validated snapshot's saved user messages and answered outcomes.
Search remains ephemeral and works on loaded history without Engine connectivity.
Conversation switches discard Find state; queries do not change drafts/admission
identities or enter transport/storage. Hidden conversation content relinquishes
shortcut ownership to Memories, Skills & actions and Routines & inbox. Explicit
navigation scrolls only history; polls/answer completion preserve the reader and
Latest messages restores following.

At tested SHA **54647f81e291328ce1ae04ddc833cfb1f26062fa**, the supplied
independent review reports successful typecheck, test, smoke, build, bundle and
documentation checks: **451 core/integration tests passed; 19 script tests passed,
one platform skip; 59/59 isolated Electron tests passed** in 11.8 minutes. All six
Find scenarios passed, covering literal matches/viewport navigation, A/B drafts
and committed updates, keyless restart/disconnection, keyboard/media/sizes,
retained admissions/failures and real tool/hidden-task exclusion. Hosted verify,
docs and desktop-e2e checks report SUCCESS for that head.

The [validation record](evidence/issue-75/README.md#verified-source-and-command-results)
links the supplied review, [hosted CI](https://github.com/Yeman-sker/Wivyn/actions/runs/38992719711)
and Desktop job, and records synthetic artifacts at
`e2e-artifacts/run-CEDuC9/`. Earlier failed/cancelled results remain explicitly
historical. The full-suite evidence is bound to the tested SHA; this documentation
correction changes no runtime, tests or harness. Full logs/binary artifacts are
in controller storage, not this isolated task container. Linux verification does
not certify native macOS IME/screen readers or large-history performance.

## Electron CI job budget (Issue #77)

The hosted Linux `desktop-e2e` job has a bounded 30-minute total budget for setup,
the complete existing Electron suite, cleanup and synthetic artifact export.
PR #76's earlier run logged 59/59 tests passed (14.1m), but its old 15-minute job
cap cancelled the job during post-test processing. That cancelled check is not a
successful CI result. This infrastructure change preserves all cases, assertions,
commands, permissions, sandbox settings and retries; it makes no speed claim.
The successful Find validation at `54647f8` above includes the resulting baseline;
the earlier cancelled check remains historical evidence.
See [the CI protocol](E2E.md#ci-and-artifacts) and
[the failed hosted run](https://github.com/Yeman-sker/Wivyn/actions/runs/38989910485).

## Issue #79 saved-conversation title filter (implementation awaiting desktop validation)

This snapshot adds a labelled sidebar title filter, accessible clear control,
polite matching/loaded count, no-match state and explicit indication when the
selected conversation is outside the filter. Matching uses literal stored-title
substrings, trimmed query edges, English A–Z folding only and a native 100 UTF-16
unit input limit. Archived entries and duplicate titles retain their order and
public UUIDs. Selection/current metadata still resolve from the full validated
list; filtering never selects another chat or clears history/drafts/recovery.

The ephemeral renderer query survives selection and panel navigation, resets on
New conversation and Renderer recreation, and can filter already loaded metadata
while disconnected. Escape clears only this field; transcript Find retains its
own state and Ctrl/Cmd+F ownership. Existing create/update/select operations and
navigation locks remain in use. No Engine, transport, storage, dependency or
harness change is part of this feature.

Two new dependency-free matcher tests and the three existing transcript matcher
tests pass locally. Five new automatically discovered real-Electron journeys
cover persisted selection/history, literals/duplicates/archive flags, draft/Find/
reading preservation, metadata refresh, uncertain-write locks, retained admission
identity, full keyless restart, disconnect, keyboard/media and compact geometry.
Those Electron tests have not run in this task container: pnpm, dependencies,
Electron and Docker are unavailable. Supplied controller validation at
`f0b1118` installed frozen dependencies and passed docs/package typechecks, then
failed Desktop-spec typechecking: the refresh test supplied a plain string where
a branded conversation UUID is required. That test now looks up the exact UUID
in validated metadata and asserts the rename reply's UUID/title. No typecheck
rerun or Electron pass is claimed. Repository typecheck/test/smoke/build/bundle
and complete isolated Electron acceptance remain unverified for this source.
See the [Issue #79 acceptance and command record](evidence/issue-79/README.md) and
[renderer behavior](../apps/renderer/README.md#issue-79-filter-saved-conversations-by-title).

## Owner-approved local verification gates (Issue #81)

[ADR-0009](DECISIONS/0009-local-verification-gates.md) and the canonical
[automation policy](AUTONOMOUS-DEVELOPMENT.md) make full exact-head local
verification and independent review the automated feature gates. Both hosted
workflows use manual `workflow_dispatch` only. Frozen dependencies, docs,
typecheck, core/integration/script tests, smoke, build, bundle-check and the full
OrbStack/Linux/Xvfb Electron suite remain required; synthetic logs, screenshots,
traces and JSON/HTML results stay in owner-local storage and are summarized with
SHA/diff identity in the PR. Remote artifact quota/upload errors are infrastructure
diagnostics, not product failures or permission to modify product code.

The external controller checks latest main ancestry, current local HEAD and diff
identity before ordinary SHA-bound merge, then checks merged tree identity and
Issue closure before releasing the task. Normal server restrictions and distinct
user approvals remain binding; this change does not edit repository settings.
The earlier hosted CI records and 30-minute job budget remain historical/optional
reproduction evidence. No product runtime, dependency or trusted harness changes
are included in this owner-maintenance PR. Full feature delivery evidence must
come from the separately retested feature head, not from this policy-only change.

## Issue #83 saved-conversation pins (controller-validated baseline; reconciliation correction)

This task snapshot adds an explicit selected-conversation Pin/Unpin control,
accessible Pinned row text and stable pinned-first presentation before the existing
title filter. Pin time never changes order inside either group. The full original
list still owns current metadata, selection fallback and history navigation.
Archive, titles/timestamps, messages, drafts, Find, reading positions and retained
admission identities remain independent.

Strict private v8 read/set operations reach a bounded Engine-owned native Session
document, `wivyn.conversation-pins` v1. An absent document reads empty without a
write; atomic desired-state commits validate ordinary registry membership and all
saved IDs, increment revisions only for real changes and enforce 32 pins.
Corrupt state stays unavailable/preserved without disabling valid chat. Reads
serialize after earlier mutation processing. Renderer epochs/revisions fence
stale replies; unknown changes retain original target/desired boolean, reconcile
without replay and offer explicit same-state retry. Disconnection retains the
last confirmed presentation/history with a warning and disables writes.

The supplied independent review for `412c8a3cacad778a34992712abf4deeb44dd3624`
reports successful frozen installation, docs, typecheck, 458 core/integration
tests, 21 script tests (one additional macOS-only test skipped on Linux), smoke,
build, bundle-check and 72/72 isolated Electron tests. It confirms the earlier
retry-focus correction and passes A1–A5/A7–A9, but identifies an A6 sequencing
defect: explicit retry could send another write before reconciliation finished.
That reviewed source did not receive acceptance.

The controller now explicitly tracks retry eligibility, clears it before mutations
and reconciliation reads, and enables it only when a valid, current read shows
the captured desired state is still unmet. The controller rejects premature,
retargeted and no-longer-needed retries. An unavailable reconciliation keeps writes
disabled. The production controls keep retry mounted and focusable with guarded
`aria-disabled` during saving and reconciliation. Failure retains focus;
authoritative completion transfers it with `preventScroll` only if retry still
owns focus. Deliberately moved focus is respected.

Two additional connected native/message-port regressions hold the authoritative
read after a committed lost ACK or an undelivered request. Both assert zero extra
writes while waiting; only the unmet result permits an explicit original retry.
The existing unavailable-read test now also asserts retry rejection. The mounted
Electron focus regression covers the new checking interval with Enter/Space
activation guards, alongside its saving/failure/completion and moved-focus checks.
It uses controlled presentation in a separate region of the real window; the
seven native Electron journeys remain the persistence/IPC evidence.

Seven dependency-free ordering/filter/Find tests pass locally on Node 22.22.3.
Changed `.ts` files pass Node syntax checks; these are not TypeScript typecheck or
JSX validation. pnpm, installed dependencies, TypeScript, Electron and Docker are
unavailable here. No dependency-backed or full-suite pass is claimed for this
revised source. The [focused acceptance record](evidence/issue-83/README.md) maps
the source, supplied results and limits.

Supplied controller validation at `d4fcc49a816a8084b5916be1c99e4e29bec145c2`
installed frozen dependencies, passed documentation and Contracts/Renderer/Web
package typechecks, then stopped in the Engine pin regression with TS7022 on its
HTTP response variable. That variable now has an explicit Fetch `Response` type;
the real HTTP requests and 404 assertions remain intact. No compiler settings,
assertions or test discovery changed. The full typecheck, runtime suites and
Electron acceptance are not demonstrated by that failed run or local syntax checks.

Baseline clarification: the assigned Issue's supplied history records Issue #79
closed and PR #80 merged. Its earlier implementation-time validation prose above
is historical; it is not a new claim that #79 is still awaiting merge. No unrelated
historical acceptance records were changed.

## Issue #85: Find within committed task results (implementation awaiting full validation)

Tasks and Inbox now share an answer-only **Find in result** component over the
existing validated private result lookup. A labelled multiline query accepts up
to 200 UTF-16 units; literal non-overlapping matching folds English A–Z only and
retains exact saved offsets. Polite counts, wrapped keyboard/button navigation,
inert `mark` highlights and a bounded labelled answer viewport support inspection
without search-induced bridge/provider calls or durable changes. Explicit query
and navigation actions move only the answer viewport. Close/Escape clears Find
and restores launcher focus with `preventScroll`; composition/229, themes,
forced-colors and reduced-motion have localized handling.

Public result identity keys the ephemeral Find lifetime. Same-result rerenders
preserve query/occurrence/focus/reading; replacement and unmount reset it. Task
result reads and saved-Inbox-item reads clear obsolete content before awaits,
fence late success/failure replies, and reject mismatched result/task/conversation
bindings. Loading/unavailable copy never substitutes an old or fabricated blank
answer. Loaded validated results stay searchable after disconnection with visible
connection/history-read warnings. Existing ordinary chat, source references,
explicit follow-up, approvals and Inbox read/hidden decisions retain their owners.

Eight new dependency-free matcher/lookup/selection tests and five existing
transcript/title matcher tests passed on Node 22.22.3. The new desktop spec passes
Node TypeScript syntax stripping; that is not JSX validation or typecheck. Static
React regressions and six automatically discovered real-Electron/native-task
journeys are added for both views, replacement/rerender, complete keyless restart,
disconnect, compact keyboard/media, retained admission recovery and committed-only
results. They have not executed in this container, which lacks dependencies,
pnpm, TypeScript, Electron and Docker. No full-suite, desktop acceptance or fresh
independent-review pass is claimed. The [acceptance record](evidence/issue-85/README.md)
records executed commands and remaining evidence. No dependency, durable format,
Engine/Main/preload API, scheduling, governance or harness change is included.


Supplied controller validation for #85 at
`71b1978240d0ba17fcd3e2e88ddfc502798110c7` installed frozen dependencies and
reached the test suite, reporting 473 tests with 468 passed and 5 failed. Rendering
the shared result component failed with `React is not defined` under the root
`tsx` invocation. `ResultAnswer.tsx` now explicitly imports React alongside its
hooks, matching adjacent JSX modules. Existing shared-answer and Tasks/Inbox
rendering regressions retain their assertions and cover this defect. The corrected
React suites cannot run in this dependency-free coding container; no corrected
full-suite or Electron pass is claimed. The linked acceptance record distinguishes
this supplied failed run from the locally executable pure checks.

## Issue #87: Saved automatic-memory source inspector (awaiting full validation)

Memories now offers an explicit **Inspect automatic sources** control for
validated automatic-origin records, including user-maintained ones. One
inspector captures UUID/revision/authority and resolves original/latest evidence
through the existing explicit private conversation read. It validates the full
shared envelope and conversation identity, matches the exact request and requires
an answered committed outcome before displaying only its saved user message.
Original/latest roles and public conversation/request/hash attribution are
labelled separately; identical provenance shares roles. Manual records infer no
source turn. Text is inert, selectable and wrapped, with copy distinguishing saved
messages from extraction quotes, hash verification and current-memory accuracy.

Opening/retrying reads at most two distinct conversations, sharing reads within
a conversation. There is no list prefetch or new cache/index/logging/persistence.
Source failures are independent and explicitly retryable. Generations and
captured identity/revision/provenance fence stale results; close, replacement,
observed record change/removal and panel/conversation-keyed unmount clear excerpts.
Loaded text remains readable with a freshness warning after disconnect; fresh
failed reads report unavailability. Existing exact-match journal housekeeping,
chat selection/drafts/Find/reading/filter/pins, work and write/admission recovery
retain their original semantics. Keyboard, composition/229-safe Escape ownership,
focus restoration with `preventScroll`, themes/forced colors/reduced motion and
compact wrapping are included.

The [focused acceptance record](evidence/issue-87/README.md) maps A1–A9 to the
connected implementation, new default-discovered asynchronous/static tests and
five actual Electron journeys using the unchanged shared fixture. Those new
dependency-backed tests have not run here. Documentation and TypeScript syntax
checks pass; five existing dependency-free transcript/title-filter tests pass.
Syntax checks are not typecheck, JSX or runtime evidence. This container lacks
installed dependencies, pnpm, TypeScript, Electron and Docker. No full-suite,
Electron acceptance or independent-review pass is claimed. Full exact-head
controller verification remains required. Reads remain full/unpaginated; no
extraction, storage, transport, dependency, harness or policy change is included.

## Issue #89: inspect current enabled-Skill instructions (awaiting full validation)

Skills & actions now offers **Inspect instructions** for currently enabled local
Skills. One ephemeral viewer shows the captured exact Skill identity, name,
relative path and normalized instruction body as wrapped, selectable inert text.
Loading, last-read success and unavailable states are distinct; retry is explicit
and same-ID. Copy identifies current local untrusted instructions, permission
limits, historical-context limits and the absence of a provider call for inspection.

One strict private v9 operation reaches the existing private Agent and unchanged
`SkillsLoader.read(id)`. Main/preload/worker enforce schemas, sender/frame/app URL,
argument count, correlation, kind, enabled Skill identity and complete serialized
4,096-byte request/131,072-byte reply bounds. Existing native settings, exact-file
identity/path/text/16,384-byte checks, sticky HTTP privacy and model tools remain
in force. No new durable state, source logging, renderer persistence, dependency,
loader or permission change is included.

Generation/lifetime fences clear old body text on new attempts, close, another
Skill, unmount, observed replacement/removal/disablement and initiated disable.
Identical discovery polls preserve reading/focus without body-prefetch. Loaded
text can survive disconnect with a last-read warning; fresh reads fail honestly.
Existing settings uncertainty, chat selection/drafts/Find/reader/filter/pins,
admission identities and running work keep their current owners. Labelled native
controls, keyboard scrolling, composition-safe Escape, focus return, compact
wrapping, themes/forced colors/reduced motion are included.

Default-discovered contract, controller, static React and connected native
service regressions accompany five actual Electron journeys. Supplied controller
logs for `67bc96194488b5ab0ea6b7aebf12bc097883ee10` show 510 core/integration
tests and 21 script tests passed (one platform skip), plus successful smoke,
build and bundle-check commands. The complete isolated Electron suite finished
83 passed / 5 failed; all five viewer journeys stopped at the shared helper's
`locator.check()` before the asynchronous Engine enablement reply. This is not
a Desktop acceptance pass.

The helper now captures the exact Skill ID and initial state, performs one UI
click, polls read-only discovery for that ID's persisted desired boolean, and
waits for the checkbox/inspection-action state. Disablement uses the same path.
All body/identity, counter, replacement, keyboard/media, restart, chat/work and
retained-admission assertions remain. Product settings authority, mutation and
reconciliation logic, fixtures and harness remain unchanged.

The revised spec passes local Node syntax stripping and documentation validation
passes (95 Markdown files / 559 local links). These checks do not execute the
corrected journeys or prove type safety/JSX/Electron acceptance. This container
lacks installed dependencies, pnpm, TypeScript, Electron and Docker; no revised
Desktop/full-suite pass is claimed. The [focused acceptance record](evidence/issue-89/README.md)
maps A1–A9, supplied results and exact local checks. Full exact-head controller
verification and independent review remain required. Existing cooperative
filesystem and native-platform limits apply.

## Issue #91: unread Inbox pages (implementation awaiting full validation)

Inbox now offers **Show only unread updates**, initially unchecked, combining
current unread state with the existing separate hidden view. One strict private
v10 read reaches the existing Engine Inbox scanner. Native rows/catalogs/manifest
and durable decisions keep their formats; legacy v7 pages and v1 cursors retain
their behavior. New signed v2 cursors bind both filters, store/key, membership
high-water, position and 15-minute expiry. Every call visits at most 32 positions
and returns at most the requested limit (maximum 32). Empty continuation pages
require explicit Next; Refresh starts a fresh traversal. Flags remain current,
so new events or changed flags behind a cursor may require refresh.

Panel-only filters survive tabs and reset on remount/Renderer recreation. Page
read generations fence stale success/failure/unmount and pre-decision reads.
Filter changes clear incompatible content before awaiting; failures differ from
confirmed empty pages and can retain a same-view confirmed page with a warning.
Confirmed read/hidden decisions refresh current filters while retaining the exact
selected detail/result, Find and reading position. Outside-filter selection is
explained without selecting another item. Disconnect preserves confirmed content
and local Find with a warning and disables live controls. Existing uncertain
writes, admission UUIDs, chat/draft/Find/reader, title filter/pins and work keep
their existing owners.

Default-discovered contract, native scanner/cursor, connected production
message-port, asynchronous controller and static React regressions are authored.
Six unchanged-fixture Electron journeys cover 34 real completions/empty prefix,
explicit decision/detail retention, full keyless restart, keyboard/media/compact
layouts/disconnect, chat preservation and same-ID absent-admission recovery.
Those new dependency-backed tests have not run here. Five existing dependency-free
transcript/title matcher checks pass on Node 22.22.3; changed `.ts` syntax and docs
checks pass. Syntax checks are not TypeScript/JSX or runtime proof. This container
lacks installed dependencies, pnpm, TypeScript, Electron and Docker. No full-suite,
Electron acceptance or independent-review pass is claimed. The [acceptance record](evidence/issue-91/README.md)
maps A1–A9, compatibility, exact local commands and unavailable evidence. No new
native state, provider/tool call, dependency, timer, harness or policy is added.

## Issue #93: active confirmed-routine pages (awaiting full validation)

Routines & inbox adds **Show only active routines**, initially unchecked, backed
by a new strict private v11 read over the existing Engine routine catalog. Each
call examines at most the requested 1–32 positions and returns current active
matches in catalog order; empty pages keep explicit continuation and truthful
page-only copy. Signed version-2 cursors bind activeOnly, store key, membership
high-water, position and 15-minute expiry. V7 routine/proposal/occurrence paging
and native formats stay compatible; empty reads remain marker-free.

A page-only controller fences routine/occurrence success and failure through
filter/refresh/navigation/mutation/unmount/disconnect. New filters clear
incompatible content; unavailable and confirmed-empty states differ; same-view
read failures may retain confirmed content with a stale warning. Exact saved
Inbox navigation clears the filter and directly reveals the target UUID/current
revision, including paused/ended later-page records. Pending previews, modification
drafts, original uncertain-write closures, chat/draft/Find/reading/filter/pins,
admission identities and running work retain their existing ownership. Confirmed
routine controls refresh the current filtered first page. The checkbox keeps
focus during reads and resets on panel/Renderer recreation, while tabs preserve it.

Default-discovered contract, native (>64 retained real routines with instrumented
bounds), connected private-service/message-port, asynchronous controller and static
React regressions accompany six actual Electron journeys using the unchanged
fixture. These dependency-backed suites have not run here. Five existing pure
transcript/title matching tests pass; `.ts` syntax stripping passes, which is not
TypeScript/JSX/runtime proof. This container lacks dependencies, pnpm, TypeScript,
Electron and Docker. No full-suite, isolated Electron acceptance or independent
review pass is claimed. [The acceptance record](evidence/issue-93/README.md) maps
A1–A9, compatibility and exact local checks. No scheduling, native format,
dependency, harness or policy change is included.


Supplied controller validation for #93 at
`dc89e00b0c78a25b4db1abb14f0b80cb86530db0` completed frozen dependency
installation and documentation checks, then passed Contracts/Renderer/Web
package typechecks before Engine typechecking stopped with TS2367 in the native
routine read-count spy. `Parameters<typeof snapshot>` selected the final
Task-family overload and made comparison with the Session-family token invalid.
The spy now captures unknown arguments across all overloads while retaining the
original public method signature, exact forwarding and every native read-bound
assertion. No compiler setting, assertion, discovery rule or product behavior
changed. Local Node syntax stripping and documentation validation pass; a corrected
TypeScript, runtime-suite or Electron pass is not available in this container.


Supplied controller validation at `339240c5ed9851362404ce5538aa240f6b1dae64`
passed frozen installation, docs and every workspace package typecheck, including
Engine/Desktop. Desktop-spec typechecking then failed with TS2304 because the
active-routine absent-admission journey referenced an undefined snapshot. That
journey now checks the retained journal/payload, zero admitted turns and zero
provider calls after filtering, fully stops Electron/Engine, relaunches, restores
the original message, explicitly retries admission and fetches the authoritative
snapshot. It asserts the original conversation/request UUID/message, exactly one
answered turn and one provider call. The unchanged shared fixture owns restart;
no test-host or product behavior changed. Local syntax stripping and docs checks
pass; the corrected Desktop-spec typecheck and runtime/Electron results remain
unavailable here.


Earlier supplied #93 validation at
`2658d3ead57d01f83794bfe4bd36f5f203a06686` passed ordinary verification
and completed 95 of 100 isolated Electron cases before the former 20-minute
suite watchdog terminated execution. This is incomplete Electron evidence and
does not demonstrate A9 acceptance or a fresh independent-review pass. The
current source retains the native snapshot-spy overload correction and the
complete explicit same-ID admission-recovery journey. No feature or test change
is justified by the infrastructure timeout. The owner-maintenance budget change
below is already integrated; this feature preserves that harness and all existing
assertions. See [the updated feature evidence](evidence/issue-93/README.md).


Latest supplied #93 validation at
`4ac2082ef0fab437e7a31e02bfba8f9727026df1` completed the isolated suite:
**99 passed / 1 failed** (19.4 minutes). The failure was a scalar text assertion
against 16 confirmed-routine rows in the empty-prefix journey, which Playwright
rejected under strict mode. Its final two-row page had the same assertion issue.
The journey now uses ordered list expectations for all 16 ended rows on each
prefix page and for the final paused/active pair. Exact UUID/order checks,
explicit empty-page traversal, keyboard/focus, bridge rejection and unchanged
provider/task counters remain. All other five active-routine journeys passed in
that supplied run, including full keyless restart and explicit same-ID recovery.
The supplied ordinary logs show 549 core/integration tests passed, 21 script
tests passed with one platform skip, and successful smoke, build and bundle
checks. This is not a complete Electron acceptance or independent-review pass.
The corrected spec passes local syntax stripping and documentation validation;
actual Electron and dependency-backed checks cannot run in this container.


## Isolated Electron execution budget (owner maintenance #94)

The isolated runner bounds complete container test execution to 30 minutes instead
of 20. The 100-case #93 attempt reached 95 passing cases before the old deadline
terminated execution; the preceding 94-case baseline took 19.5 minutes. Neither
observation establishes a pass for the unfinished #93 suite. Build and Docker
management deadlines, per-case limits, assertions, retries, sandboxing and artifact
cleanup retain their behavior. See [the runner protocol](E2E.md). Existing runner
regressions and documentation checks validate this maintenance change separately
from the mandatory fresh full feature verification; no new full-suite pass or
performance improvement is claimed here.


## PR #96 independent-review corrections (Issue #93)

The reviewed head `cd80f74bf50803f77ef708bc4fb720b4ecab2f92` passed
549 core/integration tests, 21 script tests with one platform skip, ordinary
verification and 100/100 isolated Electron cases. Fresh independent Review still
found A3/A5 defects; that source did not receive acceptance.

Occurrence continuations now compare per-routine request identity, captured
cursor and page generation for both success and failure. Successful retries clear
only the relevant routine's failure, retaining unrelated warnings. Regressions
reorder same-cursor requests in both directions and verify independent failure
recovery for two routines. Filtered reads now reject a supplied cursor before
scanning when no native manifest/signing key exists. Correctly shaped empty-key
HMAC tokens are rejected against two fresh native stores and through production
private dispatch, with zero commits and no routine manifest. Cursorless empty
reads and legacy traversal remain unchanged.

These corrections require fresh exact-head docs/typecheck/test/smoke/build/bundle
and complete isolated Electron validation, followed by a new independent Review.
The earlier 100/100 result is historical, not proof for the corrected source. No
retry limit, harness, permission, schedule, durable format or dependency changes
are part of this correction.

## Issue #97: resolve attention at an exact saved task detail (awaiting full validation)

Saved Inbox attention destinations now expose exact instructions, public
conversation/task/request identity, authoritative reason, archive/status/allowance
and open/closed owner-check state before the task composer/history. Shared
presentation supplies the same closure/continuation semantics on history rows.
Archived later-page tasks from B remain actionable while ordinary chat A stays
selected. Unknown/unauthorized detail stays unavailable without fallback.

Explicit closure reuses Engine stopped-proof/Action guards and then rereads the
exact full detail. Fixed safe refusal explains retained occupancy and uncertainty;
closure never approves/resumes an Action or undoes effects. Summary replies never
fabricate a timestamp or lifecycle. A failed post-commit detail refresh leaves
last-confirmed content visibly stale with lifecycle decisions disabled. Captured
binding/generation/lifetime/connection fences prevent obsolete reads or mutation
completion from replacing another destination. Window-only closure identity and
saved destinations survive panel remount, reconcile read-only, and allow explicit
same-request retry only after a current matching unclosed read. Reconnect and
navigation never resend mutations.

Verified closure offers separate current-capability/new-allowance review with
exact instructions, original source, fresh task/request UUIDs and visible `retryOf`.
Cancel creates nothing. Confirmed admission identity remains immutable through
unknown replies/remount; an in-flight guard prevents overlapping confirmations.
Existing Engine lifecycle, slot limit, durable history, scheduling, IPC, result
Find, discovery filters, chat/admission recovery and permissions retain their
owners. No dependency, native format, tool authority, harness or policy change is
included. Ordinary window-only recovery is not a new durable admission journal.

Six new dependency-free controller regressions pass locally; five existing
transcript/title matcher checks also pass. Changed non-JSX TypeScript files pass
Node syntax stripping, and documentation checks pass. These are not TypeScript,
JSX, React/native-suite or Electron acceptance evidence. Default-discovered
admission/static/native/private-service tests and actual Electron journeys are
authored for races, Action refusal, exact capacity, archived/cross-conversation
closure, cancel/fresh confirmation, full keyless restart and compact keyboard/media.
A separate mounted Electron test uses held synthetic ports only for Renderer
ordering; real proactive journeys keep the existing native fixture unchanged.

This container lacks pnpm, installed dependencies, TypeScript, Electron and Docker;
no dependency-backed suite, full isolated Desktop run or independent-review pass
is claimed. The [A1–A10 evidence map and commands](evidence/issue-97/README.md)
record delivered behavior, executed results and unavailable mandatory proof.


Supplied #97 controller validation at
`3393fb8c5ad58fb2a5ced0704af3844254ba5dd7` installed frozen dependencies,
passed documentation checks and Contracts/Web typechecks, then stopped with
Renderer TS2345: a fresh panel's optional saved task lookup was assigned to state
typed as a required binding. The destination state now explicitly accepts
`TaskBinding | undefined`, preserving fresh-panel ordinary-chat fallback and
exact saved-target restoration on remount. Existing typecheck and native Electron
journeys cover these paths; no runtime behavior, assertion, compiler setting or
harness was changed. Six controller and five existing Find/title matcher tests
pass locally, along with docs. A corrected dependency-backed typecheck, runtime
suite and Electron pass are unavailable here; the failed supplied run establishes
none of those results. See the [supplied validation record](evidence/issue-97/README.md#supplied-controller-validation-and-optional-task-destination).


Supplied #97 validation at `bbfd8aff1e43240785a6b6cd3a3790052c5a0228`
passed docs, complete typecheck, 565 core/integration tests, 21 script tests with
one platform skip, smoke, build and bundle-check. Actual isolated Electron ran
102 cases: 100 passed and two proactive journeys failed. This supersedes the
previous typecheck-only evidence limit for that historical source; full acceptance
was not established.

The archived native-error journey now checks the existing stopped-proof refusal,
retained uncertainty and unchanged A draft/transcript, then performs configured
full Quit/reopen reconciliation before explicitly requesting closure at the same
saved Inbox destination. Reopen itself must leave the check unclosed and perform
no provider dispatch. New-attempt cancellation/admission and the final keyless
restart assertions remain. Fixed refusal copy explains quit/reopen and explicit
exact-target refresh/retry when native work has not finished stopping. The Action
journey asserts the existing `denied: user_denied` text plus authoritative Engine
denial before retrying closure; no Action behavior changed. The seventh pure
controller regression covers refusal guidance and same-operation explicit retry
after panel remount. Seven controller and five existing matcher tests pass locally,
as does documentation validation. Corrected full validation and actual Electron
execution are unavailable in this container. See the [supplied Electron failure
and recovery record](evidence/issue-97/README.md#supplied-isolated-electron-failures-and-stopped-proof-recovery).


Supplied #97 validation at `f5a824e35f5d8b0fd514eb3a27aff4dc661f900b`
passed docs, all workspace/Desktop typechecks, 566 core/integration tests,
21 script tests with one platform skip, smoke, build and bundle-check. Actual
isolated Electron ran 102 cases: **101 passed, 1 failed**. Archived cross-conversation
recovery passed; the Action journey failed because Retry stayed disabled after
reconciliation. This is historical evidence, not a corrected-source pass.

The retained closure input includes a request UUID, but strict task-detail reads
accept only the public conversation/task binding. Detail selection now captures
exactly those two read fields, so reconciliation and subsequent refreshes can
succeed without altering the retained mutation request. Two strict-input controller
regressions reproduced unavailable reconciliation before the correction and pass
afterward; **all 9 controller tests and 5 existing matcher tests pass locally**.
The native/private-service Action test now validates actual strict request schemas
and checks refusal → authorized denial → remount/read-only reconciliation → explicit
same-request retry with a lost successful ACK. The Electron Action journey retains
its enabled-Retry assertion and additionally checks unchanged operation identity,
read-only open state and the authoritative closure timestamp. Updated native and
Electron execution remain unavailable here, as do full corrected-head gates and
fresh independent Review. A10 remains unmet. See the [strict binding correction
and supplied validation](evidence/issue-97/README.md#strict-reconciliation-binding-and-supplied-101102-validation).


Supplied #97 validation at `cd00cf4b166080fc3df9dec93df62a4c3add4376`
passed frozen installation, docs (98 files / 630 links) and complete typecheck,
then failed one core/integration test: **567 passed / 568 total**. The strict
private-service Action reconciliation regression and all nine controller tests
passed in that supplied run. No later script-test, smoke, build, bundle-check or
Electron result is present for that source.

The lifecycle regression now observes the unrelated held task's expected recovery
request during the intermediate configured restart before establishing a provider
baseline. It retains exact per-task counts for the uncertain original, unrelated
work and unstarted new attempt, checks closure/admission add no sends, fully stops
the configured Harness and then measures keyless reopen separately. It still
requires exactly one released slot, unchanged unrelated occupancy, preserved
evidence/timestamp/linkage and zero keyless dispatch. This corrects a measurement
interval that included configured recovery/shutdown; Engine and fixture behavior
are unchanged. Nine controller and five matcher tests pass locally, and the changed
native test passes Node syntax stripping only. Corrected dependency-backed/native
and Electron execution remain unavailable; A10 is unmet. See the [supplied failure
and recovery observation record](evidence/issue-97/README.md#configured-recovery-observation-and-keyless-reopen-baseline).


Supplied #97 validation at `515a36fae6d2e74ad7fa4fc968fcb223414e6d3a`
passed documentation, complete typecheck, **568 core/integration tests**, 21 script
tests with one platform skip, smoke, build and bundle-check. Actual isolated
Electron ran **102 cases: 101 passed, 1 failed**. The archived cross-conversation
attention/continuation/restart journey, Action refusal/denial/closure journey,
mounted reply races and corrected native lifecycle regression passed. The remaining
failure was the existing Result Find compact/media journey's missing task-history
warning after Engine termination.

Tasks now announces disconnected history/result freshness directly from connection
state, even when no exact task detail is selected. The canonical history-read
warning appears unless an existing operation error is already displayed. This
avoids relying on a failed poll when disconnected polling is suspended. Loaded
content and local result Find remain available while Engine controls disable.
The unchanged failing Electron assertion now also checks the no-selected-detail
route, retained summaries/report, disabled refresh/result/follow-up controls and
continued local search with no provider dispatch. Nine controller and five matcher
tests pass locally; the updated non-JSX spec passes syntax stripping. Corrected
JSX/typecheck/native/Electron execution and independent Review are unavailable
here; A10 remains unmet. See the [workspace disconnection evidence](evidence/issue-97/README.md#workspace-disconnection-warning-without-selected-detail).


Supplied #97 validation at `420d562ce078a01e94d489c49c6b4bebe5ee0121`
passed all ordinary gates (568 core/integration tests; 21 script tests with one
platform skip). Actual isolated Electron reported **100/102 passed**. Attention,
Action refusal/closure and mounted race journeys passed. Two existing preservation
journeys failed: Result Find compared an innerText baseline with default
textContent, and Skill inspection did not observe its held-work provisional text.

The Result Find assertion now compares innerText on both sides, preserving the
entire summary check and both disconnect warnings. The affected Skill journey
waits for the shell's scheduled launcher-focus return before typing, then checks
one provider request and the exact conversation's pending admission before the
unchanged provisional assertion. It verifies the same request ID's committed
answer afterward. Source establishes a possible focus/keyboard race; unavailable
local traces and Electron prevent a definitive runtime diagnosis or passing claim.
Only specs/docs changed in this correction. Both failed files are identified for
focused validation, with related Activity and attention coverage documented;
focused results cannot replace the full final suite. Nine controller and five
matcher tests pass locally; both specs pass syntax stripping. Full corrected-head
verification and independent Review remain undemonstrated, so A10 is unmet. See
the [supplied failures and scoped corrections](evidence/issue-97/README.md#summary-text-comparison-and-skill-return-focus-boundary).


Supplied independent #97 Review at `ab38fff32cfb8c27225910e1c56d336ec8cf0351`
reports all ordinary gates and **102/102 isolated Electron cases passed** (568
core/integration tests; 21 script tests with one skip), but returns **REWORK** for
two TaskWorkspace synchronization gaps: an older selected running detail hides
newer completed-row controls, and delayed pre-closure history restores an open
row after closure and selection changes. Both were reproduced locally using the
production projection/reload and detail controller.

History rows now retain their accepted mutable summary state. A superseding
selected summary invalidates older detail reads and refreshes full detail, keeping
instructions/identity readable with a stale warning. Completed result/continuation
controls remain available. Closure start/outcome and full closure observation
advance a history version, invalidate old page replies and refresh history
independently of selection. Window-only verified closure facts protect the exact
original row across navigation/remount; unverified open rows keep lifecycle
controls unavailable. No mutation is automatically resent.

Fifteen controller tests and five matcher tests pass locally. Two new Electron
regressions mount the actual TaskWorkspace with held public ports for running →
completed history and delayed history through closure → B → remount. They are
authored but unexecuted here; syntax stripping does not validate JSX/types or
Electron. No runtime/IPC/storage authority, dependency, fixture, harness or gate
change is included. Corrected-head full validation and independent Review remain
undemonstrated, so A10 is unmet. See the [review findings, reproductions and
workspace correction](evidence/issue-97/README.md#independent-review-workspace-freshness-and-closure-fences).

## Issue #99: durable custody of confirmed manual tasks (ready for host validation)

Main now captures complete confirmed v7 manual admissions before forwarding in a
separate bounded private version-1 file. Per-origin ordering and short shared
file mutations preserve independent progress; corruption/uncertain persistence
fails custody closed without resetting records or replacing the ordinary chat
journal. Quit seals forwarding and drains custody. Only Engine owns SQLite and
execution authority.

An additive strict private v12 comparison checks both permanent public identities,
the saved native/public binding and complete immutable review including ordered
capability digest. Direct keyed snapshots/handle lookup run on admission ordering
without task-detail refresh, commit, wake or dispatch. Legacy/null review proof
cannot match. Main independently rechecks exact retry/acknowledgement/release;
unknown outcomes never permit replacement or automatic submission.

Both task entry points discover retained bindings after Renderer/app loss and
inspect exact instructions, original identities/source, ordered capabilities,
allowance and continuation link independently of selected chat/history pages.
Matched proof enables acknowledged cleanup without resend; verified absence
permits explicit original retry or guarded release. Failed/mismatched reads and
disconnect disable decisions; persistence uncertainty blocks new reviews until
relaunch. Saved text is inert with keyboard/media/compact-layout handling.

Eight new dependency-free recovery-controller tests pass on Node 22.22.3; the
15 existing attention-controller and five Find/title-filter tests also pass.
Non-JSX TypeScript syntax stripping and documentation checks pass; syntax is not
TypeScript/JSX/runtime proof. Contract, real disk custody, connected native/private
service, admission-controller and static React tests are authored/default-discovered.
Actual Electron specs cover mounted committed lost-ACK/full keyless restart,
mounted saved-but-withheld admission/full restart/explicit original retry and the
existing genuine attention closure followed by a separately confirmed linked
attempt with lost ACK/full restart. Direct bridge test setup now explicitly
accepts matching proof and acknowledges custody before another confirmation.
The trusted fixture, harness, dependencies, policies and gates are unchanged.

These dependency-backed suites and Electron journeys have not run here: the
container has no dependencies, pnpm, TypeScript, Electron or Docker. No full-suite
or fresh independent-review pass is claimed. Implementation and authored
regressions are ready_for_validation; A12 is pending_host/unrun, owned by the
host validation and independent Review phases. Those gates remain mandatory
before acceptance and are not coding implementation blockers. The
[Issue #99 acceptance/command record](evidence/issue-99/README.md) records exact
limits. This file is unencrypted transport custody, not a scheduler, power-loss
or exactly-once-effect guarantee. Capability/allowance editors remain separate.

The assigned #99 history records #97 closed and PR #98 merged at
`26a074f6cbbfbbc383f14f32f170f03bc82fc24f`, with a supplied 104-case Electron
summary at `428d5d52796ac67b9d26a98b82fc5a046dc439c2`. Earlier #97 validation
prose above is historical. This phase has not independently inspected those full
logs and does not use them as current-head evidence.


Supplied #99 controller validation at
`3591fe417551cad473466fd18cd7430d12e8eafa` completed frozen dependency
installation with `--ignore-scripts`, docs and Contracts/Renderer/Web/Engine
package typechecks, then stopped at Desktop TS2345 in the custody regression.
Its fixture helper's default `randomUUID()` parameter inferred a narrower UUID
template type than the public saved origin string. The helper now explicitly
accepts `ReviewedTaskAdmission['conversationId']`. The strengthened regression
creates a distinct replacement from the reconciled origin, rejects the old proof
and checks that both B and the replacement remain on disk. Product behavior,
compiler settings, manifests, test discovery and the harness retain their paths.
Local Node syntax checks and docs pass; corrected typechecking, filesystem/runtime
execution, complete Electron validation and independent Review are pending_host/unrun.
The supplied failed run establishes no later test or Electron pass. See the
[fixture correction record](evidence/issue-99/README.md#supplied-validation-and-custody-fixture-origin-type).


Supplied #99 validation at `035fa23f963af5e866b70045ceaee2b63b15b445`
passed docs, complete typechecking, **597 core/integration tests**, 21 script tests
with one platform skip, smoke, build and bundle checks. The isolated Electron
suite completed **104 passed / 3 failed**; all failures were in
`tests/desktop/task-confirmations.spec.ts`. This supersedes the earlier
Desktop-only typecheck failure for that historical head, without establishing
full acceptance.

Task instructions now use a separate, uniquely associated label so the exact
label remains independent of textarea content through review cancellation. The
failed journey retains exact-label queries and additionally checks the editable,
unchanged draft before a second review. The spec-local undelivered-admission
callback now uses the pinned Node builtin lookup in ESM instead of ambient
`require`. Three default-discovered Node regressions reproduce the original
failure and verify callback serialization, bounded withholding, ordinary traffic
and restoration. They pass locally; affected specs pass Node syntax checks and
docs validation passes. JSX/typechecking and corrected Electron execution remain
pending_host/unrun. The host first reruns the failed file, then all mandatory
exact-head gates and fresh independent Review. No dependency, production fault
API, fixture, runner or policy changes are included. See the
[Electron failure and correction record](evidence/issue-99/README.md#supplied-electron-failures-and-esmlabel-corrections).


Supplied #99 validation at `c3e72808c20222a9a84d2096f55bfca6157a72b1`
passed docs, complete typechecking, **597 core/integration tests**, 24 script tests
with one additional platform skip, smoke, build and bundle checks. The focused
`task-confirmations.spec.ts` rerun reported **1 passed / 2 failed**: committed
lost-ACK recovery passed; undelivered recovery failed cleanup focus, and A/B
polled the legacy root snapshot while expecting B's answer. The complete Electron
suite was not run by that focused attempt.

Recovery now restores focus at React control detachment, only if those controls
still own it, independently of action-promise/discovery timing. Failed cleanup
retains focus; deliberately moved focus is respected. A new supplemental mounted
Electron regression holds cleanup/discovery for both acknowledgement and absent
release, covering failure, Enter/Space guards, transfer and moved focus. The real
A/B journey explicitly reads B's UUID and asserts its exact answered request
survives keyless restart while A remains empty. Native restart, identity, allowance,
provider-count and independent-custody assertions remain intact.

Nine recovery and 15 attention controller tests pass locally, including a new
held-discovery cleanup regression; three spec-local transport tests also pass.
Both affected Electron specs pass syntax checks and docs validation passes.
Revised JSX/typecheck/Electron execution, complete exact-head gates and fresh
independent Review remain pending_host/unrun. The host reruns the prior-failing
file before complete validation; focused results never replace final evidence.
See [focus and explicit source binding evidence](evidence/issue-99/README.md#supplied-focused-failures-and-cleanup-focussource-binding-corrections).


Supplied independent #99 Review at
`8b5eb065a7d0884badcd2f3af234aa7f0c0beaf6` reports all ordinary gates,
598 core/integration tests, 24 script tests with one platform skip and **108/108**
isolated Electron cases passed. It nevertheless returned **REWORK** for five
uncovered defects; that head did not receive acceptance.

Successful cleanup now retires its exact shared in-window admission independently
of panel subscriptions/lifetimes, without settling unrelated/replacement attempts.
The production bridge uses an additive Main-only v12 confirm result to distinguish
definite custody capacity/size preflight rejection from filesystem/forward
uncertainty. Only a typed exception before capture/forward can produce a strict
not-attempted/unsaved proof. Its validated rejection leaves the draft editable and
announces the actual bound. Legacy v7 formats and errors retain their shapes.

Engine comparison rejects active-manifest evidence contradicting absence and
validates native ID/owner/fork metadata for both ordinary source and hidden task.
Disposable read-only views use no commit, entry traversal, history refresh or wake;
the bound is 14 application document/view reads plus two native handle lookups.
Verified-admitted status remains separate from transient errors, preserving the
admitted-versus-uncertain-local-cleanup distinction through latched discovery/read
failures and disconnect/reconnect.

Two new controller regressions reproduced the lifetime settlement and admitted-copy
failures before correction. All 11 confirmation recovery and 15 attention controller
tests now pass locally; three transport callback tests and non-JSX syntax checks
also pass. Default-discovered contract, connected custody/session, native corruption,
static React and real mounted bridge/file regressions are authored for R1–R5.
Revised typecheck/dependency-backed execution, complete exact-head isolated Electron
and fresh independent Review remain pending_host/unrun. No acceptance or corrected
full-suite pass is claimed. See the [independent Review corrections and evidence](evidence/issue-99/README.md#independent-review-r1r5-corrections).


Supplied #99 validation at `018d16ab39f25da37ec4acceed433a4ff80f0539`
passed frozen installation, docs and full typechecking, then reported **603/607
core/integration tests passed, four failed**. Script tests, smoke, build,
bundle-check and Electron were not reached. Ordinary native views omit absent
optional owner/parent fields; the explicit-null-only predicate rejected valid
source and hidden task conversations. It now recognizes undefined/null absence
while rejecting present owned/forked or malformed values and missing/mismatched
conversation identity. Context forwarding and disposable read-only view behavior
remain intact.

The new default-discovered mock-view unit regression reproduced that rejection
and now passes both cases. Owned/forked native fixtures also use a separately
held, observed nonterminal generation owner when creating task-owned children;
the completed answer is used only to create the fork. This addresses the supplied
terminal-owner creation error without weakening native validation or the original
corruption/read-bound/zero-commit/private roundtrip assertions.

Both unit tests, changed non-JSX syntax checks and docs validation pass locally.
Corrected TypeScript/native execution, all remaining exact-head gates, complete
isolated Electron and fresh independent Review remain pending_host/unrun. The
[R1–R5 implementation and current validation correction](evidence/issue-99/README.md#native-optional-metadata-and-live-owner-fixtures)
remain ready for host execution; no complete acceptance pass is claimed.


Supplied independent #99 Review at
`ee4f0e692fb6be507d8aab4d2bf2ddc5d78e7246` reports successful ordinary
gates, **609 core/integration tests**, 24 script tests with one platform skip and
**112/112 isolated Electron cases**. It nevertheless returns REWORK for a missing
normal-confirmation failure path: exact matched proof was not retained before
automatic local acknowledgement, so cleanup failure lost the admitted-status
announcement and TaskWorkspace incorrectly said `Reply unavailable`.

Normal confirmation now records its exact verified-admitted fact before cleanup
and shares it with recovery independently of panel subscriptions. Cleanup failure
keeps that fact, identifies the task/source and distinguishes unresolved local
removal. The retained session rejects another admission send. Existing envelope,
origin and connection guards remain, and another inspected envelope cannot be
retargeted by this event. Remounted workspace errors use the same retained fact.

A connected controller regression reproduced the missing fact before correction.
Nine admission and 12 recovery controller tests pass locally using production
controllers, synthetic ports and a temporary adapter for the production error-enum
values; this is not dependency-backed Contracts/native proof. A new mounted
real-bridge/file regression causes automatic cleanup write failure after normal
successful admission and checks truthful final/remounted alerts, preserved bytes,
disabled admission controls and one native task. Syntax and docs checks pass;
revised typecheck, dependency-backed suites, complete exact-head Electron and fresh
independent Review remain pending_host/unrun. See the [normal-confirmation proof
and validation record](evidence/issue-99/README.md#normal-confirmation-proof-before-automatic-cleanup).

## Issue #101: choose manual-task capabilities and execution allowance (ready for host validation)

Both existing task workspaces now offer native labelled capability checkboxes and
all three allowance fields before final review. First successful discovery selects
all current grants once; later explicit refreshes preserve choices (including none)
and leave new grants unchecked. Missing/relabelled selected pairs remain visibly
unavailable until deliberately deselected. Discovery failure differs from empty
success, with origin/continuation/generation/connection/mount fences for old replies.

Owner text validates integer model requests 1–32, tool executions 0–128 and exact
duration 1000–3600000 milliseconds, retaining invalid input and accessible range
errors. Defaults remain 8/16/600000; zero tools is valid. Read-only review freezes
normalized instructions, original source, unique UUID-sorted ordered selections,
limits, fresh task/request identities and retryOf. Explicit edit/cancel creates
no admission. Separate new-attempt configuration retains original saved instructions,
source and link, independent of ordinary selected chat or archived/history pages.
Existing Main custody and Engine exact policy/dispatch/accounting own confirmation
and restart recovery; confirmed payloads never rebuild from current choices.

The supplied Issue records #99 closed and PR #100 merged at
`f441f9004cedccb8b1ec9879915c212f497ee6a1`, with a historical 113-case
Electron summary at `0f34bfa9504c3af1856070d9f2f4373af9ee29fd`.
Earlier #99 implementation-time pending-validation prose above is historical.
These supplied dispositions are not current-diff validation or independently
inspected complete logs in this coding container.

Default-discovered controller/static, connected native/private/disk-custody and
actual Electron regressions cover subset/empty authority, allowance boundaries,
chosen physical-send/tool exhaustion, persisted deadline/consumption, configuration
races, explicit cancellation and linked continuation, and complete process restart
after both lost committed ACK and saved-but-withheld delivery. Supplemental mounted
controlled-port races stay separate from genuine native/restart journeys. The
[acceptance/evidence record](evidence/issue-101/README.md) maps A1–A12 and related
suites. No dependency, manifest, private format, permission/accounting policy,
governance or trusted harness changes are included.

Local final check results are recorded below. pnpm, dependencies, TypeScript,
Electron and Docker are unavailable here. React/native tests, full typecheck,
smoke/build/bundle-check, complete isolated Electron and fresh independent Review
are pending_host/unrun. Implementation and authored regressions are
ready_for_validation; that status does not establish Issue acceptance or waive
any exact-head controller gate. No performance, power-loss, exactly-once-effect
or native OS accessibility/IME claim is made.

Issue #101 local checks on Node 22.22.3: **8 new configuration controller tests,
15 existing attention-controller tests and 12 existing confirmation-recovery tests
passed** (35 total). These used temporary copies with only local `.js` import
suffixes rewritten to `.ts`, executed by `node --experimental-strip-types --test`;
no contract implementation was substituted. The eight configuration tests were
rerun after the final origin-isolation assertion and passed. Node syntax stripping
passed for all 10 changed/new non-JSX TypeScript files. These checks do not validate
JSX/types or execute React, disk custody, native Engine or Electron. Documentation
validation passed for 100 Markdown files and 666 local links. All mandatory host
checks and fresh independent Review remain pending_host/unrun for this source.


Supplied #101 controller validation at
`616a482f0e8adfd6c5724fe06dad66bd951c851a` passed frozen installation
with `--ignore-scripts`, docs and full typechecking, then reported **627/628
core/integration tests passed**. The configured-subset native case timed out at
its omitted-Web `needs_attention` predicate. Static Renderer, configured physical
request/tool/deadline and connected disk-custody tests passed in that run. Script
tests, smoke, build, bundle-check and Electron were not reached. This supersedes
the initial dependency-backed execution limit for that historical source only.

The configured-subset regression now requires native unavailable-tool refusal
through the exact provider transcript, omitted Web tool schemas, zero actual Web
implementations/charged tool executions and two charged physical model sends,
then compares accounting after keyless reopen and original retry. It waits for
the synthetic model's committed answer: unavailable names can be refused before
a native ToolTask exists, so that refusal alone does not imply uncertain execution
or attention. Selected workspace execution, later-grant exclusion and changed
review/label refusal assertions remain. A new native lifecycle regression covers
installed-but-unoffered refusal, zero ToolTasks/effects, completed projection and
reopen/retry using the production `refreshTask` shared by both task adapters.
Only tests/documentation change in this correction; product policy and all
trusted timeouts, retries and harness inputs remain intact. The [failure and
correction record](evidence/issue-101/README.md#supplied-native-failure-and-unavailable-tool-regression-correction)
identifies related tests and pending_host/unrun revised native/TypeScript,
complete Electron and independent Review evidence.


Rework-local checks on Node 22.22.3: both changed native test files passed
`node --experimental-strip-types --check`; `node scripts/check-docs.mjs`
passed (100 Markdown files / 668 local links). These are syntax/documentation
checks only. No revised native runtime, TypeScript, Electron or full-suite pass
is claimed in this dependency-free coding container.


Supplied #101 validation at `d732bc7a36ea838b0cb28aaeb8e44682a5485dcf`
passed frozen installation, documentation, complete typechecking, **629
core/integration tests**, **24 script tests** (one additional platform skip),
smoke, build and bundle-check. The complete isolated Electron suite reported
**116/120 passed** (26.7 minutes), with failures in `execution.spec.ts`,
`proactive.spec.ts`, `task-configuration-races.spec.ts` and
`task-confirmation-lifetimes.spec.ts`. The earlier omitted-tool native correction
and its added lifecycle regression passed. This is historical failed validation,
not a corrected-source pass or Issue acceptance.

The combined native journey now explicitly refreshes and selects the later MCP
grant, checks it was initially unchecked and verifies the exact ordered review
before the unchanged execution/Action approval assertions. Both unavailable-choice
journeys now use Space and verify row retirement instead of querying a removed
checkbox's checked state. The shared controls return focus to capability Refresh
at removal only while the retiring checkbox still owns focus, with `preventScroll`.
The size-limit scenario now retains its 64 synthetic UUID/label choices across
reads, isolates the original custody preflight alert, and checks all choices and
the editable draft remain; genuine identity-change warnings stay intact.

Two new default-discovered production-controller regressions reproduce immediate
saved-choice removal and stable-versus-replaced discovery after review refusal.
All **10 configuration controller tests pass locally** using temporary copies
with only the local import suffix rewritten for Node source execution. Mounted
focus, native execution, complete Electron and revised TypeScript checks remain
pending_host/unrun because dependencies/pnpm/TypeScript/Electron/Docker are absent.
The [four-file failure/correction record](evidence/issue-101/README.md#supplied-four-file-electron-failures-and-configuration-corrections)
maps every failure and related test. The controller first reruns those four files;
focused evidence does not replace complete exact-head gates and fresh independent
Review. No dependency, policy, manifest, trusted harness, timeout or retry change
is part of this correction.

Current rework syntax checks passed for the configuration controller test and all
four changed Desktop specs. Documentation validation passed (100 Markdown files /
669 local links). These checks do not execute JSX, native behavior, or Electron;
revised mounted-focus and complete regression evidence remain pending_host/unrun.

Supplied independent Review at `0c9399c00412dffbd1e95a91397aa5b669cc1d43`
reports all mandatory local commands passing, including **631 core/integration**,
**24 script tests** (one platform skip) and **120/120 isolated Electron tests**.
Review still returned **REWORK**: disconnected successful cleanup could leave an
invisible frozen configuration; `Number()` rounded invalid allowance text onto
integer boundaries; cancellation/failed discovery could lose focus. Those passing
results are historical and do not establish acceptance or corrected-head evidence.

The local configuration now retires settled review state even during disconnect,
while offline edits/discovery/review remain blocked. Allowance validation requires
decimal integer digits before conversion and keeps the unchanged ranges. Failed
review-return discovery and removal of focused Cancel new attempt return focus to
enabled capability Refresh with `preventScroll`; deliberate focus moves are
preserved. Two controller regressions failed before the fix (**10 passed / 2
failed**), then all **12 configuration tests passed** using Node 22.22.3 and
temporary copies with only the local import suffix rewritten. Mounted authored
regressions cover both automatic and recovery cleanup across disconnect without
remount/resend, precision/underflow submission, and Enter/Space cancellation with
held discovery failure, successful discovery and deliberate focus movement.
The [independent Review correction record](evidence/issue-101/README.md#independent-review-corrections-disconnected-settlement-exact-text-and-focus)
identifies each finding and affected tests. Mounted React/native/Electron, revised
JSX/typechecking, mandatory exact-head full validation and fresh independent
Review remain pending_host/unrun; implementation is ready_for_validation.


Final correction-local syntax checks passed for the configuration controller/test
and all three changed/new Desktop specs. Documentation validation passed
(**100 Markdown files / 670 local links**). The 12-test controller suite passed
after negative exponent underflow coverage was added. These checks do not execute
embedded JSX bundles, mounted React or native Electron behavior; those checks
and the complete final gates remain pending_host/unrun.


Supplied independent Review at `f7ac77ac82301280643b13f4e3db1ca40d29ab84`
reports **633 core/integration**, **24 script tests** (one platform skip), all
other mandatory local commands and **128/128 isolated Electron tests** passing.
Review returned **REWORK** for one uncovered A11 entry transition: new-attempt
configuration requested focus while `run()` still disabled Cancel new attempt.
The historical passing logs and earlier correction coverage do not establish
acceptance or validation of the revised source.

A local execution of the extracted production asynchronous functions reproduced
`busy=true → configuration begin → disabled focus request → busy=false` and failed
the final-focus assertion before correction. New-attempt entry now queues an exact
identity/version-bound request and consumes it after the rendered destination is
enabled. Both successful and failed capability discovery transfer focus using
`preventScroll`. Deliberate focus movement retires the request even after blur;
cancellation, origin/continuation/detail changes, disconnect and unmount invalidate
obsolete requests. Six added mounted regressions hold lookup/discovery, enter with
Enter/Space from history and exact detail without manually focusing new controls,
and cover deliberate moves, stale replies and zero admission/custody/provider
calls. The [entry-focus correction record](evidence/issue-101/README.md#independent-review-correction-focus-when-entering-a-new-attempt)
identifies the affected tests and evidence limits.

Node 22.22.3 ran **10 passing extracted production-function diagnostics** after
the correction, using modeled commit/focus rather than React/DOM. The updated
Desktop spec passed Node non-JSX syntax checking. Dependencies, JSX/typechecking,
mounted React/Electron, complete exact-head validation and fresh independent
Review remain pending_host/unrun. No authority, accounting, custody, manifest,
dependency, policy or trusted harness changes are included; implementation and
authored regressions are ready_for_validation.

Entry-focus correction documentation validation passed: **100 Markdown files /
671 local links**. The local diagnostics and syntax/docs results do not replace
mounted execution, complete final validation or independent Review.


Supplied independent Review at `c6a259bc550dcd66409eb116ef7a03884ff4155e`
records all mandatory local commands passing, including **633 core/integration**,
**24 script tests** (one platform skip) and the complete **134/134 isolated
Electron suite**. Review nevertheless returned **REWORK** for initial exact-task
lookup failure during continuation entry: the disabled initiator lost focus and
the unready focus request was discarded after unlocking. Those historical passes
do not establish acceptance or validate this corrected source.

A local extracted-production-function diagnostic reproduced rejected lookup ending
with focus on body and failed its expected-focus assertion before correction.
Pending continuation focus now records lookup failure/refusal explicitly and,
after unlocking, restores an enabled initiating control or the existing explicit
original-operation retry control. It keeps identity/version, connection, lifetime,
selection and deliberate-focus-movement fences and uses `preventScroll`. Lookup
failure creates no configuration/review/admission and never retries automatically.
Five added mounted scenarios cover Enter/Space from both history and exact detail,
held rejection/identity mismatch/stopped-proof refusal, deliberate moves and blur,
repeated explicit retry failure, stale navigation, retained drafts and zero
admission/native-task/custody/provider effects. The [failed-lookup correction record](evidence/issue-101/README.md#independent-review-correction-failed-initial-continuation-lookup)
identifies each path and related tests.

After correction, the focused reproduction passed and **40 expanded extracted
production-function diagnostics passed** on Node 22.22.3. The changed Desktop spec
passed non-JSX syntax checking. These use modeled commit/focus and do not execute
React, JSX or Electron. Dependencies, full typechecking, mounted execution,
complete exact-head validation and fresh independent Review remain
pending_host/unrun. Implementation and authored regressions are
ready_for_validation; no dependency, manifest, policy, custody/accounting or
trusted harness changes are included.

Failed-lookup correction documentation validation passed: **100 Markdown files /
672 local links**. Focused diagnostics and syntax/docs results do not replace
mounted tests, complete final validation or independent Review.

## Issue #103: exact delivered file-action destinations (ready for host validation)

Saved Inbox approvals and recorded result Action references in both task entry
points now carry the complete public conversation/proposal binding into one
shared exact ActionReview destination. The existing bounded private read validates
and reveals only the named immutable preview/current status, including source
attribution. Ordinary chat stays selected. The source panel remains mounted,
hidden and inert, preserving drafts, results/Find and reading on Back. Explicit
saved-result Open retains authorized task context for Tasks and Skills & actions;
its return control restores the ordinary selected-chat task workspace.

Only explicit approve/deny/resume sends the displayed immutable tuple through
existing Engine operations. Window-only sessions shared with general Action
review retain pending/unknown identity and validated ACKs independently of view
subscriptions. Read/destination/mutation/connection/lifetime fences reject stale
replies; failed reconciliation remains guarded without replay. Disconnected
previews stay labelled last-confirmed. Mounted heading/Back/Resume-removal focus,
guarded keyboard activation, composition/229 handling, inert wrapped text and
compact/theme/media styles accompany authored actual Electron journeys.

Fourteen asynchronous production-controller tests and two source-routing checks
pass locally on Node 22.22.3. The routing regression failed on the dropped Inbox
proposal binding before implementation. Controller source execution uses temporary
copies with only a local .js import suffix rewritten to .ts, with already validated
DTO fixtures; it does not execute Zod, React or native Engine. Default-discovered
strict-validator, static React/callback, real native task/result/Inbox/decision and
five actual Electron scenarios are authored. Genuine journeys cover multiple B
proposals with A selected, exact denial/publication, full process restart, lost
ACK, stranded-approved explicit resume and disconnect; the supplemental mounted
held-port journey separately covers races and focus.

The initial coding snapshot lacked dependencies and could not execute the
dependency-backed checks. The current snapshot provides frozen offline
dependencies, with actual corrected-source results below. Complete isolated
Electron and fresh independent Review remain pending_host/unrun.
No full-suite or acceptance pass is claimed. Implementation and authored
regressions are ready_for_validation; host verification remains mandatory.
No product Engine, protocol/storage format, dependency, manifest, authority,
harness or governance changes are included. The
[A1–A6 evidence map](evidence/issue-103/README.md) records reproduction, tests and
remaining limits.

The assigned #103 Issue records #101 closed and PR #102 merged at
`1451af8289eda63ff7799d88405e84d8f2e5b656`, with a historical supplied 139-case
Electron summary at `ecc0fc427f89f7750d79fa3d914d9b5f4550372e`. Earlier #101
implementation-time pending-validation prose above is historical. That summary
was not independently verified here and is not evidence for this diff.

Issue #103 initial dependency-free local checks: **16 new controller/routing checks and 5 existing
transcript/title matching checks passed**. Ten changed/new non-JSX TypeScript
files pass Node syntax stripping, including both Desktop specs; embedded JSX
bundles are not compiled by that check. Documentation validation passed for
**101 Markdown files / 679 local links**. These are not TypeScript, React, native
Engine or Electron evidence. Those initial checks did not establish dependency-backed validation; the current
offline results follow. Host exact-head verification and independent Review remain
pending_host/unrun.


Supplied #103 validation at `a00f420681de12a577b0fec6a0c53df1949bf809`
passed documentation and workspace package typechecks, then failed Desktop-spec
TS2345 checks. Local compilation reproduced both reported errors: an object was
passed to `createConversation(UUID)`, and media array dimensions could be undefined.
The helper now supplies a UUID string and verifies the returned exact public
identity. Fixed size tuples preserve actual 760×560 and 900×700 BrowserWindow
resizing. The existing typecheck detects both regressions; all existing journey
assertions, compiler settings, discovery and trusted inputs remain intact.

Using the current preinstalled frozen dependencies, **pnpm typecheck, pnpm test
(654 core/integration tests; 24 script tests passed, one platform skip), pnpm
build, pnpm smoke and pnpm bundle-check passed locally**. This includes actual
shared-schema validation, React/controller tests and the real Harness/SQLite
multi-proposal task-result/Inbox/decision/keyless-reopen regression. The embedded
mounted race JSX compiled using its existing esbuild options; this does not execute
DOM or Electron behavior.

Fresh installation and final exact-head host verification, the COMPLETE isolated
Electron suite and fresh independent Review remain pending_host/unrun. No Electron
case executed in this container; the supplied failure also occurred before Electron.
The [compiler correction and validation record](evidence/issue-103/README.md#supplied-compiler-failure-and-corrected-offline-validation)
separates actual offline results from remaining host acceptance. Implementation
and authored regressions remain ready_for_validation.

Corrected-source `pnpm run docs` also passed: **101 Markdown files / 680 local
links**.


## Issue #103 independent Review corrections

Supplied Review at `e9a7cdb16596597499d2c7f59b85e8b1bd949f31` returned
REWORK for a late saved-item navigation replacing a newer task reference, lost
Inbox launcher focus after asynchronous reauthorization, and missing recorded-
reference resolved-outcome restart coverage. Its reported offline passes and
concurrently running Electron suite do not establish acceptance of this source.

Extracted production functions locally reproduced both navigation/focus defects
before correction. Direct task references now invalidate pending saved-item
navigation/selection, with a final generation check before saved Action opening.
Source identity is captured before detail clearing/awaits, and the shared root
navigation hook restores the exact remounted control or an enabled fallback after
render. Body/non-focusable elements cannot suppress fallback. Deliberate movement
and blur, superseding navigation, disconnect and unmount retire obsolete focus
requests. No authority, mutation replay or transport/storage change is added.

Both native recorded-reference journeys now resolve their exact Action before
complete shutdown and verify the original reference's applied outcome after
keyless relaunch, unchanged preview/public pair/file identity and unrelated state,
and zero decision/resume requests during reopen. Existing approved-unstarted
Inbox recovery remains. Three new mounted panel/root journeys hold authorization
and exercise newer reference ordering, Back/Escape, failed-read fallback and
owner-moved focus. These supplement the existing native and destination-race
journeys; eight feature Electron cases are authored but pending_host/unrun here.

Seven new handler/source-focus regressions pass. Full **pnpm typecheck, pnpm test
(661 core/integration; 24 script passes, one platform skip), and pnpm build pass**
with preinstalled frozen dependencies. Embedded mounted JSX compilation, smoke,
bundle and documentation results are recorded with the final checks below. No
mounted Electron pass or fresh independent Review is claimed. Those mandatory
host checks, fresh installation and exact-head verification remain pending_host/unrun;
implementation and authored regressions are ready_for_validation. See the
[Review correction evidence](evidence/issue-103/README.md#independent-review-saved-navigation-source-focus-and-resolved-reference-restart).


Final Review-correction checks: **pnpm smoke, pnpm bundle-check and pnpm run docs
passed**; docs validated **101 Markdown files / 682 local links**. Both controlled
Action specs' embedded JSX bundles compile. These results supplement the 661-test
core/integration pass, 24 script passes/one skip, full typecheck and build; they do
not execute any of the eight authored Electron cases or replace the complete
host suite and fresh independent Review.


## Issue #103 saved-task result navigation correction

Supplied Review at `cf4fa74c2c10fc3d9e658a3b2d2230f09f3109ef` confirms the
previous three fixes but finds a source-result race: delayed saved T1 detail could
start an automatic result lookup after explicit T2 selection, replacing T2 or
clearing it on failure while exact Action review kept the workspace mounted.
Its successful offline logs and concurrently running Electron suite are historical
and do not establish acceptance for this correction.

Five new default-discovered production-effect/controller regressions reproduced
replacement/erasure before correction (three failed, two passed) and now all pass.
Saved automatic opening captures the existing result-navigation lifetime; explicit
selection/invalidation expires it before any new read or loading/null emission.
Intentional new saved-target navigation creates a fresh opening. Already-started
read fences remain. This preserves the newer report, Find/reading state and source
launcher without changing Action binding, Engine behavior, transport or storage.

Two authored mounted Electron cases hold T1 detail, select/search/scroll T2, open
its Action, release successful/failing old-result backends and check no T1 read,
unchanged exact review and Back restoring T2/report/Find/reading/launcher focus.
They require zero mutations/provider dispatch and verify intentional new T3 saved
navigation still works. Ten feature Electron cases are now authored, all
pending_host/unrun here. Existing native restart and authority coverage remains.

Current **pnpm typecheck, pnpm test (666 core/integration tests; 24 script passes,
one platform skip), pnpm build, pnpm smoke and pnpm bundle-check passed** with
preinstalled frozen dependencies. All three mounted Action/result JSX bundles
compile; none executed in Electron. Documentation results follow. Fresh install,
final exact-head host verification, COMPLETE isolated Electron and fresh independent
Review remain pending_host/unrun; implementation and authored regressions are
ready_for_validation. The [result navigation evidence](evidence/issue-103/README.md#independent-review-saved-task-result-opening-lifetime)
records the reproduction, focused checks, current passes and remaining limits.

Saved-result correction documentation validation passed via `pnpm run docs`: **101
Markdown files / 684 local links**.


## Issue #103 parent notification/result navigation correction

Supplied Review at `42819968ded99dee48b3d7c2ace27455af4b4691` confirms the
previous fixes but identifies an earlier ordering gap: held saved-result notification
authorization could set T1 as a fresh task target after explicit T2 selection,
resetting T2's report/Find/reading/focus before its Action opened. Its reported
successful offline logs and concurrently running Electron suite are historical;
no final Electron result is supplied for this phase.

Eight new connected production-handler/effect/controller cases reproduced six
failures before correction. Explicit task result/detail navigation now retires
pending parent saved navigation synchronously before its read. The shared parent
fence also covers direct references, tab changes and explicit Inbox selection,
retaining the final generation check before saved taskTarget application. Tracking
the pending version preserves confirmed Inbox content when idle; genuinely later
saved navigation remains supported. Obsolete focus requests are disposed without
changing mutation, Engine, transport, scheduling or authority behavior.

All nine new regressions pass, including later saved navigation, idle Inbox
preservation and task-detail selection. Two authored mounted Electron cases hold
item/final-result authorization with successful/failing downstream backends, then
assert no superseded target/read, unchanged T2 report/Find/reader/launcher/focus,
exact T2 Action and Back preservation, zero effects and later T3 navigation.
Twelve feature Electron cases are now authored and remain pending_host/unrun here.

Current **pnpm typecheck, pnpm test (675 core/integration tests; 24 script passes,
one platform skip), pnpm build, pnpm smoke and pnpm bundle-check passed** with
preinstalled frozen dependencies. All four embedded mounted JSX bundles compile;
none executed in Electron. Documentation results follow. Fresh installation,
final exact-head host verification, COMPLETE isolated Electron and fresh independent
Review remain pending_host/unrun; implementation and authored regressions are
ready_for_validation. The [parent notification/result evidence](evidence/issue-103/README.md#independent-review-parent-saved-result-authorization-lifetime)
records the reproduction, current results and limits.

Parent-notification correction documentation validation passed via `pnpm run docs`:
**101 Markdown files / 686 local links**.


## Issue #103 repeated saved-task navigation correction

Supplied Review at `eac399ddbd39c278730b5c732b1b03522db1f91a` confirms previous
ordering/focus/restart corrections but reproduces a later-navigation defect:
saved T1 → explicitly selected T2 report → accepted original saved T1 remained
on T2 because the public task IDs had not changed. Two dependency-aware production
handler/effect/controller regressions failed before correction (0/2 passed).

Each accepted saved task navigation now has its own renderer-only token, separate
from the public task binding and pending authorization generation. Repeated T1
starts fresh exact detail/result reads; unrelated parent/history polls and
explicit T2 selection do not reset a report. Automatic opening waits for the
current detail snapshot, including reused DTO objects, and retains existing
supersession/read fences. Failure clears the older report and shows unavailable.
Obsolete continuation focus requests retire while confirmed admissions retain
custody. Engine, IPC, durable state, execution and consent remain unchanged.

Both new regressions and all prior navigation cases pass. Two supplemental
mounted Electron cases open T1, select/search/scroll T2, verify poll preservation,
then deliver a genuinely later original T1 notification. They require fresh T1
lookup and its exact recorded Action or safe unavailable state, the same task-draft
input/value, unchanged ordinary chat selection and zero mutation/provider effects.
Fourteen feature Electron cases are authored; all remain pending_host/unrun here.

Current **pnpm typecheck, pnpm test (677 core/integration tests; 24 script passes,
one platform skip), pnpm build, pnpm smoke and pnpm bundle-check passed** with
preinstalled frozen dependencies. All five mounted JSX bundles compile without
DOM/Electron execution. Documentation validation follows. Fresh installation,
final exact-head host verification, COMPLETE isolated Electron and fresh independent
Review remain pending_host/unrun. Implementation and authored regressions are
ready_for_validation; the [repeated-navigation evidence](evidence/issue-103/README.md#independent-review-repeated-saved-task-navigation)
records the reproduction, affected tests and available evidence.

Repeated-navigation documentation validation passed via `pnpm run docs`: **101
Markdown files / 688 local links**.


## Issue #103 supplied Electron failures and disconnected result retention

Supplied full validation at `81f537a02ad724e84f028b839c8adad0beee830d` passed
all offline gates, then **150/153 isolated Electron cases passed**. Three failed:
Action destination races waited for an intentionally disabled offline Refresh;
Unread Inbox and Result Find lost their loaded answer/Find field on disconnect.
All four genuine exact Action/native restart journeys and both repeated original
saved-result cases passed at that historical head. This does not establish
corrected-source acceptance.

Five default-discovered production-connection-effect/controller regressions
reproduced the retention/unresolved-state problem before correction (0/5 passed).
Disconnect now suspends selected Inbox reads: both authorization and result
read generations advance, confirmed ready content receives no replacement
emission, and unresolved content becomes unavailable. New-target navigation and
unmount still clear it. Existing freshness warnings, disabled controls, navigation
fences and explicit fresh lookup remain; disconnect/reconnect replay nothing.
All six new regressions and the full offline suite pass, including an additional
case that keeps saved non-result updates idle without an invented report failure.

The Action race spec now asserts disabled state and rejects a real Enter on the
focusable Refresh control with unchanged read/write counters. Both native
report cases additionally check the same Find field/query/focus and reader offset
survive disconnect before further local search. No fixture, runner, timeout,
retry policy, Engine authority, IPC or durable state changed.

Current **pnpm typecheck, pnpm test (683 core/integration; 24 script passes, one
platform skip), pnpm build, pnpm smoke and pnpm bundle-check passed** with
preinstalled frozen dependencies. Five mounted JSX bundles compile only;
corrected-source actual Electron is unavailable. Documentation validation follows.
The three prior-failing files, complete exact-head host verification/fresh install,
COMPLETE isolated Electron and fresh independent Review remain pending_host/unrun.
Implementation and authored regressions are ready_for_validation. The
[disconnect/failure evidence](evidence/issue-103/README.md#supplied-electron-failures-disconnected-inbox-retention-and-guarded-refresh)
records actual supplied results, reproduction, corrections and host checks.


Disconnect-correction documentation validation passed via `pnpm run docs`: **101
Markdown files / 690 local links**.

## Issue #105: continue a committed report in the selected chat (ready for host validation)

Skills & actions now forwards its committed-report action to the existing shell
ordinary draft owner. Both panels identify the selected ordinary chat independently
of saved B task context. One synchronous preflight validates the exact loaded
report, destination and admission availability, preserves the original draft,
encodes the existing labelled untrusted 1,800-unit excerpt and checks the complete
4,000-unit message before changing draft/reference together. Safe refusals for
length, retained/in-flight admission and unavailable report/destination appear
beside the report as alerts, retaining report/Find/reader/control focus and exact
ordinary admission identity. Proactive Tasks and Inbox use the same disposition;
Inbox uses its already loaded report without another asynchronous read.

Explicit follow-up retires older saved navigation. Task disconnect suspension
fences unresolved result reads while preserving confirmed content and local Find
under existing freshness warnings. Only successful local staging closes the source;
a one-use layout-commit request focuses the active matching composer with
preventScroll after hidden/inert ownership is removed. Composition/229 guards
and existing compact/theme/media styles apply. Only separate owner Send allocates
an ordinary request and uses existing Engine binding/current permissions and Main
journal recovery. No Engine product code, transport/storage format, dependency,
manifest, authority, policy or trusted harness change is included.

The initial four default regressions reproduced all dropped callbacks and silent
retained-admission refusal (0/4 passed). Final staging regressions pass 25/25,
including production shell/Inbox handlers, bounded encoding/Unicode, every
refusal, draft/reference/admission identity, stale read lifetimes and modeled
commit-time focus. The new connected real Harness/SQLite test proves B-result/A-
request binding, current ordinary permissions, same-ID retry/conflict and
reference provenance across configured/keyless reopen, excluding routine proposals
and automatic memories. All 709 core/integration tests and 24 script tests pass
locally (one platform skip); full typecheck, build, smoke and bundle-check pass
with the preinstalled frozen offline dependencies. Final post-edit verification
and docs counts are recorded in the [A1–A6 evidence map](evidence/issue-105/README.md).

Four genuine native Electron journeys and two supplemental mounted held-port
journeys are authored/default-discovered. Their actual execution, fresh frozen
installation, final SHA/diff-bound full local verification, COMPLETE isolated
Electron suite and fresh independent Review remain **pending_host/unrun**. The
supplemental JSX bundle compiles but has not run in DOM/Electron here. Coding has
no Docker/Electron session and claims no acceptance or waived gate. Ordinary
unsent drafts/associations keep their existing in-window lifetime. Ordinary Back
now retains report/Find/reading presentation; complete Renderer loss clears it. No power-loss, exactly-once effect or native OS accessibility/
IME certification is claimed.

The assigned Issue records #103/PR #104 merged at
`b02bc77996a7bc51c87f0a16821d1340abb142e5`, with a supplied historical 153-case
Electron summary at `97bff8a4fa5a15b730495d53b35a8a423dc0e67b`.
Earlier #103 pending-validation passages are historical implementation records;
those logs were not independently inspected here and are not evidence for #105.

Issue #105 final post-edit offline verification again passed: complete typecheck,
709 core/integration tests, 24 script tests (one platform skip), build, smoke,
bundle-check and supplemental JSX compilation. Documentation validation passed
for 102 Markdown files / 694 local links. The final spec-only journal-wait handling
also passes full Desktop typecheck. No Electron case executed in Coding; all
mandatory host validation and fresh independent Review remain pending_host/unrun.

## Issue #105 independent Review correction: ordinary Back

Supplied Review at `f336cddb306c1d293788a18b06581887e27c9fe3` identifies the
remaining A5 gap: ordinary Back destroyed the source subtree and its report/Find
state. Three detecting regressions reproduced it (0/3 passed) before correction.
The shell now keeps separate window presentation for Skills and proactive views,
keyed by selected ordinary conversation. Confirmed report identity, selected Inbox
binding/tab and Find visibility/query/occurrence/reader offsets survive Back and
same-source reopening without a report/item reread or focus replay. Panels still
unmount, dispose their old reads and stop timers. Pending content stays unavailable;
late success/failure cannot mutate a reopened source. New explicit selections and
new saved-target navigation retain their reset/identity fences. Consumed notification
identity and saved-target generation survive Back; complete Renderer loss clears
presentation. Ordinary draft/reference/admission custody and execution authority
remain with their existing owners.

All 11 new Back/restoration/controller/static regressions pass. The complete offline
suite passes 720 core/integration tests and 24 script tests (one platform skip),
with successful build, smoke and bundle checks. Four additional native Electron
journeys assert exact report/Find/reader restoration after Enter/Space Back/reopen
without reselection/reload, zero automatic reads/stage/send/effects, and original
ordinary draft/admission/journal identity for Skills, saved B/A, Tasks and Inbox.
The existing result-Find spec retains same-report tab state and still resets on
fresh explicit selection/full Renderer restart. Both Desktop files remain
pending_host/unrun here. Corrected-head full host verification and fresh independent
Review remain mandatory; implementation and authored regressions are ready_for_validation.
See the [Review correction evidence](evidence/issue-105/README.md#independent-review-ordinary-back-report-and-find-preservation).

Final Review-correction serial verification recorded exitCode 0 for typecheck,
720 core/integration tests, 24 script tests (one platform skip), build, smoke,
bundle-check and docs (102 Markdown files / 700 local links after final evidence links). The
[offline command record](evidence/issue-105/offline-validation.json) includes
actual statuses and source/test input hashes; it is not final Git-SHA-bound host
acceptance. The corrected mounted JSX bundle compiles without DOM/Electron
execution. Actual Electron, complete final host validation and fresh independent
Review remain pending_host/unrun.

## Issue #105 independent Review correction: repeated saved task into Skills

Supplied Review at `32b0c41c09cc613a84be32f2d74f1f6e8569e816` confirms the
ordinary-Back correction but identifies an A3 handoff gap: repeated accepted saved
B/T1 navigation could leave Skills' retained B/T2 report selected. Two new connected
production root/restoration/effect regressions reproduce it before correction
(0/2 passed). Every accepted saved-task handoff now expires only the selected
ordinary conversation's Skills report/Find presentation before retaining the
binding. The next Skills opening uses existing exact detail/result reads; success
reveals T1 and failure remains unavailable without falling back to T2. Ordinary
Back without a new handoff still preserves report/Find/reading. No request UUID,
ordinary draft/reference/admission state, IPC format, runtime or authority changes.

Both new regressions and all 29 focused Back/repeated-navigation/read-fence tests
pass locally with the preinstalled frozen dependencies. Two additional genuine
native Electron journeys use distinct B/T1 and B/T2 while A remains selected,
repeat the saved T1 handoff, hold fresh success/failure replies, and assert no T2
fallback or focus theft, unchanged ordinary draft/pending/journal identity and zero
automatic stage/send/effects. They are authored and typechecked, but actual Electron
is pending_host/unrun here. Final offline results are recorded in the
[acceptance/evidence map](evidence/issue-105/README.md#independent-review-repeated-saved-target-handoff-into-skills).
Complete exact-head host validation, the COMPLETE isolated suite and fresh independent
Review remain mandatory; implementation and authored regressions are ready_for_validation.

Final repeated-Skills correction offline checks all exited 0: complete typecheck,
722 core/integration tests, 24 script tests with one platform skip, build, smoke,
bundle-check and docs (102 Markdown files / 703 local links). The existing command
record now binds 23 source/test inputs to these real results. The two new native
journeys and complete exact-head Electron/independent-Review gates remain
pending_host/unrun in Coding; no acceptance or host-suite pass is claimed.

## Issue #105 independent Review correction: retained report versus failed task

Supplied Review at `830fb4672f5441bf6a0d419b164123702de566e4` confirms the
production behavior and identifies one inconsistent mandatory Electron assertion:
after restoring a completed report through Tasks → Inbox → Tasks, creating a
separate failed task still expected the entire viewer/Find to disappear. A local
production-function diagnostic reproduced the contradiction: disposal, restoration
and successful task confirmation retain the original ready report and open query.
This is diagnostic evidence, not an executed Electron failure.

The existing Result Find case retains every initial held/provisional exclusion
and the failed row's absent result control. It now checks the Engine's exact
failed task has no result ID or committed answer, while the displayed report,
public result/task binding, text, Find query/occurrence and query element still
belong to the original completed task. An additional default-discovered production-
confirmation/restoration/static-rendering regression checks that same distinction.
All 12 focused presentation tests and full typecheck pass locally. No product,
dependency, manifest, runtime, policy, fixture or runner behavior changes.

The affected Electron file is `tests/desktop/result-find.spec.ts`; actual Electron
and complete final host validation/fresh independent Review remain pending_host/unrun.
Final offline results are recorded in the [acceptance/evidence map](evidence/issue-105/README.md#independent-review-retained-completed-report-and-distinct-failed-task).
Implementation and authored regressions remain ready_for_validation, without an
Issue acceptance or current host-suite pass claim.

Final retained-report/failed-task correction checks all exited 0: complete typecheck,
723 core/integration tests, 24 script tests with one platform skip, build, smoke,
bundle-check and docs (102 Markdown files / 704 local links). The command record
contains 23 matching source/test hashes. This correction changes regressions/docs/
evidence only; actual Electron, complete final host validation and fresh independent
Review remain pending_host/unrun.

## Issue #105 host validation correction: report alert and Inbox delivery setup

The supplied complete isolated Electron run at
`770bf7f3a102bd0f41eed0872e768721ea862cff` reports 162 passing cases and three
failures. Both supplemental staging-race cases matched the independent capability-
discovery alert as well as the report refusal. Their assertion now resolves the
alert inside the labelled Committed task result region. The native ordinary-Back
Inbox case refreshed before the independent Engine delivery wake published its
saved result; waiting on a missing row could not update that page snapshot.
Initial route setup now waits read-only for the exact committed result ID in the
bounded saved Inbox page before its explicit refresh, and checks the loaded
report's public result ID. Back/reopen itself still performs no refresh, selection
or reread, and retains all report/Find/reader/focus, journal and zero-effect checks.

Two default-discovered diagnostics execute the spec helper/assertion with
controlled ports and real page-controller/static component output. Both reproduce
the old defects, including an unrelated saved result and simultaneous alerts;
both pass after correction. All 22 focused regressions and complete typecheck pass
locally. These are ordering/selector diagnostics, not mounted Electron evidence.
No product, dependency, manifest, fixture, runner, timeout or retry changes.
See the [host failure and correction record](evidence/issue-105/README.md#host-validation-report-alert-and-inbox-delivery-setup).
Corrected focused files are `result-staging-races.spec.ts` and
`result-staging.spec.ts`; the host must then run the COMPLETE suite at that same
head. Final host verification and fresh independent Review remain pending_host/unrun;
implementation and authored regressions are ready_for_validation.

Final host-failure correction offline checks all exited 0: complete typecheck,
725 core/integration tests, 24 script tests with one platform skip, build, smoke,
bundle-check and docs (102 Markdown files / 708 local links). The refreshed
command record binds 24 source/test inputs. The supplied 162/165 host result is
historical failed-head evidence; corrected actual Electron and independent Review
remain pending_host/unrun.

## Issue #107: inspect exact saved routine-run tasks (ready for host validation)

Routines now labels each saved occurrence by time, saved revision and scheduled or
run-now kind, with an explicit task-opening control when a binding exists and a
truthful no-task explanation otherwise. A validated displayed-pair capture uses
the routine's immutable source conversation and occurrence's saved task UUID,
including earlier revisions and archived/later-page work while ordinary chat A
stays selected. The existing TaskWorkspace supplies authoritative outcome/detail,
matching committed report/Find, attention, exact Action and delivered follow-up
controls; scheduling settlement alone never claims success.

Each accepted opening advances the existing intentional navigation token and
retires older parent authorization. Back fences unresolved child reads. The
source stays mounted, hidden and inert, retaining its routine page/filter,
loaded occurrence continuation, pending preview and editor draft. One-use
post-render focus requests restore the exact launcher or enabled routine control
with preventScroll and retire on deliberate owner movement. Explicit task-detail
selection now also fences an older pending result. Navigation creates no new
attempt or decision and changes no Engine/runtime/IPC/storage/dependency policy.
Full Renderer loss clears navigation context; durable outcomes reopen afresh.

The initial two occurrence regressions reproduced the absent launcher/no-task
explanation, and two connected result-read regressions reproduced obsolete
emissions after newer detail selection. The new genuine Harness/SQLite regression
passes scheduled/run-now bindings, 17 preceding native completions, revision
change, archive/page exclusion, wrong binding, stable public identities and
keyless reopen with zero additional terminal provider sends. Before final focus
regressions, full offline checks passed 736 core/integration tests and 24 script
tests with one platform skip, plus typecheck/build/smoke. Final checks are recorded
in the [A1–A6 evidence map](evidence/issue-107/README.md) and its command record.

Three genuine native Electron journeys and four supplemental held-port mounted
journeys are authored/default-discovered using the unchanged shared fixture.
Actual Electron, fresh dependency preparation, final exact-head full host gates
and fresh independent Review remain pending_host/unrun; ready_for_validation
means source and regressions are ready for those host phases, not acceptance.
No performance, power-loss, exactly-once-effect or native OS accessibility claim.

Issue #107 final offline checks passed with the preinstalled frozen dependencies:
complete typecheck, **738 core/integration tests; 24 script tests, one platform
skip**, build, smoke and bundle-check. All four embedded supplemental JSX variants
compile. The documentation script first detected a link to the not-yet-created
command record; after creating it the complete test rerun passed. Documentation
validation is recorded with source/test hashes in the linked command record.
Actual Electron (all seven new cases and the COMPLETE suite), final exact-head
host verification/fresh preparation and independent Review remain pending_host/unrun.


## Issue #107 historical independent Review: verification evidence reconciliation

These entries preserve earlier failures and unavailable-evidence statements. The
fresh host reconciliation recorded below supplies the later offline pass for its
named head/diff; it does not rewrite those historical records.

Supplied Review at `836df31172e873a4d6c87eb5e9090cb5dc7b5b2e` finds no
substantiated production-code defect and returns REWORK only for contradictory
mandatory offline evidence: controller exit code 1 versus a log described as
successful through all required commands. The concurrent Electron run is not a
finding and its final result was not supplied. Before rework, all 17 recorded
source/test/doc hashes matched this snapshot.

The referenced controller record, original process result and retained logs are
absent from Coding. This phase preserves product code and tests, documents the
finding and reruns supported offline checks with direct process-status capture
in the [Review evidence record](evidence/issue-107/review-validation.json).
Those Coding results cannot reconcile or overwrite controller-owned historical
status. The controller must reconcile the original process outcome/stage and
provide consistent successful exact-head/diff-bound verification; any genuine
failed step still requires resolution. This ordinary host validation work,
complete Electron execution and fresh independent Review remain pending_host/unrun.
Implementation and authored regressions remain ready_for_validation. No gate,
runner, test assertion, discovery or policy is changed.

Issue #107 evidence-only rework reran complete typecheck and `pnpm test`:
**738 core/integration tests and 24 script tests passed; one platform test skipped**.
Build, smoke and bundle-check also returned process status 0; all captured signals
and spawn errors are null. Final documentation validation is recorded in the
Review evidence file. These actual Coding subprocess results do not resolve the
original host exit-status discrepancy or establish a result for the unavailable
Electron run. Controller reconciliation and all final host gates remain mandatory.


## Issue #107 host Electron correction: visible navigation focus

Supplied validation at `fa4bbbfbff63329b76241c5a968379c37e2643b1` passed
all ordinary verification and **171/172 Electron cases**. The single failure,
in `routine-runs.spec.ts`, focused Back to routine runs outside the compact
viewport. Historical scheduled/B/archive/keyless reopen, attention and all four
supplemental routine race cases passed. This supplies the concrete Electron
outcome missing from the earlier historical status entries; it is not acceptance.

Three detecting geometric/production-layout checks failed before correction
(one other guard case passed). The accepted one-use layout request now reveals
its focused destination or returned launcher inside the panel's own viewport,
with immediate minimal scrolling and space for the focus outline. Focus keeps
preventScroll; deliberate owner movement, obsolete requests, hidden/unavailable
controls and ordinary polls cannot trigger scrolling. Source state and outer
page reading remain under their existing owners. The original failing Electron
assertion stays intact, with added return/outer-scroll checks and strengthened
compact mounted coverage.

All 41 focused routines/task-read checks and complete typecheck pass locally.
The new mock's closest() return annotation corrected an initial TS2322 without
changing its behavior or assertions. Full final offline outcomes are recorded in
the [viewport correction evidence](evidence/issue-107/viewport-validation.json)
and [acceptance record](evidence/issue-107/README.md#host-electron-failure-focused-return-control-outside-the-viewport).
Corrected Electron execution is pending_host/unrun; the controller first reruns
`routine-runs.spec.ts`, then the COMPLETE same-head suite and fresh independent
Review. No dependency, manifest, Engine policy, fixture or harness change.

A further detecting regression reproduced an earlier saved-routine heading reveal
running again after the launcher was restored (six passing geometry checks / one
failing heading case before correction). That reveal is now consumed once per
accepted saved routine page. Returning to the same page leaves the launcher in
view; a genuinely new lookup can still reveal the same routine again. The four
supplemental mounted cases also exercise this saved-routine-to-run-to-return path.

Final viewport-correction offline checks passed with the frozen preinstalled
dependencies: complete typecheck, **745 core/integration tests and 24 script tests
passed, one platform test skipped**, build, smoke and bundle-check. All four
updated supplemental JSX variants compile without DOM/Electron execution.
Documentation validation and input hashes are recorded in viewport-validation.json.
The prior failed Electron file, COMPLETE corrected-head isolated suite and fresh
independent Review remain pending_host/unrun; no corrected Electron pass is claimed.


## Issue #107 historical repeated controller evidence finding

Reviews at `9fab928b004c7cb837c4f1869cba2b06635166d5` and
`f58556b9447d1e2386696b8d9dfcbc25704fb377` find no substantiated production-code defect, including in the viewport correction, but
repeat the P2/A6 controller-status conflict: exitCode 1 at offline_checks versus
a log described as successful through all mandatory commands. All 18 viewport
record hashes match this snapshot. The original controller evidence and process
result are absent from Coding, so this phase preserves implementation/tests and
records fresh direct check outcomes in the subsequentReview section of the
[Review evidence record](evidence/issue-107/review-validation.json).

The finding remains pending_host reconciliation of the retained process outcome,
recorded status/stage and exact head/diff. Repository Coding passes cannot resolve
or replace that controller-owned evidence. No new product regression is justified
by this finding, and no assertions, discovery, fixture, runner or governance
changes are made. The supplied routine-runs.spec.ts focused plan, COMPLETE
same-head Electron suite, final verification and fresh independent Review remain
host responsibilities; implementation remains ready_for_validation.

The earlier complete evidence-only Coding revalidation passed typecheck,
**745 core/integration tests and 24 script tests, with one platform skip**,
build, smoke and bundle-check. Each direct subprocess returned status 0 with no
signal or spawn error. Final documentation results are captured in the
subsequentReview command record. These measured results preserve the product and
test inputs and do not mark the controller evidence finding resolved. No actual
Electron or original controller-process result is newly demonstrated here.

The latestReadinessCheck in the same evidence record separately captures the
current documentation-only phase. The latest Review still requires controller
reconciliation, not another product-code change. No original controller process
result or final concurrent Electron result is available in this snapshot.

Current readiness checks passed complete typecheck and all 41 relevant routines/
task-read tests, with direct process status 0 and no signal or spawn error. The
final docs check is captured in latestReadinessCheck. This focused result does
not replace complete regression evidence or resolve the controller finding.


## Issue #107 supplied host reconciliation: offline passed

The host now supplies a fresh actual offline pass for head
`042cd6561abfab5c8a69c3c0a890e2a3d1bdce27`, diff
`5184c1a9c38313a38993e66df007560cbe4058ae75d5ae23d56ef58512a7b2a0`.
Its retained offline process exited 0 and is no longer running. The controller
records exitCode 0, stage offline_passed and tests true; the verification log is
bound by SHA-256 `4871bdbd60dae9ad754c8c251bbc5c1b991dc00afb2e2c8ddfe44928291d61d1`.
The record is retained as offline107-verified.json in controller storage. These
are supplied host facts from LOOP-ISSUE.json, not an independent read of host-only
files by Coding.

The host explains that onOffline copied unfinished-suite default status after
Docker inspect had already proved offline exit 0. It fixed that controller bug
outside the repository and performed this new run without rewriting history.
This reconciles the previous P2 offline-status conflict for the named head/diff;
the earlier unresolved/unavailable statements above describe their original phases.
The [existing evidence record](evidence/issue-107/review-validation.json) preserves
those records and separately reports the fresh supplied host result.

The diagnostic did not start Electron (e2e false). Complete isolated Electron,
fresh independent Review and final exact-head verification after this documentation
change remain pending_host/unrun. No acceptance or corrected Electron pass is
claimed. Implementation and authored regressions remain ready_for_validation;
this change updates only scoped documentation/evidence.

For this documentation/evidence correction, newly executed complete typecheck and
all 41 relevant routines/task-read tests passed with process status 0, null signal
and no spawn error. The final docs check is recorded separately in
reconciliationDocumentationChecks. Product and test inputs remain unchanged; no
new product regression is warranted by the externally fixed controller metadata
bug. These focused Coding checks do not replace complete final host validation.


## Issue #107 latest host validation: delivery-baseline setup correction

Supplied host logs at `7fc708620cb77b5d1f99a618cbe014dca8b6b9f1`
show successful frozen preparation and all offline gates (745 core/integration
passes; 24 script passes, one platform skip). All three focused routine-run
journeys and all seven native/supplemental routine-run cases in the COMPLETE
Electron attempt pass, including entry/return viewport visibility. The full
attempt reports **171/172 passed**; its sole failure is the existing length-refusal
journey in `result-staging.spec.ts`. Its no-mutation baseline captured an empty
Inbox before the independent delivery wake; the final comparison saw the normal
completed result. These are supplied host results, not Coding execution.

The spec's shared setup now awaits the exact result/task/conversation delivery
before returning for baseline capture. The final whole-Inbox equality assertion
and other report/Find, mutation/provider, keyboard/media and recovery checks stay
intact. Two new default-discovered diagnostics execute the actual helper with
controlled delayed delivery; both empty and unrelated-result catalogs fail before
correction and pass afterwards. Product code and the trusted fixture/runner are
unchanged. See the [current acceptance/evidence map](evidence/issue-107/README.md#current-validation-settle-delivery-before-staging-baselines)
and [command record](evidence/issue-107/delivery-validation.json).

Newly executed complete typecheck and all **198 affected renderer task/routine
and connected Harness/SQLite tests** pass locally. Documentation validation is
recorded separately in the command record. These are relevant offline checks,
not a complete regression or Electron acceptance pass. The current host-first
target is `tests/desktop/result-staging.spec.ts`, then the COMPLETE same-head
isolated Electron suite, final exact-head verification and fresh independent
Review. Those final checks remain pending_host/unrun in Coding; implementation
and authored regressions remain ready_for_validation.


## Issue #107 current host finding: conversation recovery teardown

The latest supplied host logs at
`8f91fb2498c971a7605daa5d207b0bc80cafa5e3` pass frozen preparation,
all offline gates (747 core/integration tests, 24 script passes, one platform
skip), all ten staging journeys in both focused/full execution, and all seven
native/supplemental routine-run journeys. The COMPLETE attempt remains failed:
171/172 tests pass, while the existing lost-ACK A/B recovery journey in
`conversations.spec.ts` times out during desktop teardown, with an additional
worker teardown error. No product assertion failure or exact stalled cleanup
operation is supplied. Host traces/process state are not available in Coding.

A new native default-discovered regression covers committed A/B chats with A's
client ACK withheld, original pending journal retained, default automatic memory,
two configured graceful closes/reopens, Engine lock release, unchanged exact
answers/request IDs and no ordinary-chat replay. Subsequent keyless inspection
and close add no provider sends. This passes locally and does not reproduce or
claim to fix the actual Electron teardown timeout. The Electron journey now makes
both Quits explicit named steps using the unchanged shared fixture/stop procedure,
assertions and timeouts, including final Quit before fixture teardown. No runtime
or trusted harness change is justified by the available evidence.

Complete typecheck and **67 affected native/controller/renderer tests** pass in
this phase. Documentation results and source/output hashes are in the
[teardown record](evidence/issue-107/teardown-validation.json), with the
[current acceptance limits](evidence/issue-107/README.md#current-validation-conversation-recovery-teardown-diagnostic).
The current host-first target is `tests/desktop/conversations.spec.ts`, then the
COMPLETE same-head isolated Electron suite, exact-head mandatory verification and
fresh independent Review. Those host checks remain pending_host/unrun; the timeout
cause is unresolved. Source and authored regressions remain ready_for_validation.

## Issue #109: repair unavailable confirmed-routine capabilities (ready for host validation)

Modify plan now retains the saved definition and exact capability UUID/label
pairs, exposes unavailable pairs for explicit keyboard removal and supports any
subset, including none. Same-UUID changed labels cannot appear checked as current
choices; duplicate labels keep distinct identities. Explicit routine-capability
Refresh preserves the latest deliberate selections and leaves later grants
unchecked. Loading, unavailable/stale discovery and invalid retained pairs block
review; successful empty discovery permits review after all saved pairs are removed.

A routine-owned window session retains draft/origin/expected revision and original
unknown-operation closure independently of mounted views. Fresh review freezes the
complete copied proposal input/UUID; retries cannot rebuild from a newer editor.
Exact authoritative preview identity/payload/digest/expiry is validated before
presentation. Definite refusal keeps editing available; delayed settlement cannot
clear a replacement draft, and discovery/proposal view tokens fence old replies
across disconnect/remount. Reconnect/remount never resend. Separate confirmation
activates the revision, explicitly disclosed for paused plans; Run now remains a
separate operation. Keyboard removal/review/cancellation focus respects owner
movement and reveals only accepted destinations inside the panel viewport.

The source diagnostic reproduced the original UUID-only checked state and absent
removal control. Default-discovered controller/component regressions and two new
connected real Harness/SQLite tests cover repair, exact authority/confirmation,
selected/omitted/empty native tools, frozen allowance, prior admitted routine
immutability, revocation and keyless result/accounting identity. Two genuine
Electron journeys and five supplemental held-port mounted cases are authored
using unchanged fixtures/harness. The [A1–A6 map and actual command record](evidence/issue-109/README.md)
separate executed offline checks from **pending_host/unrun** actual Electron,
fresh dependency preparation, final exact-head full validation and independent
Review. Implementation readiness does not establish acceptance or waive gates.

No Engine product enforcement, native format, transport, dependency, manifest,
security/governance or trusted harness change is included. Unsubmitted edits and
routine unknown operations remain window-only. No performance, power-loss,
exactly-once-effect or native OS accessibility/IME certification is claimed.
The assigned Issue records #107 closed/PR #108 merged; earlier pending-validation
entries above are historical, not new evidence for this implementation.

Issue #109 final post-edit offline validation passed with preinstalled frozen
dependencies: complete typecheck, **768 core/integration tests**, **24 script tests**
(one additional platform skip), build, smoke and bundle-check. All 18 new
controller/static tests and both connected native repair tests are included. The
supplemental mounted JSX also compiles without DOM/Electron execution. Documentation
validation passed for **104 Markdown files / 743 local links**; direct process
statuses and source/test hashes are retained in the linked command record. All
seven authored actual Electron cases, the COMPLETE final isolated suite, fresh
frozen preparation, exact-head host verification and fresh independent Review
remain **pending_host/unrun**. No current-head Electron acceptance is claimed.

## Issue #109 independent Review corrections

Supplied Review at `11f992299e85a53764dc4edc43fc3af5cc9a714d` reports all
offline gates passing (768 core/integration, 24 script passes/one skip) but finds
four P2 gaps. The concurrent Electron result is not supplied; it is not a current
pass or failure. Five new production-function regressions reproduced mutation
recovery loss and cancellation focus loss before correction. The due-preview copy
assertion also failed while the connected Engine scheduling behavior passed.

Shared window-session execution tokens now serialize mutations and original retries
across remount. Exact operation/token ownership fences pending cleanup, error state
and lock release, preserving a newer unknown proposal's original payload/UUID.
Confirmation copy now explains that normal scheduling activates and eligible due
work may start immediately, including for a paused revision; Run now is named as
its separate explicit operation. A connected native regression confirms a repaired
paused once plan within grace through private dispatch and observes one scheduled
task without Run now, frozen allowance, one physical send and keyless result recovery.

Cancellation during a held routine-page read falls back to the enabled persistent
Routines tab. Current and unavailable capability pairs now share ref-detachment
ownership capture and post-render enabled Refresh focus recovery, including UUID
replacement/relabel and successful empty discovery. Owner-moved focus/blur,
preventScroll, viewport reveal, unavailable controls and one-use consumption retain
their guards. No Engine scheduler/authority, native format, dependency, manifest,
fixture, runner, security or governance change is included.

All **103 focused routine/native checks**, complete typecheck and the full offline
suite (**781 core/integration passes; 24 script passes and one platform skip**) pass
locally with frozen preinstalled dependencies. Final build/bundle/docs and direct
status/hash evidence are in the [Review correction record](evidence/issue-109/README.md#independent-review-corrections).
Three genuine native and eleven supplemental mounted Electron cases are authored;
actual execution, the COMPLETE corrected-head isolated suite, final exact-head host
verification/fresh preparation and fresh independent Review remain **pending_host/unrun**.
Implementation and authored regressions remain ready_for_validation without an
acceptance claim. Earlier #109 results above are historical implementation evidence.

Final #109 Review-correction checks recorded direct process status 0 for typecheck,
781 core/integration tests, 24 script passes/one platform skip, build, smoke,
bundle-check and docs (**104 Markdown files / 750 local links**). The extended
supplemental JSX bundle compiles only; DOM/Electron execution is pending_host/unrun.
The [Review validation record](evidence/issue-109/review-validation.json) binds the
actual command outputs and current source/test inputs without claiming final
Git-SHA-bound host acceptance or independent Review.

## Issue #109 Review correction: focused deselection before native disabling

Supplied Review at `fff5683bf0c1e188f3180fdc70e6f5b25a95650b` confirms the
previous four fixes and reports successful offline gates (781 core/integration
passes; 24 script passes/one skip), but finds one A5/P2 keyboard gap. Unchecking a
current selected choice during loading/stale discovery disabled the same mounted
input; retirement-only focus capture did not run. The concurrent Electron result
is not supplied and is not treated as a failure or pass.

Two new production-handler diagnostics reproduced missing capture before correction
(7 focus tests passed / 2 failed). The choice handler now records focus ownership
before that deselection can disable the input. Existing post-render recovery
focuses enabled capability Refresh with preventScroll/panel reveal. Exact-pair
keys, native disabling, narrowing and fail-closed addition/review remain unchanged;
ready-state deselection, background changes and deliberate focus moves cannot
trigger or replay recovery. Controller, Engine, mutation ownership, allowance,
transport, dependencies, manifests, policy and trusted harness remain unchanged.

All 9 focus-handler/geometry tests, 2 added discovery-guard tests, all 74 routine
regressions and complete workspace/Desktop typecheck pass locally. Four new
supplemental mounted Space cases cover held/failed discovery, later success/failure,
same-node disabling, visible recovery focus and owner movement/blur. Three genuine
and fifteen supplemental feature Electron cases are now authored. Actual Electron,
the COMPLETE corrected-head isolated suite, final exact-head host verification/
fresh preparation and fresh independent Review remain **pending_host/unrun**.
Implementation remains ready_for_validation; see the
[focused correction and direct command evidence](evidence/issue-109/README.md#focus-before-native-disabling).

Final deselection-focus correction checks passed with direct status 0: complete
typecheck, **786 core/integration tests**, **24 script passes/one platform skip**,
build, smoke, bundle-check and docs (**104 Markdown files / 755 local links**).
The supplemental JSX bundle compiles without DOM/Electron execution. Current
input hashes and command/log outcomes are recorded in the focused evidence file;
all eighteen feature Electron cases and final host verification/Review remain
pending_host/unrun. These corrected-source checks are distinct from the earlier
supplied passing head and do not establish acceptance.


## Issue #109 validation correction: exact Instructions label

The supplied host run at `8aa1d341119a153b6ed0cae9aecb19af1b6eb348`
passed its offline checks but failed four Electron cases: three supplemental
repair races and the genuine due-confirmation journey. All four failed to find
`getByLabel('Instructions', { exact: true })`. The instructions textarea was
nested in its label, making initial textarea text part of Playwright's label
text. This supplied execution supersedes earlier passages saying no concurrent
Electron results or failed files had been supplied. At that historical head,
14 of the 18 feature Electron cases passed; corrected-source execution is pending.

Four default-discovered rendering regressions failed before correction (5 passed /
4 failed in RoutineCenter.test.ts). RoutineEditor now uses a separate visible label
and a React useId association. Empty, populated and HTML-like multilingual text
remain inert and separate from that label; simultaneous editors have distinct
associations. Existing submit-handler tests now render inside React's hook context
and retain their busy/invalid/discovery guards. The 29 focused editor/controller
checks pass. Electron assertions retain exact-label lookup and additionally check
accessible name, label-click focus, empty/edit transitions and stable IDs during
controlled updates. No selection, mutation, Engine or trusted harness behavior
changes. Related host rerun targets are `routine-repair-races.spec.ts` and
`routine-repair.spec.ts`, followed by the COMPLETE same-head isolated suite.

Actual corrected Electron execution, frozen preparation, final exact-head/diff-bound
host gates and fresh independent Review remain **pending_host/unrun**. See the
[label correction evidence](evidence/issue-109/README.md#instructions-label-and-supplied-electron-failures)
for this phase's actual offline results; earlier evidence records are historical.


Final label-correction offline checks returned direct status 0: complete typecheck,
**790 core/integration tests**, **24 script passes / one platform skip**, build,
smoke, bundle-check and docs (**104 Markdown files / 759 local links**). The four
new rendering regressions detect the old markup; all prior routine ownership,
focus and native authority/restart regressions pass in the full offline suite.
Corrected-source Electron and final host gates/independent Review are still
pending_host/unrun. No Electron runtime or Docker invocation was attempted here.

## Issue #111: fresh review from an expired first-time routine proposal

Exact saved Inbox expired previews now offer **Prepare a fresh review** at expected
revision zero. Fresh exact proposal/routine reads verify the unchanged expired
preview and require authoritative not_found for the routine. Confirmed/superseded,
changed/unknown or unavailable state cannot qualify. The original remains readable
and immutable, with expired confirmation disabled and explicit retry guidance.

Preparation copies only its definition into the existing editable routine controls,
retaining routine/source/revision zero, including an obsolete once time. Only
explicit Review persists a fresh frozen proposal UUID/digest/deadline; existing
unknown-operation custody retains exact input for explicit retry. Separate exact
confirmation activates normal scheduling, and Run now remains explicit. Current
Engine authority and concurrent-confirmation conflicts remain binding. No Engine
product, protocol/storage, dependency, manifest, trusted fixture/runner or policy
change is included.

Eligibility/read/editor/navigation/connection/lifetime fences protect newer state.
Old proposal settlement and confirmation reload cannot replace newer saved
navigation. One-use focus waits for the enabled editor, uses preventScroll and
panel-only reveal, and respects deliberately moved focus and blur. Ordinary chat,
drafts/reading and retained admission identity retain their existing owners.

Detecting component and production-settlement regressions failed before correction.
Default-discovered controller/component, deterministic native expiry and connected
real Harness/SQLite tests now pass, including original immutable retry, exact
boundary, authority/conflict refusal, saved Inbox recovery, explicit native run,
committed result/accounting and keyless reopen without terminal dispatch. Two
genuine Electron journeys and eight supplemental mounted ordering/focus cases are
authored/typechecked using unchanged fixtures. Actual Electron, complete final
exact-head/diff-bound host gates/fresh frozen preparation and fresh independent
Review remain **pending_host/unrun**. Coding readiness is ready_for_validation,
not Issue acceptance. [A1–A6 evidence and actual command record](evidence/issue-111/README.md)
record counts, process statuses and limits. Existing in-window draft/operation and
platform/durability limitations remain; no performance claim is made.

Final #111 offline verification returned direct process status 0 for complete
typecheck, **831 core/integration tests**, **24 script passes / one platform skip**,
build, smoke, bundle-check and docs (**105 Markdown files / 777 local links**).
The supplemental JSX bundle compiles without DOM/Electron execution. A final
focus regression detects obsolete copied-editor identity fallback; disposal and
connection fences run at layout commit, before asynchronous continuations can
install stale view state. The native compact/cancel spec additionally compares
retained ordinary admission payload and journal bytes. Current source/test hashes
and measured command statuses are recorded in the linked evidence file. All ten
new Electron cases, COMPLETE host validation and independent Review remain
pending_host/unrun; no Electron or Issue acceptance pass is claimed.


## Issue #111 independent Review correction: destination-owned failure messages

Supplied Review at `cab3f31b4a3064ccd51b20b33de340aec828e609` reports
passing ordinary gates (831 core/integration tests; 24 script passes/one skip)
but identifies a P2/A5 stale-failure defect. Held mutation rejection and delayed
proposal-refresh failure could overwrite a newer saved destination's error. The
concurrent complete Electron result was not supplied; no outcome is inferred.

Fourteen added production-handler regressions reproduce eight failures before the
fix and pass afterward. Both catches now guard destination error publication with
the existing navigation/connection/lifetime identity. Original operation settlement
still releases definite refusals, retains ambiguous frozen UUID/payload retries,
and leaves successful mutations settled despite failed refresh. Newer preview/error,
local editor text and deliberately moved focus retain their owners. Current
failures remain announced; no automatic resend, new global status, Engine/IPC/
storage/authority, dependency, manifest or trusted harness change is included.

All 23 mutation/layout and 145 affected renderer tests pass locally. Four more
supplemental mounted Electron cases exercise older definite/ambiguous rejection
after newer saved success/refusal, owner focus and exact retained payload. They
are authored and pending_host/unrun, bringing feature coverage to two genuine
native journeys and twelve supplemental mounted cases. Complete corrected-head
host validation/isolated Electron, fresh frozen preparation and fresh independent
Review remain pending_host/unrun; implementation and regressions remain
ready_for_validation. The [Review evidence map](evidence/issue-111/README.md#independent-review-correction-stale-mutation-failure-presentation)
and its separate command record distinguish corrected-source checks from the
historical passing offline head.

Final Review-correction offline checks returned direct status 0 for complete
typecheck, **845 core/integration tests**, **24 script passes / one platform skip**,
build, smoke, bundle-check and docs (**105 Markdown files / 782 local links**).
The extended supplemental JSX compiles without DOM/Electron execution. The separate
Review command record binds corrected source/test/doc inputs and actual output
hashes; the earlier 831-test record remains historical. Actual Electron, COMPLETE
same-head host validation/fresh preparation and fresh independent Review remain
pending_host/unrun. No acceptance or corrected Electron pass is claimed.


## Issue #111 independent Review correction: explicit refresh failure ownership

Supplied Review at `ddd5ad50c4228e0441aff952ff4662748cbf915e` confirms the
mutation-failure fix and reports successful offline gates (845 core/integration
passes; 24 script passes/one skip). It finds a separate P2/A5 explicit proposal-
refresh failure path that could overwrite newer saved-destination copy or publish
after disconnect. No final concurrent Electron result was supplied.

Nineteen new default-discovered tests execute the actual Refresh callback, loader
and navigation/edit handlers, reproducing **14 failures / 5 passes** before the
correction and passing **19/19** afterward. Both proposal-page and preview reads
are covered through newer saved success/refusal, refresh success/failure, editor
replacement/editing, disconnect and unmount. Failure publication now uses the
loader's current request/navigation/draft/connection/lifetime identity, matching
success. Stale pages start no obsolete preview reads; current failure remains
announced. Retained mutation closure/payload ownership and zero automatic sends
remain covered. All 164 related renderer tests pass locally.

Two additional mounted cases preserve newer saved success/refusal and owner focus
through late explicit-refresh rejection, bringing authored feature Electron
coverage to two genuine native and fourteen supplemental cases. Actual execution,
COMPLETE same-head validation/fresh preparation and fresh independent Review are
pending_host/unrun. Implementation and regressions remain ready_for_validation;
no Engine, IPC/storage, authority, manifest/dependency, policy or trusted fixture/
runner change is included. The [explicit-refresh evidence](evidence/issue-111/README.md#independent-review-correction-explicit-proposal-refresh-ownership)
and separate command record distinguish current offline checks from earlier heads.

Final explicit-refresh correction checks returned direct status 0 for complete
typecheck, **864 core/integration tests**, **24 script passes / one platform skip**,
build, smoke, bundle-check and docs (**105 Markdown files / 787 local links**).
The extended supplemental JSX compiles without DOM/Electron execution. Current
source/test/doc hashes and measured process outcomes are in the separate refresh
record. All sixteen authored feature Electron cases, COMPLETE final host gates/
fresh preparation and fresh independent Review remain pending_host/unrun; no
corrected Electron or acceptance pass is claimed.


## Issue #111 supplied Electron validation: saved-navigation assertion correction

Supplied host validation at `0d7707829cff390dded710fda5fe3d354a2d2745`
passed all offline gates (864 core/integration tests, 24 script passes/one skip)
and completed the four Electron shards with **204 passed / 2 failed**. All sixteen
Issue #111 native/supplemental cases passed at that historical head. Both failures
were existing Action-navigation assertions expecting generic operation copy while
the guarded destination correctly preserved its specific safe saved-read refusal.
This supplies the previously unavailable concurrent result; it is not full-suite
acceptance or corrected-source validation.

The two failed assertions now require the exact saved-destination message in the
Inbox alert. All keyboard/Back/Escape, fallback/owner-moved focus, private-error
and zero-effect checks remain, with an additional raw-error assertion after blur.
Three new default-discovered connected handler/rendering/spec-expectation checks
reproduce the stale assertions (1 pass / 2 failures) and pass after correction.
All 52 related tests and complete typecheck pass locally. No product, dependency,
manifest, authority, trusted fixture/runner, retry, timeout or policy changes.

The host first reruns `tests/desktop/action-navigation.spec.ts`, then the COMPLETE
same-head suite and final exact-head verification/fresh preparation and independent
Review. Corrected actual Electron and those final gates remain pending_host/unrun;
implementation and regressions remain ready_for_validation. The [supplied failures
and exact command record](evidence/issue-111/README.md#supplied-full-electron-validation-saved-navigation-alert-assertions)
separate historical host results, current offline diagnostics and unavailable proof.

Final saved-navigation assertion correction checks returned direct status 0 for
complete typecheck, **867 core/integration tests**, **24 script passes / one platform
skip**, build, smoke, bundle-check and docs (**105 Markdown files / 792 local links**).
The affected Action-navigation JSX bundle compiles without DOM/Electron execution.
The separate validation record binds actual command outcomes and current input
hashes. Corrected focused/full Electron and final exact-head host verification/
Review remain pending_host/unrun. This correction changes tests/docs/evidence only.

## Issue #113: exact routine execution allowance text (ready for host validation)

Confirmed-routine modification, pending-plan revision and delivered #111 copied
first-time definitions now retain all three allowance strings in the existing
routine-owned window session. Unique explicit labels, units, digit/range guidance,
associated announced errors and invalid state keep blank/invalid input correctable.
The form and production review controller require decimal integer representation
before conversion, preserving unchanged ranges/defaults and valid zero tools.
Successful Review freezes exact supported limits and the complete definition with
the original routine/source/revision into a fresh proposal; separate confirmation
and original immutable-operation recovery retain their existing ownership. Refresh,
supported remount, replacement and late replies cannot substitute another budget.

Two detecting regressions failed against the original implementation and pass after
correction. Ten new default-discovered allowance regressions and four new connected
real Harness/SQLite cases cover invalid direct review, chosen physical request/tool
exhaustion, zero tools, 1001 ms deadline refusal, later-edit immutability and accounting
through keyless reopen. Existing successful repair/expiry native journeys now enter
distinct chosen limits and retain exact results. All 211 affected renderer/native
tests and complete workspace/Desktop-spec typecheck pass with preinstalled frozen
offline dependencies. Final broader checks are recorded in the
[A1–A6 evidence and command map](evidence/issue-113/README.md).

Two new genuine Electron journeys, an added supplemental held-port journey and
extended existing expiry/unknown-operation cases are authored/typechecked. Actual
Electron, fresh dependency preparation, final exact-head/diff-bound full host gates,
the COMPLETE isolated suite and fresh independent Review remain pending_host/unrun.
Ready_for_validation establishes implementation readiness, not acceptance. Raw drafts
remain window-only; Engine enforcement/storage, dependencies/manifests, security/
governance and trusted harness inputs are unchanged. Earlier #109/#111 pending
validation passages above remain their historical implementation records.

Final #113 offline verification passed **881 core/integration tests**, **24 script
tests / one platform skip**, complete typecheck, build, smoke, bundle-check and
documentation validation. The extended supplemental JSX compiles after the normal
contracts build, without DOM/Electron execution. Direct process statuses and input/
output hashes are retained in the linked command record. Actual Electron and final
exact-head host verification/fresh preparation and independent Review remain
pending_host/unrun; no acceptance or current-head Electron pass is claimed.

## Issue #113 host validation correction: ordinary admission after Back

Supplied validation at `bc01a9b9c8641731f3e676569c541c58e34a2a29` passed
all offline gates (881 core/integration tests; 24 script passes / one platform skip)
and **208/209 isolated Electron cases**. Allowance, repair and expired-review journeys
passed; the existing Result Find retained ordinary-admission case failed to observe
`Admission unknown` after immediate Back → type → Enter. These supplied host results
supersede the earlier unavailable-Electron statements for that historical head.

A new default-discovered diagnostic executes the actual shell Back callback and
spec setup, reproducing a scheduled launcher-focus return interrupting ordinary
Enter before submission. The spec now awaits that focus return and panel removal
before typing. The required admission alert and all original journal/identity/Find/
full-restart/retry/provider assertions remain, with added exact message/source,
single-entry journal and authoritative absent-history checks. This controlled
ordering reproduction is not a definitive runtime diagnosis or an Electron pass;
host traces are unavailable here. No product, fixture, harness, timeout, retry,
dependency or manifest change is included.

All 19 focused diagnostics/presentation tests pass locally. Final offline commands
are recorded in the [host failure evidence](evidence/issue-113/README.md#supplied-electron-failure-ordinary-admission-setup-after-back).
The host-first file is `tests/desktop/result-find.spec.ts`, followed by the COMPLETE
same-head suite, final exact-head/diff-bound verification/fresh preparation and fresh
independent Review. Those checks remain pending_host/unrun; implementation and
authored regressions remain ready_for_validation without an acceptance claim.

Correction-local verification returned direct status 0 for complete typecheck,
**882 core/integration tests**, **24 script passes / one platform skip**, and docs
(**106 Markdown files / 804 local links**). The separate admission-validation record
binds current inputs and measured outputs. No production bundling change is included;
corrected focused/full Electron and fresh independent Review remain pending_host/unrun.

## Issue #115: connect an acknowledged Run now to its exact run and task

Explicit Run now now retains a window-session receipt independently of routine
and occurrence pages. It identifies the validated source/routine/occurrence,
saved revision, run-now kind, control UUID and Engine-saved request time, keeping
original acknowledgement separate from refreshed scheduling status and task
outcome. Explicit Refresh run status uses only a strict private v13 exact-occurrence
read. Validated saved task bindings open the existing TaskWorkspace/Back path,
including archive/later pages with ordinary chat unchanged. Source editor/page/
preview/raw allowance and existing attention/Action/follow-up retain their owners.

The additive UUID-triple read checks current ordinary registry/native metadata/
ledger provenance and directly keyed routine/occurrence integrity. Both full
serialized UTF-8 envelopes are capped at 4096 bytes; each call uses at most eight
application snapshot/native-view reads plus one handle lookup (current success:
five reads). Native regressions instrument bounds and zero commits/provider sends,
marker-free absence, taskless states, corrupt source, owned/forked rejection,
historical revision/end/archive and genuine 33rd-occurrence result/keyless recovery.
The read does no catalog/entry traversal, task refresh, document creation,
reconciliation, wake, admission or dispatch. Original mutation retry remains
immutable and serialized across supported remount; it cannot downgrade newer
status. Failed/mismatched status and disconnect disable Open while preserving
labelled confirmed content. Remount/reconnect never resend/refresh/open work.

Default contract/controller/component/private-boundary and connected native
regressions plus two genuine and two supplemental Electron journeys are authored.
The [A1–A6 evidence and actual command record](evidence/issue-115/README.md) separates
executed offline checks from **pending_host/unrun** actual Electron, fresh frozen
preparation, final exact-head/diff-bound full gates and fresh independent Review.
Implementation readiness is ready_for_validation, not acceptance or milestone
completion. Full Renderer loss clears the receipt; existing explicit history
recovers durable identities. No dependency, manifest, native format, scheduling,
permission/accounting policy or trusted harness change is included.

Issue #115 offline checks passed with direct process status 0: complete typecheck,
**902 core/integration tests**, **24 script passes / one platform skip**, build,
smoke, bundle-check and docs (**107 Markdown files / 820 local links**). The
supplemental JSX bundle compiles without DOM/Electron execution. The command
record retains the earlier script-docs failure separately from the successful
complete rerun, with post-edit source/test/doc hashes. A final spec-only addition
to the existing exact preload allowlist expects the authorized `occurrence`
method; the separate final typecheck/docs record covers it. Actual Electron,
complete final host validation and fresh independent Review remain pending_host/unrun.

Final entry-keyboard verification also guards Run now against composition/229
before its exact callback. The component regression and genuine UI journey retain
ordinary explicit activation. All offline commands again returned status 0 after
this addition: typecheck, **903 core/integration passes**, **24 script passes / one
platform skip**, build, smoke, bundle-check and docs (**107 files / 820 links**).
The latest command record binds this source and its final documentation update;
actual Electron and all mandatory final host gates/independent Review remain
pending_host/unrun.

## Issue #115 host validation correction: custody read measurement

Supplied host validation at `99b07eff1598c619f607b36a3af8ee42db509291`
passed all offline gates (903 core/integration tests; 24 script passes / one skip)
and **212/213 isolated Electron cases**. The lone failure was the native 33rd-run
receipt journey's final zero-mutation counter: opening TaskWorkspace performs
existing read-only custody discovery, which the spec counted as a mutation on
its multiplexed channel. Receipt/refresh/task/report/Back/editor assertions passed
before that check; restart assertions were not reached. The paused receipt and
both supplemental race journeys passed. These supplied results supersede earlier
unavailable-Electron statements for that historical head, without proving acceptance.

A new default-discovered diagnostic executes the actual observer with the production
confirmation-recovery controller and reproduced expected zero / received one on
discovery. The observer now records individual custody operations and counts only
confirm/retry/acknowledge/release as mutations, retaining forwarding and every
zero-mutation assertion. A second diagnostic checks every mutation, original
replies/refusals and other observed channels. The native journey also requires
observed discovery and repeats zero-mutation checks after full keyless restart.
Only specs/regressions/docs change; no product, dependency, fixture, harness,
timeout, retry or policy change is included.

The [supplied failure and current command evidence](evidence/issue-115/README.md#supplied-host-failure-custody-discovery-counted-as-a-mutation)
identify related tests and distinguish controlled offline diagnostics from actual
Electron execution. The host first reruns `tests/desktop/run-receipt.spec.ts`, then
the COMPLETE same-head suite and final exact-head gates/fresh independent Review.
Corrected-source Electron and final host acceptance remain pending_host/unrun;
implementation and authored regressions remain ready_for_validation.

Custody-observer correction checks pass full workspace/Desktop-spec typecheck,
**203 related routine/receipt/recovery/native tests**, and docs (**107 Markdown
files / 823 local links**) using preinstalled frozen offline dependencies.
The two new diagnostics are default-discovered. No production bundle input
changed; corrected focused/full Electron, complete final exact-head verification
and fresh independent Review remain pending_host/unrun.

## Issue #117: recover retained edits after confirmed-revision conflict

A definite proposal conflict now offers exact current-saved-plan inspection in the
existing routine editor. The shared schema and exact routine/source binding require
a strictly newer non-ended revision. Saved status and complete public definition
remain distinct from retained edited fields, ordered capability pairs and raw
allowance strings, including invalid text. Inspection, refresh, cancellation,
remount and reconnect do not adopt. Only explicit preparation changes the draft's
expected revision, with replacement/scheduling disclosure. Current capability and
exact-text validation still gate a fresh frozen preview; separate exact confirmation
changes the plan. Later revision changes conflict again through unchanged Engine checks.

Existing session and parent-operation owners block adoption and conflicting fresh
review while an original operation is unknown or executing. Read/editor/navigation/
connection/lifetime fences discard obsolete inspection replies without restoring
older values. Enabled post-render focus uses preventScroll and panel-only reveal,
respecting deliberate movement/blur. Delivered receipt/task inspection remains the
execution handoff. No Engine product, protocol/storage, dependency/manifest,
security/governance or trusted harness change is included.

Default-discovered controller/component and connected real Harness/SQLite tests,
two genuine Electron journeys and three supplemental held-port mounted journeys
are authored. Real native recovery/selected execution/keyless reopen checks pass
in Coding; full offline command outcomes and the A1–A6 map are recorded in the
[focused evidence](evidence/issue-117/README.md). Actual Electron, fresh frozen
preparation, final exact-head host gates, COMPLETE isolated Electron and fresh
independent Review remain **pending_host/unrun**. Implementation readiness is
ready_for_validation, not acceptance or whole-milestone completion. Unsent drafts
and retained routine operations remain window-only.

Issue #117 final offline verification returned direct status 0 for complete
workspace/Desktop-spec typecheck, **947 core/integration tests**, **24 script
passes / one platform skip**, build, smoke, bundle-check and docs (**108 Markdown
files / 830 local links**). The supplemental production-panel JSX bundle compiles
without DOM/Electron execution. A final spec-only refinement waits for exact
terminal occurrence settlement before restart/no-effect comparisons; final spec
and documentation checks and current input hashes are retained in the linked
command record. All five new Electron cases, COMPLETE final isolated validation,
fresh preparation and independent Review remain pending_host/unrun.

## Issue #117 independent Review corrections: direct blur and disconnect

Supplied Review at `01e5a1888622fe3c630d65169fa06e3f8e19a8cd` reports
passing mandatory offline gates but identifies direct inspection blur stealing
focus and a disconnect assertion expecting an adoption control that is removed.
The concurrent Electron outcome was not supplied; it is not evidence of a pass
or failure. Earlier #117 command records describe their original source.

The new production capture/layout diagnostic reproduced both successful and failed
read completion focusing after direct blur (3 passes / 2 failures before correction).
Pending inspection focus now retires on blur of its still-mounted initiator,
including blur directly to body. It cannot replay focus or panel reveal. Existing
cancellation/adoption control-removal transfers remain intact. The disconnected
journey now requires candidate/adoption absence, disabled Inspect, unchanged full
editor values/expected revision and zero new proposal/confirmation/provider calls.
A ready-candidate controller/static-rendering regression covers the exact retained
pairs, edited definition and invalid allowance text through disconnect/reconnect.

All five new default-discovered regressions and all 223 affected renderer routines
tests pass locally, as does complete workspace/Desktop-spec typecheck. Two added
supplemental mounted journeys cover direct blur success/failure with unchanged
focus and panel/outer scrolling; seven feature Electron cases are now authored.
Corrected actual Electron, COMPLETE final same-head host gates/fresh preparation
and fresh independent Review remain **pending_host/unrun**; implementation and
authored regressions remain ready_for_validation. [Review evidence and current
command record](evidence/issue-117/README.md#independent-review-direct-inspection-blur-and-disconnect-expectations)
separate actual local checks from supplied historical results and unavailable
mounted execution. No dependency, manifest, shared Action focus-helper, Engine
policy, IPC/storage or trusted fixture/runner change is included.

Final #117 Review-correction offline checks returned direct exitCode 0, null
signal and no spawn error for complete typecheck, **952 core/integration tests**,
**24 script passes / one platform skip**, build, smoke, bundle-check, embedded
production-panel JSX compilation and docs. Current source/test/doc hashes and final
documentation results are retained in the separate Review validation record.
Compilation and modeled focus diagnostics do not execute DOM or Electron; all
corrected feature journeys, COMPLETE final host validation and fresh independent
Review remain pending_host/unrun.

## Issue #119: recover an unretained Run now request after complete app loss

Explicit Run now now captures the exact public
`{conversationId, routineId, expectedRevision, requestId}` tuple and Main-owned UTC
capture time before forwarding. The separate mode-0600 version-1
`desktop-run-now-requests.json` holds at most one unresolved request per routine
and 64 globally within 65,536 serialized UTF-8 bytes. `O_NOFOLLOW` regular-file
reads with fatal UTF-8, private temporary writes/chmod/atomic rename, and preserved
corrupt/oversized/unsupported data retain the existing transport-custody discipline.
A definite typed preflight may report `not_attempted`; filesystem failures latch
custody closed until relaunch and never claim the request was unsaved.

Routines & inbox now exposes **Retained Run now requests** independently of routine
pages, selected ordinary chat and task/report/archive membership. It shows exact
source, routine, revision and control UUID plus local capture time as inert text,
which is explicitly distinct from Engine acceptance and the later Engine
`scheduledAt`. Inspect/compare never resend. Strict additive private v14
`run_now_compare` performs an authorized directly keyed read of the existing
control/occurrence/task records; worker receipt ordering keeps it behind an earlier
Run now mutation even after caller timeout. Complete comparison envelopes are
4,096 bytes, custody envelopes 32,768 bytes, and the production comparison is
bounded to 12 application/native-view reads plus one handle lookup. It commits
nothing and creates no marker; absent reads remain marker-free.

Accepted proof installs the original acknowledgement into the delivered #115 receipt
path before cleanup, and an explicit v13 status read and existing task/report/Back
path remain available. Cleanup failure retains the verified-accepted identity and
uncertain local removal separately; it never offers another send. Verified absence
permits only explicit unchanged original retry or guarded release, both after Main
repeats ordered comparison and exact ownership checks. A captured-but-undelivered
request may first reserve on explicit retry, so its later Engine reservation time is
shown separately from capture. An exact repeated control returns its original
acknowledgement without another forward; a different tuple conflicts. A newer
explicit receipt is never replaced by a recovered request. No automatic retry,
replacement UUID, permission restoration or execution replay is introduced. A stale completion cannot retire a
newer custody fact, and an unknown/failed routine write restores a current
read-only routine page while its retained mutation still blocks dependent writes.

A focused host rerun of the six prior-failing files then reported three failures:
the legacy Run now path left settled custody behind and blocked the next run of the
same routine, the current error was announced twice, and one authored assertion
looked for capture time in the receipt instead of the retained-request view. Legacy
success now acknowledges its exact compared proof, the panel renders one current
alert, and capture versus Engine reservation remain deliberately separate. New
real-disk regressions cover settled legacy custody and unresolved conflict.

The subsequent supplied offline run then passed documentation and typechecking and
reported 984/985 core/integration tests. Its single failure was the pre-existing
workspace replaced-root security regression: after a root rename/recreate the OS
could raise ENOENT before or during the read, surfacing `file_unavailable` instead
of `workspace_changed`. The read path now maps only OS-level errors by re-running the
captured-root identity check, so a replaced root reports `workspace_changed`
regardless of timing, while a genuinely missing file with an intact root still
reports `file_unavailable` and policy codes are untouched. A follow-up offline run
at `05de86c1ebd46ec7c2052e5e985a984022f1cf6d` failed the same regression before this
completion. A new default-discovered regression covers both classifications and
repeated replaced-root reads. All original strict assertions and the stable-tree
policy are unchanged.

A further host run at `87332d5da0457f43deb553d73766efa38091caed` failed one
offline test: a replaced workspace grant was still reported as `file_unavailable`
when the momentary identity re-check itself observed the root as absent. The
classification now derives from captured root identity (missing, unreadable,
symlinked, dev/ino or `realpath` changed) rather than from a transient OS error code,
with a regression that removes the root and then recreates a replacement tree.

Independent Review at `21424df4d0bf08881e1785984ae86fb108fbb2cc` returned REWORK
for substantiated defects, all now corrected: legacy Run now removed custody before
delivering its reply and resolved its source outside custody ordering; a present
null task manifest was treated as absence; verified-absent release did not retire its
in-window operation; receipt retries could report success without cleanup; an
existing receipt blocked viewing another retained request; a disposed comparison
could resurrect a settled fact; redirected reads could leave the view permanently
busy; late cleanup failure downgraded a newer ready status; recovery focus ignored
direct blur; and custody settlement skipped the owning destination's post-success
refresh. Legacy custody now retires only through a receiver-side exact
acknowledgement, source resolution runs inside per-routine ordering, and only absent
manifests prove absence. Authored Electron coverage adds another selected chat with
an archived source, recovered status/task/result/Back, revision-refused original
retry, and a held acknowledgement-cleanup failure. Corrected-source Electron and
fresh independent Review remain pending_host/unrun.

The earlier supplied complete isolated Electron run reported four
failures: two real Run now refusals caused by validating the task manifest with a
strict subset schema, one racing assertion that ignored the asynchronous receipt,
and one legacy over-send guard that hid the retained retry control. Comparison now
validates the complete pinned task manifest; unknown routine writes restore a
current read-only page; disconnect invalidates retained-discovery readiness; legacy
retry stays visible and focused. Authored journey expectations for exact native
occurrence and dependent lifecycle refusal were corrected without weakening
assertions. Corrected-source Electron execution remains pending_host/unrun.

A further host round at `01c142a5` failed three of the six focused Electron custody
journeys and Review returned REWORK for seven P2 findings, all corrected in source.
Authoritative recovery removal now invokes the exactly matching registered
settlement callback before discarding it (still recording removal when no operation
exists), so a released request no longer stays retryable. Detail and comparison
publication are fenced by that same shared settlement, so a held reply arriving after
removal publishes the removal instead of stale proof, detail or an acceptance
callback. The legacy setup in the revision journey now acknowledges its exact
delivered reply through a shared spec helper, and the duplicated top-level bridge
acknowledgement was removed so the narrow proactive surface is single-pathed. The
undelivered journey keeps keyless absence/inspection and then uses an explicit
configured continuation checkpoint to prove one exact completed task with the frozen
allowance and real provider consumption, passing every value explicitly into
serialized callbacks. The cleanup-failure journeys arm their filesystem obstruction
only for the real acknowledgement step, preserve and re-read the actual retained
bytes, and observe Main's own latch across remount, reconnect and keyless reopen;
normal automatic cleanup and recovery cleanup are both covered. The focus diagnostic
now invokes the extracted layout callback itself with every ref supplied and adds a
positive control, and new mounted journeys hold successful and failed
inspection/comparison replies through a direct blur, asserting unchanged owner focus,
no panel scroll and no later focus replay.

The complete isolated suite at `aed95b49` then failed three mounted cases in
`routine-expired-races.spec.ts` that expect the saved-destination refusal inside the
Routines region. The cause was a pre-existing wiring gap: `RoutineCenter` already accepts
and renders the shared error as its own alert, but `ProactivePanel` never passed it in and
still rendered a panel-level alert, so on the Routines tab the message existed only
outside the region. The panel now passes the error to `RoutineCenter` and suppresses its
duplicate alert on that tab, keeping exactly one alert per visible surface; new
default-discovered regressions assert the wiring in both directions. The focused custody
file passed 6/6 at that head.

Review at `10ebc2c1` confirmed the mounted parent-settlement, direct-blur and count
corrections, and returned REWORK for one P2 regression introduced by the previous focus
fix: the removal-triggered blur handler disposed the movement observer, so a deliberate
owner move during pending cleanup was missed and completion then focused and revealed
discovery over the owner's chosen control. The blur handler no longer disposes the
observer; movement observation stays live until the request is consumed, and ownership is
decided at commit time from the DOM plus the recorded movement — a detached initiator
allows discovery restoration only when the owner has not moved since, while a
still-connected but unfocused initiator is a deliberate direct blur. The fallback used
when the detail vanishes without a local action now captures ownership at that instant
instead of a bare boolean. New modeled regressions cover removal blur followed by
deliberate movement, removal blur with no movement, a focused detail removed without a
local action followed by owner movement, and the unchanged one-shot restoration.

The focused host rerun at `afc7fdf8` then failed two of six custody journeys, both
corrected. Removal focus ownership is now decided from the DOM at commit time instead of
from a blur-event flag, so an initiator that React removed while still focused — with or
without the blur Chromium dispatches on removal — returns focus and reveal to discovery
exactly once, while a connected-but-unfocused initiator remains a deliberate owner blur
that keeps the position; modeled regressions cover both removal orderings and the
deliberate-blur case. The guarded-release journey's journal helper now reports an absent
file as an empty journal so `expect.poll` retries instead of aborting with ENOENT, while
malformed content still fails as an integrity error.

A Review at `77af0961` confirmed the shared-settlement, removal-focus, cleanup-evidence
and API-documentation corrections, and returned REWORK for two P2 defects in the mounted
regressions. The parent-settlement journey had inspected the stale seeded tuple because
its harness changed custody without re-running discovery; it now explicitly refreshes
discovery and awaits the exact captured binding, and a new case drives a writer Run now
that already finished with an unknown reply so only recovery removal can retire it (a
controller-level regression models the same pending map, including the mismatched-tuple
case). Direct-blur coverage now focuses the real Inspect/Compare initiator, blurs it
while the reply is held, asserts `document.activeElement` is the body, and checks that
completion and later commits leave body focus, outer scroll and panel position unchanged;
removal is split into a deliberate move (focus and scroll preserved) and intentional
control removal (one-shot discovery restoration), with body identity asserted directly.
Current prose also reports the actual 1,021 core/integration passes.

A further Review at `346a549d` returned REWORK for four P2 findings, all corrected in
source. Shared settlement now invalidates a displayed detail, proof and action
eligibility in every mounted controller (not just the one performing the removal),
`refresh()` never retains a settled detail, and held read, comparison and retry replies
for a settled tuple resolve to the removal instead of a pending phase, stale proof or an
acceptance callback. Removal focus and reveal transfer only while the initiating action
still owns focus, so a deliberate move or direct blur keeps the owner's position and
scroll. The normal-cleanup Electron journey snapshots the genuine entry from the
preserved byte-identical copy instead of reading the obstructed live path, and compares
restored bytes with that snapshot after restoring only the obstruction; a new
default-discovered diagnostic covers that fault-helper and evidence-read ordering. The
mounted focus journeys now resolve their held inspection first, use a real scrollable
outer container with measured panel and outer offsets, exercise direct blur as well as a
focus move, remount without an intervening tab click, and start a genuine connected
parent Run now in an independent mounted panel before asserting settlement and
replacement ownership.

Default-discovered contract, real-disk custody, Renderer recovery/static, receipt,
Engine ordering/comparison and connected real Harness/SQLite regressions pass the
offline suite: **1029 core/integration tests; 24 script tests with one platform skip**,
plus typecheck, build, smoke, bundle-check and documentation validation. `run-now-custody.spec.ts`, the corrected
`run-now-recovery-races.spec.ts` and the updated `run-receipt.spec.ts`, `routine-runs.spec.ts` and `routine-revision.spec.ts`
author genuine committed-lost-ACK and captured-undelivered complete-process restart
journeys plus mounted held-reply focus coverage. Actual Electron, fresh frozen preparation, final exact-head/diff-bound
host gates, the COMPLETE isolated suite and fresh independent Review remain
pending_host/unrun. The custody file is unencrypted local transport state, not a
power-loss or exactly-once-effect guarantee. See the
[Issue #119 acceptance/evidence record](evidence/issue-119/README.md).


## Issue #124: Tailwind v4 / Nova dark foundation (ready for host validation)

The existing renderer now builds through renderer-local Tailwind v4, with official
shadcn `radix-nova` configuration, Lucide and the three official agent registries.
CLI 4.22.1 generated the Button/class utility; both match upstream byte-for-byte.
The existing Send/Retry admission control uses that Button and decorative Lucide
icons, retaining its text, accessible name, form submission and original state
owners. No screen layout, navigation, flow, copy, Engine or transport change.

One canonical theme maps the supplied dark palette to semantic variables and
Tailwind bindings, including shell/memory/MCP consumers and pale/wisteria Find.
Text consumers no longer use surface-valued `--muted`. Both native OS preferences
keep dark presentation; reading text shares 15px/1.75 system typography. Opaque
surfaces, compact controls, active Find distinction and forced-color focus remain.
Tailwind Preflight is omitted to preserve native control resets and geometry.

One root MotionConfig respects the user's reduced-motion preference, and one dark
Sonner host remains independent of panel navigation. No automatic toast/demo is
shipped. Sonner's supported local CSS export is bundled; the renderer Rollup build
removes its redundant runtime injection helper under the unchanged strict CSP.
Exact renderer manifest pins are granted; the host owns lockfile generation
and frozen verification. The initial renderer production audit has 90 packages
and zero version duplicates. Three pre-existing Engine-side duplicate names in the wider workspace
are candidly recorded, without unrelated package changes.

Current local verification passes complete typecheck, **1,029 core/integration
and 30 script tests** (one platform skip), smoke, build, bundle-check and six
focused foundation/theme regressions. The supplemental presentation bundle also
compiles through the actual Vite configuration; this is not DOM/Electron execution.
Four actual Electron cases are authored across the theme/foundation files, including
three genuine native journeys and one supplemental provider/toast exercise.
Existing workspace OS-preference, IME/229, clipboard/4000-character, growth,
geometry, focus and independent history assertions are retained.

Actual Electron, comparable source-bound before/after screenshots, final host
frozen preparation/lockfile audit, complete exact-head gates and fresh independent
Review remain **pending_host/unrun**. Readiness is not Issue acceptance. See the
[A1–A6 evidence and provenance](evidence/issue-124/README.md) for source/check
hashes, package/CLI versions, dependency caveats and remaining platform limits.


### Issue #124 clean-install verification correction

Supplied host validation at `010379145263de7f28beefad4b1638bd4c27a828`
passed frozen installation, docs, complete typecheck and all 1,029 core/integration
tests, then failed one script regression (29 passed / 1 failed / 1 platform skip).
That Vite test depended on compiled contracts from an earlier local build, while
host ordering runs tests before build. No later gate passed in that supplied run.

The focused regression reproduced the same missing production export locally.
It now awaits the existing contracts build before Vite, preserving all generated
utility, CSS, CSP-injection and Preflight assertions and production resolution.
All six focused checks pass. A full `pnpm test` started with contracts `dist`
absent passes **1,029 core/integration tests and 30 script tests**, with one platform
skip and process exit 0. Product source, dependencies/manifests/lockfile, test
scripts and trusted harness inputs are unchanged in this correction.

The [correction evidence](evidence/issue-124/README.md#clean-install-regression-prerequisite-correction)
records actual local checks separately from the historical failed host head.
Corrected-head exact host verification, COMPLETE isolated Electron, comparable
screenshots and fresh independent Review remain **pending_host/unrun**;
implementation and authored regressions remain ready_for_validation.


### Issue #124 independent Review: frozen audit and screenshot evidence

Supplied Review at `bc811ce8bddd2cfc30b18c3bb4abdaa41b94193b` passes A1–A4
and all ordinary verification, but returns REWORK for missing final frozen graph
and comparable source-bound baseline/final Electron screenshot evidence. It finds
no substantiated product defect; the concurrent Electron outcome was not supplied.

Coding now retains the actual preinstalled frozen renderer/workspace production
listings and matching installed/repository lockfile hashes. Renderer audit:
90 package names, zero duplicate versions. Workspace audit: 192 names, with the
three documented Engine-side duplicates. The actual token-providers pair is
3.1127.0 / 3.1150.0; the earlier 3.1153.0 no-lockfile audit is historical. A direct
baseline listing comparison and final SHA/diff binding remain pending_host.

One new baseline-compatible native capture journey authors 26 matched state/size
pairs across ready/answered, pending/failed, expanded draft, representative panels,
Find/focus and accessibility media. At execution it records actual PNG hashes,
viewport/media, source-file and spec hashes and runtime environment. The companion
comparison plan keeps baseline/final source identities, artifact paths and outcomes
null until host execution. No screenshots or baseline source were supplied here,
and none were captured in Coding; the screenshot finding remains open.

Complete typecheck and all six affected foundation/theme script regressions pass
locally. Product source, dependency manifests, lockfiles and trusted fixtures/
runners remain unchanged. See the [retained audit, capture plan and exact evidence](evidence/issue-124/README.md#independent-review-frozen-graph-and-comparable-captures).
Implementation and authored regressions remain ready_for_validation. Both missing
host proofs, the COMPLETE final isolated suite and fresh independent Review remain
**pending_host/unrun**, not accepted or waived by this evidence preparation.


### Issue #124 latest Review: A5 accepted; A6 screenshot collection pending host

Supplied independent Review at `c1d427554134a29f6d850f7e843421d14902990d`
again passes A1–A5, repeats the sole screenshot-evidence P2, and reports
successful frozen installation and all ordinary gates.
It verifies the retained frozen listings and their lockfile/product hashes and
reconstructs the baseline graph from the full diff, confirming the wider Engine
duplicates predate this Issue. The earlier dependency-audit finding is resolved
for that reviewed head; no unrelated dependency change is required.

A6's comparable isolated-Electron baseline/final screenshots remain the sole P2.
No new capture artifacts, source-bound comparison index, baseline checkout or final
concurrent Electron result were supplied to Coding. The existing 26-pair capture
journey/plan is preserved. Old screenshots from other feature snapshots are not
claimed as equivalent evidence. Product source, tests, manifests/lockfiles and
trusted harness inputs are unchanged in this documentation/evidence phase.

The [latest evidence record](evidence/issue-124/README.md#latest-review-dependency-proof-accepted-screenshot-proof-still-required)
keeps the screenshot finding explicitly open. Host capture, source/artifact binding
and comparison observations, COMPLETE final Electron, final exact-head verification
and fresh independent Review remain **pending_host/unrun**. Source and authored
regressions remain ready_for_validation; documentation and offline checks do not
resolve or waive the missing screenshot proof.


### Issue #124 host screenshot evidence collected

The host has completed the previously missing 26 baseline/final screenshot pairs in actual isolated Linux/Xvfb Electron. Baseline eb30e122 and product candidate 22254cb7 use identical comparison test source and unchanged trusted fixtures, with a separately hashed test-only baseline overlay. The [completed evidence index](evidence/issue-124/comparison-plan.json) and [visual comparison record](evidence/issue-124/README.md#host-completed-comparison-evidence-2026-10-21) retain all 52 PNGs, source/runtime identities, verified hashes and candid observations including asynchronous frame differences. Product candidate 22254cb7 passed all ordinary gates and the complete 243-test Electron suite. Screenshot collection is no longer pending; this evidence-only final head still requires complete exact-head verification and independent Review. Earlier Coding pending statements above are historical.


## T-8: inset desktop shell (implemented and validated on review branch)

The renderer composes generated shadcn Nova Sidebar and Resizable primitives into
an inset desktop navigation and resizable main region with a 54px header. Existing
conversation create/select/rename/archive/filter/pin handlers and panel entry points
are retained. Conversation Info and its local-storage/provider disclosure remain;
The owner-approved persistent Electron partition saves the layout preference
across full Quit; native titlebar/security settings and Engine/IPC contracts remain
unchanged. Zustand owns shell panel selection and a bounded persisted sidebar width only.
Report, draft and recovery state keep their original owners. No T-11 candidate
code is incorporated. See [acceptance, provenance and actual checks](evidence/t8-desktop-shell/README.md).

At `cd9be1f33852`, frozen preparation and all offline gates pass (1,029
core/integration tests; 31 script passes, one platform skip). The 17-case focused
run and COMPLETE 244-case isolated Electron suite pass. Source-bound screenshots
cover both desktop sizes and accessibility media; fresh independent source review
reports no issues. The owner-approved persistent session, explicit separator ID
and one-use guarded task-detail reveal resolve all failures found in this slice.
Documentation-only delivery commits retain exact source-bound Electron evidence
and rerun ordinary gates. T-9 through T-14 remain ordered follow-ups.


## T-9: conversation components (implemented and validated on review branch)

On top of merged T-8, Transcript now composes AI Elements Conversation/Message
and the existing composer uses Prompt Input. Exact requests, text-node Find,
per-conversation reading/follow intent, controlled drafts and admission identities
retain their existing owners. Activity uses AI Elements trace rows and prompt-kit
status presentation without changing the reducer, transport or final-answer owner.
Message roles share 15px/1.75 reading type and a 760px column without bubbles.

Copied components and exact dependencies are recorded in the
[T-9 acceptance/provenance record](evidence/t9-conversation-components/README.md).
At `6d35d9462e9e`, frozen preparation and all ordinary gates pass: 1,029
core/integration tests, 31 script passes and one Linux platform skip. The stronger
native screenshot test and COMPLETE 245-case isolated Electron suite pass, with
real source-bound images at both desktop sizes and a visible native tool trace.
Initial independent source review found no correctness issue; its screenshot
finding is corrected without changing production code or weakening assertions.
Documentation-only delivery retains exact Electron proof and reruns ordinary
gates before final acceptance review. No Engine, IPC/DTO, native window, apps/web
or trusted-harness change is included. T-10 through
T-14 remain ordered follow-ups.


## T-10: shared owner confirmations (implemented and validated on review branch)

The existing file, routine, task allowance, retained task-confirmation and memory
deletion reviews compose one AI Elements Confirmation/Nova card. All original
review facts, immutable callbacks, guarded controls, explicit recovery, named
regions, focus refs and composition behavior retain their existing owners.
Canonical source/effect/footer presentation and rose risk/expired states replace
separate card styling. No new approval or execution semantics are introduced.
The [scope, provenance and actual checks](evidence/t10-owner-confirmations/README.md)
bind the product/test head `5d79f4f2a32e`: frozen preparation, all offline
gates, 1,030 core/integration tests, 31 script passes/one Linux skip, focused
16/16 and COMPLETE 245/245 isolated Electron journeys pass. Twelve actual native
captures cover every affected review and answer type, including both file-review
desktop sizes. Documentation-only delivery reruns ordinary gates and retains
exact Electron proof before fresh final independent acceptance review.
T-11 through T-14 remain ordered follow-ups.

## T-11 / Issue #126: shared Nova work rows (implemented and validated on review branch)

The earlier Item composition is now integrated on merged T-10. Inbox,
routine/proposal/occurrence lists, task summaries in both workspaces and Activity
share WorkRow while T-9 trace/status primitives and T-10 Confirmation retain
presentation and authority. Native list hierarchy, exact hooks/refs, controls,
read/unread decisions, paging and all recovery owners remain. Long text wraps
without clamping; unread uses a pale dot.

At `2884f71c8a7d`, frozen preparation and every ordinary gate pass, including
1,035 core/integration tests and 31 script passes/one Linux platform skip. The
6-case affected run and COMPLETE 248-case isolated Electron suite pass.
Twenty-six real baseline/candidate screenshot pairs cover thirteen states at both
desktop sizes, with identical test-only comparison source over merged T-10.
The late-detail focus regression is fixed with a detecting source diagnostic and
unchanged native assertion. Historical failed attempts are separate evidence.
See the [current source/provenance and actual checks](evidence/issue-126/README.md).
Documentation-only delivery retains exact Electron proof and reruns offline gates
before fresh independent acceptance Review. T-12 through T-14 remain in order.

The feature-README validation-status note from independent Review is corrected.
The Markdown-only correction nevertheless repeated complete frozen/offline and
248-case native verification because the files sit outside docs/. Product and
test source remain unchanged; the canonical evidence and PR record bind the result.


## T-12 shared desktop feature surfaces — Issue #134

The review branch composes Memories, capabilities/Skills, source/instruction
inspectors, MCP and existing Settings with Nova rows, form controls and Switch.
Memory authority receives ivory/pale-wisteria reading text, with original source
and authority copy. Old memory/MCP styles and SSR stubs are removed. Existing
native control, callback, read/write, recovery, list and focus ownership remains.
Working-tree types, theme checks and 17 affected SSR cases pass; exact-head native
acceptance is tracked in the [T-12 evidence record](evidence/t12-feature-surfaces/README.md).
No Engine/IPC/DTO, host, web or manifest/lockfile change. T-13 then T-14 remain.


T-12 actual frozen host verification at `cf3b80a16aec8a9da7f834a0b591456e2d2c3ae6` passes all ordinary gates
(1,035 core/integration; 31 scripts/one existing Linux skip), 7/7 affected journeys
and COMPLETE 250/250 isolated Electron, zero retries/skips/failures. Twenty-four
complete-run PNGs and four separately bound test-only MCP overview PNGs cover
fourteen states at both desktop sizes. Source/CLI/registry/graph/PNG hashes and
actual logs remain owner-local; final documentation-only delivery and independent
Review bind exact acceptance. The preceding working-tree note is historical;
current proof and platform limits are in the canonical T-12 record.


## T-13 persistent pin sorting and stylesheet retirement — Issue #136

Review-branch source adds dnd-kit pointer/keyboard handles and atomic private pin
reorder. Existing default order/read/set remain; only explicit manual ordering
selects confirmed Engine sequence. The necessary cross-layer scope correction is
recorded under the owner's standing all-changes/no-debt authorization. Full
membership/revision, uncertainty and source/IME lifetime guards preserve chat
identity and authority. Legacy style.css is deleted and its active rules assigned
to component/theme owners, with obsolete geometry merged and public hooks kept.
Working-tree full types, 1,039 core/integration and 33 host script tests pass.
Actual current-head frozen/native evidence and screenshots are in the
[T-13 record](evidence/t13-pin-sorting/README.md); independent acceptance and merge
remain gates. T-14 follows in order. Native platform certification remains open.


T-13 actual verification at `a720df61284a55d939eb69a9c99ab925a127005a` passes frozen ordinary gates,
1,039 core/integration, focused 9/9 and COMPLETE 252/252 isolated Electron, zero
failures/retries/skips. Ten native PNGs over five states at both desktop sizes
show confirmed order, keyboard focus/media, durable keyless reopen, filtered
slots and disconnected recovery. [Source-bound evidence](evidence/t13-pin-sorting/README.md)
retains exact logs, graph and image hashes owner-locally; final docs-only delivery
and fresh independent Review still bind acceptance. Earlier probe notes above
are historical. No native platform certification or performance claim is added.


## T-14 implemented-feature design coverage — Issue #138 (review branch)

T-13 merged as f70d600a901a6cebd3fa0b90ef98c607a635a6b6 after independent
A1–A5 acceptance; PR #137/Issue #136 are merged/closed and merge/tested trees match.
T-14 now inventories every mounted renderer feature with explicit demo gaps and
source links. Remaining shell/Find/configuration/repair/attention/custody controls
reuse installed Nova primitives and existing feature-page/inspector styles. Native
checkbox/grouping semantics, copy, focus, raw edits and authoritative controllers
remain. No protocol, runtime, OS or apps/web change. Working-tree full types and
1,039 core/integration tests pass; current-head complete native acceptance and
real images remain pending in the [T-14 record](evidence/t14-design-gap/README.md).
The original earlier STATUS sections are historical per-Issue snapshots; the
latest source-bound evidence records describe the current redesign.


T-14 actual frozen verification at `5eac63147256093079d38eb0df19887245cb6efb` passes all ordinary gates,
1,039 core/integration, 32 script passes/one existing Linux skip, affected 16/16 and
COMPLETE 252/252 isolated Electron, zero failures/retries/skips. Thirty-six actual
PNG captures cover eighteen added surface views at both desktop sizes; established
current-source Find/receipt/review captures supplement them. Generated controls
remain unchanged; the interaction audit preserves original attributes/callbacks
and the production graph remains 112 external names without duplicate versions.
The [canonical T-14 record](evidence/t14-design-gap/README.md) retains exact source,
reports and native-image provenance owner-locally. Final docs-only delivery and
fresh independent Review still bind acceptance; no platform certification claim.
