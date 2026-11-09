# Roadmap and implementation order

> **Outdated.** [ADR-0019](../DECISIONS/0019-native-core.md) replaces this plan: groundwork on the core, a native macOS spike, then the switch. Live tasks are in Linear.

**Status: planning, not implementation evidence.** Product owner selected **Electron + React + Playwright E2E** as the desktop-first development strategy on 2026-10-14. Pi Durable/Node TypeScript/SQLite remain the Agent core. Track live tasks in [Linear](https://linear.app/yeman).

## Current: M4.5 Trellis — everything is a plugin

On 2026-11-07 the owner paused M5 because every new UI-facing feature needed bespoke wiring in six places and the codebase carried frozen v1 subsystems. M4.5 (WIVYN-75–80) deletes the legacy code (done in WIVYN-75), records the plugin host in an ADR, routes Vine RPC through one generic channel, turns Heartwood into Trellis plus Vines, lets Vines contribute Pergola views and settings, and documents writing a Vine. M5 and M6 then build memory and the coding loop as Vines.

## Next: v3 — memory first, then the coding loop (WIVYN-56)

M4 is accepted. The [v3 plan](https://linear.app/yeman/document/v3-调研与开发计划-f4625e1ab3f4) compares OpenClaw, Hermes Agent, Grok Bot, Codex and Claude Code. They share the v2 shape (one long-lived process, a real computer, file context, Skills, plugins); Wivyn's gaps are features, not architecture. The owner set the next stage on 2026-11-05: memory and the coding loop, memory first, because only built memory lets the two reinforce each other. Issues live in Linear milestones *M5* and *M6*.

1. **M5 Hiraeth 2** (WIVYN-57–66, 81): a coding evaluation from past Wivyn issues first (done, WIVYN-57). Then [ADR-0018](../DECISIONS/0018-hiraeth-memory.md): memory as files (`USER.md`, `MEMORY.md`, project memory, daily notes), kept by two Vines. `hiraeth` injects them and indexes them with FTS5 for `memory_search`/`session_search`; `vesper` writes notes before compaction, consolidates daily and drafts Skills. A generic switch turns any Vine off (WIVYN-81), and the Hiraeth page is Pergola's first Vine page. Acceptance: a week of real use, and memory on is no worse than off on the coding evaluation.
2. **M6 coding loop** (WIVYN-67–74): todos, sub-agents, rewind on the WIVYN-43 turn baseline, plan-first turns, a review-and-commit panel, background processes, `@file`/image/slash input. Acceptance: Wivyn ships a real multi-file Wivyn issue with them, and the coding eval improves on M5.

Later, unscheduled: proactive work (a new ADR for a cron Vine, `HEARTBEAT.md`, resident mode; the old Inbox and Routines were deleted in WIVYN-75) and reach (a Telegram channel Vine, MCP connector presets, a browser Vine). Invariants are unchanged: Pi Durable only, no permission layer, files as the source of truth.

## Done: M4 v2 kernel — Wivyn can do real work

Direction set by [ADR-0014](../DECISIONS/0014-v2-architecture.md); issues live in Linear milestone *M4 v2 内核：能干活*. Acceptance: Wivyn completes a real coding issue end to end in a real repository.

1. Governance and focus: ADR-0014, frozen extensions hidden from the UI.
2. `computer` core: `CodingTools` in every conversation, a fresh data directory; `context` core: `~/.wivyn` identity files and project instructions.
3. Project directory per conversation; model configuration in Settings; first conversation on a fresh install.
4. Transcript Markdown and tool-call display; streamed answers.
5. `evolve` (agent-written extensions, hot reload), Skills as files, Web and MCP as plugins, removal of superseded modules.

**Next stage (now M5 above): memory** as the core of a personal agent — daily experience from conversations and coding sessions, consolidated into knowledge of the owner, brought into every turn, correctable by the owner.

Inbox, Routines, background tasks, Run now and resident mode were frozen in M4 and deleted in WIVYN-75. Everything below is history.

## Completed foundation

- **P0-001**: pinned TypeScript monorepo, Engine HTTP and React development diagnostic (merged [PR #2](https://github.com/Yeman-sker/Wivyn/pull/2)).
- **P0-002**: true Pi Durable Engine, durable admission, SQLite, request ID deduplication and restart recovery (merged [PR #4](https://github.com/Yeman-sker/Wivyn/pull/4)).
- **Desktop foundation:** Electron + React, isolated Engine, six real-window Playwright scenarios and hosted Linux CI (merged [PR #14](https://github.com/Yeman-sker/Wivyn/pull/14), Issue #13).
- **Experiment (not adopted):** GPUI/Rust [Draft PR #10](https://github.com/Yeman-sker/Wivyn/pull/10) established native window + typed IPC but delivered No-Go for Chinese IME, accessibility and 10k scrolling; results are retained as research, **not merged product code**.

## Active delivery sequence

1. **Electron Desktop + Playwright E2E foundation (Issue #13 merged in PR #14).** One real Electron window, local renderer, safe preload/Engine process boundary, actual Pi Durable+SQLite backed deterministic model response, quit/restart persistence and stable requestId retry. One command runs Playwright against Electron in hosted CI. **Do not substitute browser-only tests.** See DESKTOP, E2E, and [ADR-0006](../DECISIONS/0006-electron-desktop-e2e.md).
2. **Temporary desktop shell, then Agent tools.** [Issue #18](https://github.com/Yeman-sker/Wivyn/issues/18) is complete via merged PR #16 and establishes the temporary MonoCode-inspired Electron baseline. No further UI/UX design in this stage. [Issue #19](https://github.com/Yeman-sker/Wivyn/issues/19) is merged via PR #20: Pi Durable read-only tools, directory authorization and recovery. Merged [Issue #21](https://github.com/Yeman-sker/Wivyn/issues/21) delivers durable independent conversations, legacy migration and private desktop admission recovery; see merged evidence. On 2026-10-21 the owner started the full desktop UI/UX redesign against the [redesign baseline](../design/README.md); it runs as ordered owner-queued tasks, one mergeable slice at a time, without weakening capability or reliability gates.
3. **Desktop lifecycle and distribution.** Bundle and install Electron plus Engine without requiring system Node or a dev server; OS-specific signing/notarization, updater, menus/tray/shortcuts by separate Issues.
4. **Streaming and status delivery.** Define an app-owned cursor/reconcile protocol before adding token stream or tool cards; preserve Pi Durable restart semantics.
5. **Restricted tools and explicit approvals.** Build on Issue #19 read-only grants; separately design per-action approval records, deny-by-default side-effect execution, cancellation/recovery and OS-level filesystem isolation before writable or hostile-workspace tools. No uncontrolled side effects.
6. **Editable preference memory, evaluations, periodic tasks.** Each gets an independently verifiable task, provenance and deletion/recovery gates.

## Guardrails

- E2E tests operate the **actual Electron desktop**, run offline and archive screenshots/traces on failure.
- No model key or private transcript in renderer assets or CI artifacts.
- No false completion: HTTP 202 / IPC admission is not an answer.
- A lost acknowledgment preserves original `requestId` and message; reconcile before retry.
- No user-facing multi-session, tools, memory, streaming or package release claim without real code and E2E evidence.
- **Performance-first later:** profile total process-tree RAM, idle CPU and long-chat responsiveness on real hardware. Revisit native UI only when measured cost outweighs E2E/migration risks; Pi Durable stays.

See [STATUS](STATUS-LOG.md) for implemented capabilities and [WORKFLOW](../WORKFLOW.md) for how Codex PRs are reviewed.

## P1-002 and P1-003

The multi-conversation baseline is merged PR #22. Memory modules #28 (Session store), #30 (native read-only extension) and #29 (standalone UI) are merged prerequisites. Issue #27 integrates them through private v3 IPC and the existing Electron shell, with real native cross-conversation recall/restart/edit/delete and sticky HTTP privacy tests. See [actual integration status](STATUS-LOG.md) and evidence. Issue #27 is merged via PR #31; parent #23 is closed.

P1-003 follows frozen mode B in [Issue #32](https://github.com/Yeman-sker/Wivyn/issues/32): default-on disclosed, switchable automatic persistence without per-memory approval. Reviewed modules #38/#39/#37 are merged; Issue #36 connects them to Engine/Desktop and real Electron acceptance. Model writes, embeddings/vector search, cloud sync, personality, writable workspace tools and framework replacements are outside P1-002D. Deletion is active recall removal, not forensic erasure.

P1-003D preserves Pi Durable background Tasks and the existing Session store, private transport, authority and suppression; see integration evidence. Integration is merged via PR #40; umbrella #32 is closed. Indexed large-history admission lookup, receipt/history retention, richer evidence/correction grammar and semantic evaluation require follow-up scope; none justifies adding vectors, a second runtime/database, full-history ingestion or automatic releases in this integration.

## P1-004 capability integration (merged PR #51)

Reviewed prerequisites Skills #48 (`407fa3e`), Activity #49 (`0c9a267`) and Actions #50 (`43ff8ec`) are merged. Issue #47 integrates them from latest main under frozen parent #43: native Skills access/settings, exact owner-approved text actions and bounded private Activity with snapshot resync. Evidence distinguishes observed integration behavior from remaining work. Issue #47 and parent #43 are closed after merged PR #51; no automatic merge/release.

Follow-ups require separate Issues: safe retention/archival beyond 128 action records and 32 enabled Skill identities, broader supported Skill metadata/resources, OS-enforced filesystem race protection, historical activity storage/replay if needed, pagination/large-history measurement, Windows, packaged/signing release and native macOS accessibility/IME certification. No Gateway, Cron, marketplace, shell, computer control, autonomous Skill authoring, delegation or personality scope is added.

## P1-005 execution expansion

Reviewed Stage 0 #59, Web #57, MCP #60 and Tasks #58 are merged. Merged PR #61 (Issue #56) integrates their production Engine/private Electron paths; integration evidence records delivery and checks. Parent #52 is closed; no self-merge/release.

Deferred work remains separately scoped: remote/OAuth MCP, broader write-capable servers, OS sandbox/process isolation, task retention beyond 64 lifetime records/four active slots, explicit cost/token budgets, automated attention resolution, always-on Gateway/Cron/Heartbeat, browser/computer use, shell, delegation, full UI redesign, installer/signing and native platform certification. The current task ceiling supports up to 64 permission identities; larger MCP allowlists require a separate task selection/retention design rather than silently expanding authority.

