# Actual implementation status

Base: merged `main` **59cff6d**, including [PR #20](https://github.com/Yeman-sker/Wivyn/pull/20). Issue #21 is an implementation candidate pending owner review. No release or production-security claim.

| Capability | State | Evidence |
| --- | --- | --- |
| Pinned runtime and tooling | Pi Durable / Pi AI / Chord 1.2.0; Node 22.22.3; pnpm 10.6.0 | Frozen lockfile, installed declarations/source, offline integration tests |
| Electron desktop | Electron 44.7.2 / Playwright 1.64.1; Engine utilityProcess with Node 24.21.0 | Actual window tests, process cleanup, [E2E](E2E.md) |
| Durable conversations | Issue #21 candidate: create, select, rename, archive/restore real ownerless native conversations | [Migration, isolation and recovery evidence](evidence/issue-21/README.md) |
| Existing-data upgrade | Preserves root public UUID, admissions v1, ordered requests, committed answers and pending work; registry bootstrap is idempotent | Historical `59cff6d` adapter generates real SQLite upgrade fixture; repeated keyless reopen |
| Request idempotency | Scoped to conversation; identical normalized retries converge; changed payload conflicts | A/B/C reused UUID, concurrent retry and restart tests |
| Independent recovery | All user conversations configured before scheduling; interrupted calls can replay; archive never aborts work | A held while B/C answer; archived A recovers after reopen |
| Desktop admission journal | Version 2, up to 64 unresolved conversations; legacy single payload accepted; only exact matching snapshot clears its entry; short mutations and per-conversation ACK queues | Atomic mode-0600 writes, corrupt/duplicate rejection, real-window ambiguous/restart scenarios |
| Selection / drafts | Main persists selected UUID separately; corrupt preferences warn/fall back without overwriting; in-window drafts and scroll positions belong to each conversation | Real-window switching and restart tests; ordinary drafts are not saved on quit |
| Read-only workspace tools | Merged PR #20; existing three tools apply to every authorized user conversation | Existing adversarial/replay suite plus new-conversation isolation and revocation tests |
| HTTP diagnostic | v1 root-only, unauthenticated; current or prior workspace binding prevents startup before recovery/listening | Existing native HTTP / process tests retained |
| Security boundary | Renderer sandbox, context isolation, strict sender/payload checks, CSP and private IPC | Existing Electron security assertions retained; [Security](SECURITY.md) |
| Long-term memory, write/shell tools, approval UI, streaming, installer | Not implemented | Separate Issues required |

## Verification and limits

Exact commands, local results, synthetic-only artifacts and hosted CI links are in [Issue #21 evidence](evidence/issue-21/README.md). Historical evidence remains in [Issue #13](evidence/issue-13/README.md), [Issue #18](evidence/issue-18/README.md), and [Issue #19](evidence/issue-19/README.md). The temporary MonoCode-inspired shell remains the UI baseline; this slice adds only a compact conversation sidebar.

Only the Engine writes SQLite. One Engine, one Harness, one database and one exclusive owner lock remain. Corrupt registries/journals fail closed; no store erasure, UUID replacement or automatic stale-lock removal. Graceful exit/reopen is tested; SIGKILL lock reclamation and power-loss durability are not claimed. SQLite WAL synchronous NORMAL is unchanged. Raw private runtime errors may remain in SQLite; public snapshots contain only committed text and fixed safe failures.

No latency/model-quality improvement is claimed. Lists and snapshots are full and unpaginated; no 1k/10k scalability result. Archive is reversible metadata, not deletion or revocation. New admissions to archived conversations are rejected; existing same-payload retries and pending recovery remain valid. Creation is atomic and idempotent by a caller-supplied public UUID; the renderer retains it through ambiguous replies while the window stays open.

Workspace grants remain database-wide and Engine-only. Removing a grant prevents new reads, not reuse of historical file content. Stable user-controlled trees are required; hostile parent-directory swaps are outside the portable policy. Windows, installer/signing, native IME and OS screen-reader certification remain unverified. No long-term memory, remote authentication, retention/export/delete UX or automatic worker restart is delivered.

PR #22 review follow-up adds independent progress while another ACK is pending, truthful journal-capacity rejection with editable unsaved drafts, and preserved corrupt selection preferences with visible fallback. Filesystem write uncertainty fails journal access closed until relaunch; no definite-unpersisted claim is made. Regression evidence is recorded in the Issue #21 evidence page.
