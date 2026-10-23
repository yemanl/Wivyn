# Implementation status

What is actually implemented on this branch. Code and tests are the proof; this page summarizes them.
Per-Issue history and evidence records are in git history before ADR-0010.

| Capability | State | Evidence |
| --- | --- | --- |
| Pinned runtime and tooling | Pi Durable / Pi AI / Chord 1.2.0; Node 22.22.3; pnpm 10.6.0 | Frozen lockfile, installed declarations/source, offline integration tests |
| Electron desktop | Electron 44.7.2 / Playwright 1.64.1; Engine utilityProcess with Node 24.21.0 | Actual window tests, process cleanup, [E2E](E2E.md) |
| Durable conversations | Merged PR #22: create, select, rename, archive/restore real ownerless native conversations | Migration, isolation and recovery evidence |
| Existing-data upgrade | Preserves root public UUID, admissions v1, ordered requests, committed answers and pending work; registry bootstrap is idempotent | Historical `59cff6d` adapter generates real SQLite upgrade fixture; repeated keyless reopen |
| Request idempotency | Scoped to conversation; identical normalized retries converge; changed payload conflicts | A/B/C reused UUID, concurrent retry and restart tests |
| Independent recovery | All user conversations configured before scheduling; interrupted calls can replay; archive never aborts work | A held while B/C answer; archived A recovers after reopen |
| Desktop admission journal | Version 2, up to 64 unresolved conversations; legacy single payload accepted; only exact matching snapshot clears its entry; short mutations and per-conversation ACK queues | Atomic mode-0600 writes, corrupt/duplicate rejection, real-window ambiguous/restart scenarios |
| Selected-conversation Find | Issue #75 selected saved-history Find; 59/59 isolated Electron tests and required gates passed at 54647f8 (supplied controller evidence) | Scope, local checks and acceptance map |
| Selection / drafts | Main persists selected UUID separately; corrupt preferences warn/fall back without overwriting; in-window drafts and scroll positions belong to each conversation | Real-window switching and restart tests; ordinary drafts are not saved on quit |
| Read-only workspace tools | Merged PR #20; existing three tools apply to every authorized user conversation | Existing adversarial/replay suite plus new-conversation isolation and revocation tests |
| HTTP diagnostic | v1 root-only, unauthenticated; current/prior workspace binding or sticky memory history prevents startup before recovery/listening; dynamic supplied-Agent checks | Existing native HTTP / process tests retained |
| Security boundary | Renderer sandbox, context isolation, strict sender/payload checks, CSP and private IPC | Existing Electron security assertions retained; [Security](SECURITY.md) |
| Manual long-term memory | Issue #27 integration: Session store, native read tools, private CRUD and existing management UI | Integration evidence |
| Approved text actions | Private exact-preview create/replace; durable intent and startup reconciliation | P1-004D evidence |
| Local Skills | Explicit Engine directory, default-disabled discovery, persistent enablement, native list/read | P1-004D evidence |
| Agent activity | Native watch projection over bounded private v5 mailboxes, snapshot reattachment | P1-004D evidence |
| Proactive plans, budgets and Inbox | P1-006D production entrypoints on this review branch; exact owner confirmation, paged task/result history, default-off resident/notifications | Connected and Electron evidence |
| Shell, installer, release | Not implemented | Separate Issues required |

## Desktop UI

The previous renderer was deleted on 2026-10-23 and is being rewritten from an empty package ([ADR-0011](DECISIONS/0011-frontend-v2.md)). **The desktop window currently shows the app shell only**, laid out like Linear: a title strip with the traffic lights and a fixed sidebar toggle; an inset sidebar (the Wivyn wordmark with New conversation, Inbox, Memories; collapsible groups for Pinned (drag or 上移/下移 to reorder, up to 32, a lost reply is checked against the Engine before a retry is offered), Conversations (newest first) and Archived (folded by default); each row has a menu to pin, reorder, archive or restore; Settings) that hides with ⌘B, remembers its state and peeks over the page on hover while hidden; and the main card. The Engine status stays out of sight unless the Engine is disconnected, which shows one quiet line in the title strip and makes the window read-only. New conversation and selecting a conversation work; the conversation, Inbox, Memories and Settings pages are empty until they are rebuilt. The Engine and its data are unaffected.
- **Foundation:** brand tokens, Motion and Sonner providers, the typed bridge accessor and a dependency guard for the [stack](design/README.md#stack-one-library-per-job).
- **Design preview:** `apps/renderer/preview/` renders the UI in a browser with contract-validated sample data.
- **Conversation filter:** literal title matching across pinned, recent and archived groups, with case and surrounding whitespace ignored. Matching groups open during filtering, and clearing restores their folded state. A hidden current conversation stays selected with a notice. New conversation clears the filter. Pin reordering is disabled during filtering.
- **Inbox unread badge:** polls the existing filtered Inbox read every five seconds after a reply, follows continuation pages, hides zero and displays `99+` after observing 100 unread items. Loading and failure have distinct unknown states. Opening Inbox does not mark anything read.

## Verification

The scope is set by [ADR-0010](DECISIONS/0010-lean-verification.md).
- `pnpm test` runs the Engine, contract, desktop-main and script tests: durable data, safety policies, IPC validation and the native-E2E guard.
- `pnpm e2e:isolated` runs the [desktop smoke suite](E2E.md), currently the security boundary only.

## Limits

Only the Engine writes SQLite. One Engine, one Harness, one database and one exclusive owner lock remain. Corrupt registries/journals fail closed; no store erasure, UUID replacement or automatic stale-lock removal. Graceful exit/reopen is tested; SIGKILL lock reclamation and power-loss durability are not claimed. SQLite WAL synchronous NORMAL is unchanged. Raw private runtime errors may remain in SQLite; public snapshots contain only committed text and fixed safe failures.
No latency/model-quality improvement is claimed. Ordinary conversation lists and chat snapshots are full and unpaginated; proactive/task/Inbox history uses bounded signed pages; no 1k/10k scalability result. Archive is reversible metadata, not deletion or revocation. New admissions to archived conversations are rejected; existing same-payload retries and pending recovery remain valid. Creation is atomic and idempotent by a caller-supplied public UUID; the renderer retains it through ambiguous replies while the window stays open.
Workspace grants remain database-wide and Engine-only. Removing a grant prevents new reads, not reuse of historical file content. Stable user-controlled trees are required; hostile parent-directory swaps are outside the portable policy. Windows, installer/signing, native IME and OS screen-reader certification remain unverified. Remote authentication, complete retention/export/secure-erasure UX and automatic worker restart remain deferred.
