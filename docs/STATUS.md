# Actual implementation status

Base: merged `main` **ac5cd83**, including PR #22 and memory module PRs #28/#29/#30. Issue #27 integrates those modules on this review branch. No release or production-security claim.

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
| Write/shell tools, approval UI, streaming, installer | Not implemented | Separate Issues required |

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
HTML/JSON reports. Native macOS command and direct Playwright config reject
unapproved GUI runs; Linux CI remains unchanged. See [protocol](E2E.md) and
[exact verification/limits](evidence/issue-41/README.md). This infrastructure does
not certify native macOS IME/accessibility, platform integration or packaging.

Multi-agent verification passed two and three overlapping full baseline suites
from separate worktrees (27/27 each, exit 0). A deliberate failure returned
exit 1 and cleaned up while its peer remained running and subsequently passed.
Measurements and practical resource limits are recorded in the
[concurrent execution evidence](evidence/issue-41/concurrency.md). Regression
coverage invokes two runner processes against a barrier-controlled fake Docker
CLI, from separate worktrees and from one shared worktree, and checks unique
names/tags/artifacts, failure propagation and cleanup while the peer remains
active. The existing container architecture is unchanged; actual Docker results
are distinguished from these command-level regressions in the evidence.
