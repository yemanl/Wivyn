# Desktop product architecture — Electron first

**Decision:** desktop-first, **Electron + React + strict TypeScript**, native desktop window with a Chromium-rendered UI. This is a real installable desktop product, **not a website or a browser tab**. **Pi Durable + Pi AI** remain the mandatory Agent runtime; SQLite remains engine-owned. The strategy is development speed and *repeatable Agent-operated real Electron E2E* first. Consider native UI migration later only if measured product costs justify it.

**Status:** the first runnable slice is merged in [PR #14](https://github.com/Yeman-sker/Wivyn/pull/14); it is not released. The temporary [MonoCode-inspired shell](DESIGN-PREVIEW.md) is merged via PR #16; Issue #21 adds the compact real conversation sidebar. Final visual redesign remains deferred. Current `apps/web` is a React/Vite *development-only* health diagnostic. The experimental GPUI work in [PR #10](https://github.com/Yeman-sker/Wivyn/pull/10) reported No-Go and is not the product renderer.

## Fixed stack

| Responsibility | Technology | Boundary |
| --- | --- | --- |
| Desktop container / system integration | **Electron main process**, TypeScript | Window, menu, file dialog, process lifecycle, permission controls |
| User interface | **React + TypeScript**, Vite | Only local bundled assets; DOM accessibility, text editing, long lists |
| Isolated bridge | Electron sandboxed **preload + contextBridge** | Exposes an explicitly allowlisted, validated `window.wivyn` API |
| Agent worker | **Node.js + TypeScript + Pi Durable / Pi AI** | Owns model/provider config, Harness, recoverable tasks |
| Data | **SQLite**, engine-owned | Durable turns, task/checkpoint state, unique engine ownership |
| Automated GUI E2E | **Playwright Electron automation** | Launch **real Electron**, drive windows, screenshot/trace, assert actual Pi Durable outcomes |
| Test model | Local deterministic fake OpenAI-compatible provider | **Real Pi Durable and SQLite**, no cloud token required in CI |

Electron's built-in `utilityProcess.fork` is the **preferred worker candidate** because it launches a Node-capable child with message ports and avoids an external system Node requirement. **Do not assume compatibility** with the pinned Pi Durable/Node SQLite implementation: SPIKE must prove it works in an actual Electron runtime, dev and packaged. If it does not, document and evaluate an explicitly packaged Node child while maintaining strict IPC; do not quietly move Pi Durable into the renderer.

## Product boundaries

- No external web site is required to open or use the application. The renderer is local, not a hosted multi-user website. HTTP loopback in the existing Engine can remain for dev/tests until desktop IPC parity and authentication decisions are proven.
- The renderer **must not** have Node integration or direct system, SQLite, provider credential, Pi Durable, shell or arbitrary filesystem access.
- Model output and transcript text are **untrusted**; render as text or sanitized Markdown only; never inject untrusted HTML or execute code.
- Main process validates both IPC origin/sender and the exact input schema. Only narrow operations such as `getHealth`, `getConversation`, `submitMessage`, `shutdown` may cross the bridge. No raw `ipcRenderer`, `send(channel,...)` or generic RPC is exposed.
- No renderer network route directly into local unauthenticated Engine/private SQLite. Prefer main-mediated authenticated message port/child boundary. The existing loopback HTTP service is a **development adapter**, not proof of an authenticated desktop IPC architecture.
- Use Electron `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, restrictive CSP, local-only content, disabled unauthorized navigation/popups, and deny permissions by default. Restrict browser-window creation and `shell.openExternal` to validated origins.
- Desktop main supervises exactly one Engine process per data directory, handles graceful close and startup failure. SIGKILL may leave a stale owner lock; never delete a lock without verified ownership.
- A model reply is **committed** only when observed in a durable snapshot. A successful submit/admission ACK is *not* the same as an assistant answer.
- On ambiguous send/IPC failure, preserve the original request ID and normalized text, reconcile against a real snapshot before retrying with **the same** ID. Never silently create a duplicate turn.
- Issue #21 adds genuine independent durable conversations and a compact sidebar on the temporary shell. P1-004D later adds real activity and approvals below; Issue #27 connects manual memory below. See [current status](STATUS.md).

## Agent-driven development contract

A frontend milestone is **not done** until a real Electron executable opens in an automated E2E environment and its behavior is exercised through Playwright. UI logic tested only in a browser or via mocked IPC does **not** satisfy this. Read [E2E protocol](E2E.md).

First E2E gate should work from a single documented command such as `pnpm e2e:desktop`, including build, controlled fake model/SQLite setup, native window launch, interaction, screenshot/trace and full child-process cleanup. Unattended macOS development uses `pnpm e2e:isolated`: OrbStack Docker runs the complete real Electron suite under Linux/Xvfb, without host GUI or clipboard access. Native macOS tests require explicit owner opt-in; Docker failures never trigger native fallback. Hosted Linux CI uses a display server via `xvfb-run` or an equivalent configured runner; native macOS platform verification remains a separate owner-controlled gate. `pnpm e2e:desktop` now builds and executes this path; see [E2E](E2E.md) for evidence and follow-ups.

## Test-first, then UI design

The merged first implementation slice was deliberately unstyled: one native window, a **real** composer and list, readiness, deterministic Pi Durable answer, restart/reopen and a working Playwright test. No rejected web/SaaS/gradient mockup. The Issue #15 preview now explores a reading workspace on that tested foundation; owner review precedes acceptance. Use a mature DOM component library if justified, but keep the visual system owned by Wivyn.

## Future renderer migration

Do not plan or promise a Rust/GPUI port on a date. Only reconsider if reproducible profiling on representative workloads demonstrates unacceptable combined memory, battery usage, startup time or text/list responsiveness, and the replacement can match **desktop E2E coverage**. Keep the Agent Engine protocol app-owned and tested so changing renderer does not require rewriting Pi Durable.

Product OS support beyond first macOS ARM64 + Linux CI smoke remains a user decision. Windows packaging and native OS dialogs/IME must be separately verified.

See [ADR-0006](DECISIONS/0006-electron-desktop-e2e.md), [E2E](E2E.md), [SECURITY](SECURITY.md), and actual [STATUS](STATUS.md).

## Verified worker choice in Issue #13

Electron 44.7.2 embeds Node 24.21.0. `utilityProcess.fork` successfully loads the existing Pi Durable 1.2.0 Engine as built ESM and opens engine-owned node:sqlite. Dev and E2E use the same local builds; no externally installed Node is required by the running desktop Engine. Full-app E2E demonstrates answer/reopen/idempotency and graceful Harness shutdown. This validates build output, not installer/ASAR/signing compatibility. Main/preload/renderer details and pending-journal recovery are documented in [host README](../apps/desktop/README.md).

## Conversation usage and upgrade

Use **New conversation** in the left sidebar; select any saved title, **Rename**, **Archive** or **Restore**. Archived history remains readable and work remains recoverable; restore to send new messages. No automatic title model calls. Keyless startup permits management/history but cannot submit or resume model work. Main restores the last selected UUID, including archived selections; otherwise it chooses the first unarchived/first real conversation. In-window drafts and reading positions stay with their conversation; ordinary drafts are not persisted on quit.

Opening an old data directory preserves the root UUID/ledger and bootstraps its session registry. The legacy pending journal is accepted without changing payloads; subsequent writes use the versioned per-conversation format. Back up private data before owner-controlled deployment; do not erase SQLite or journals to fix failed migration. Invalid metadata/journals and stale locks require investigation. See [contracts](CONTRACTS.md) and [migration evidence](evidence/issue-21/README.md).

If selection preferences are corrupt/unreadable, a visible warning accompanies the deterministic fallback. Navigation remains usable in-memory and the original preference file is preserved for owner repair. A full pending journal rejects new conversation submissions explicitly and keeps an editable unsaved draft; reconcile retained requests to free capacity. See [storage failure behavior](CONTRACTS.md#pr-22-review-fixes-concurrency-and-storage-failures).


## Manual memory management (P1-002D)

Open **Memories** in the context bar, then **New memory**. Choose one of four categories and global or project scope; project labels trim but stay case-sensitive. Save is a deliberate private operation and works with no configured model. The panel supports list/search/filter, provenance/times/revision, edit, confirmed active deletion and explicit conflict/latest-version recovery. Text renders as plain React text, never HTML or executable Markdown. **Back** restores focus to the entry button.

Switching conversations while the panel is idle remounts it with the verified selected UUID; the client remains stable for the mounted lifetime. Busy or unresolved writes disable sidebar navigation. Uncertain replies retain original in-window request identity for status checks/same-request retry; leaving/quitting can lose local drafts, as disclosed by the panel. Existing keyboard/IME guards, media styles and compact shell sizes remain. No design overhaul or new provider configuration exists.

The model can search/read relevant saved memory across genuine independent native conversations, with or without an authorized workspace. Retrieval may transmit selected records to the configured provider; no whole-store injection occurs. Automatic capture now follows the separate private background path below. Active deletion persists across restart but cannot erase historical transcripts/SQLite/WAL/backups/provider data. Any ever-memory database remains private-IPC-only forever under this phase's policy. See [contracts](CONTRACTS.md), [security](SECURITY.md), and [verification](evidence/issue-27/README.md).


## Automatic memory (P1-003D)

The existing Memory Manager includes a compact accessible **Automatic Memory: ON / OFF** switch, default ON. It explains that completed conversations can be analyzed using the configured model service, potentially making an additional provider request. OFF persists and blocks new automatic calls/writes; calls already sent cannot be undone. ON resumes only future eligible completions. No per-memory approval queue or model settings UI exists.

Automatic entries appear without clicking Save. Source shows automatic/manual, public conversation/request and Engine evidence hash; Maintained by distinguishes automation from user maintenance. Editing an automatic entry preserves source and changes authority to user, including category/scope edits. Delete suppresses its automatic identity across restart; explicit manual New memory/Save remains allowed. Use Search / reload to refresh an already-open panel after background changes. Manual CRUD and the policy switch remain usable keyless, while missing model configuration is disclosed.

Private v4 status/toggle IPC extends the existing narrow preload; renderer sandbox, CSP, sender/frame checks and Engine-only SQLite/provider access remain. The actual Electron suite exercises held extraction after a visible answer, independent recall, native task/SQLite records, full restarts, bilingual corrections, user editing, deletion replay and toggle behavior. See [evidence](evidence/p1-003d/README.md). Conservative grammar may miss facts or reject correction wording. OS IME/screen-reader certification, Windows, packaging and secure erasure remain outside this change.


## Skills, file approvals and live activity (P1-004D)

Set `WIVYN_SKILLS_DIRECTORY` to an explicit absolute stable local directory outside Engine data and outside the authorized workspace, before starting Electron. Place immediate `<skill-name>/SKILL.md` children there using the [supported subset](../apps/engine/src/skills/README.md). Open **Skills & actions** to inspect discovery and enable individual Skills. Enablement persists, defaults OFF and changes identity on file replacement. Provider disclosure is visible; instructions never grant permissions or execute scripts. Keyless startup supports discovery/settings/review without model work.

With `WIVYN_ALLOWED_WORKSPACE` configured, the real Agent can propose bounded text creation/full replacement. Open **Skills & actions** in that proposal's conversation; inspect exact before/after, full diff, workspace identity and expiry. Choose **Deny** or **Approve exact change**. Approval records consent; executing means durable intent exists; only applied confirms the durable application result. An unknown IPC reply refreshes Engine state. Uncertain means inspect the target manually, with no automatic retry. Switching conversations scopes displayed proposals; no write permission follows from read access or a Skill.

The existing transcript now includes **Agent activity** with provisional generation explicitly marked non-final and safe tool running/completed statuses. Final answers remain in the original committed transcript. Reload, switching, sequence gaps and restart reattach to native state; no historical token replay is promised. Observer changes never cancel work. The panel uses native controls, text escaping, keyboard focus/back restoration and existing light/dark/forced-color styles; no layout redesign. See [verification](evidence/p1-004d/README.md).
