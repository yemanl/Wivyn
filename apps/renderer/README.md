# Wivyn desktop renderer

This React/strict TypeScript UI runs in the real Electron window at a secure app-local origin. It polls the narrow preload bridge, validates public DTOs, and renders model text as text. It never calls the legacy Engine HTTP service. `apps/web` remains the separate browser development diagnostic.

Merged PR #16 establishes the temporary MonoCode-inspired neutral workspace. It supersedes the previous Reading Workbench appearance; see [current scope](../../docs/DESIGN-PREVIEW.md). `main.tsx` holds the compact context bar (a real selected conversation and a compact create/select/rename/archive/restore sidebar) and anchored composer; `useConversation.ts` preserves snapshot/admission state; `Transcript.tsx` holds history and scroll following; `style.css` defines small light/dark system tokens. No framework, font, runtime or bridge dependency was added. Agent functionality and reliability take priority after a quick review; final UI/UX is deferred.

Accessible readiness, independent durable conversations, Enter to send, Shift+Enter newline, composition-safe keyboard handling (including keyCode 229), pending/answered/failed states and retained ambiguous submissions remain. A submit ACK never creates an assistant answer. Sending requires a configured connected Engine; keyless history remains readable. Unknown admission makes the original draft read-only until reconciliation or same-ID retry. The composer remains editable while disconnected for ordinary drafts. Completed provider failures do not offer an invented same-request regeneration feature.

The preserved Issue #17 behavior includes Wivyn / Info chrome, 12px status/help labels, a single neutral keyboard focus outline (Highlight in forced colors), and truthful local-history/provider transmission copy in Info. The textarea uses native CSS `field-sizing: content` supported by the pinned Electron Chromium: 53px initially, growing to `clamp(53px, 18dvh, 126px)` before internal scrolling. No React height effect or dependency is needed; the controlled draft and 4,000-character cap remain.

The transcript scrolls independently of the anchored editor. Durable content changes follow only when the reader was near the bottom; ordinary snapshot polls do not force-jump. Latest messages returns to the end. Text is rendered without raw HTML, wraps and remains selectable. Conversation ID is inspectable in a native details disclosure rather than permanently occupying the reading space.

Build with `pnpm build`; launch with `pnpm dev:desktop`; verify actual Electron behavior with `pnpm e2e:isolated` for unattended macOS agents (`pnpm e2e:desktop` inside Linux/Xvfb). DOM composition dispatch is not native Pinyin candidate proof. Long-history performance/virtualization, OS screen-reader testing, packaging and final visual approval remain follow-ups.

Issue #21 keeps drafts, retained ambiguous requests, cached snapshots and reading positions scoped by conversation UUID while the window is open. Poll results and submit errors check the current selected ID before updating visible state. Switching never aborts Engine work. Main persists selection separately; ordinary drafts are not persisted across quit. New archived messages are disabled; restore enables them. The title form uses a trimmed 1–100 character bound; no naming model call.

A validated journal-capacity rejection restores an editable unsent draft and explicitly disclaims saving across quit. Other uncertain submit failures retain the original in-window identity for reconciliation without promising persistence after a filesystem failure. Selection-preference warnings remain visible while history and navigation work.


The existing `memory/MemoryManager` is mounted from **Memories** in the context bar with a stable private preload client and verified conversation-keyed lifetime. Busy/uncertain writes lock navigation; idle selection changes remount attribution safely. Keyless CRUD, source/revisions, conflict/read reconciliation and plain-text rendering preserve the standalone component behavior. Actual Electron scenarios cover lifecycle/recall, compact geometry, keyboard/media and ambiguous writes; see [integration evidence](../../docs/evidence/issue-27/README.md). No memory state is saved to localStorage.


Issue #36 adds the compact automatic-memory switch and provider disclosure to the existing panel. Automatic/manual provenance and user/automatic authority are plain text; user editing preserves original source. The panel reloads records explicitly through Search / reload; background learning does not change chat response handling.


P1-004D mounts native `ActivityView` in the existing transcript and the **Skills & actions** panel from the context bar. `Capabilities.tsx` pins attachment identity before event reads, reduces real bounded frames and reattaches on gaps/disconnect. Final answers remain exclusively in the committed transcript. Skills toggles await Engine settings; periodic refresh cannot overwrite a newer mutation. `ActionReview` receives exact immutable previews; decision replies describe recorded approval and authoritative polling observes execution/application. Unknown replies never trigger automatic decision retries. Panel Back restores keyboard focus. [Real Electron evidence](../../docs/evidence/p1-004d/README.md) covers these paths.


## P1-005D execution integration

The existing React shell uses only the validated preload bridge. Skills & actions mounts local Skills, exact Action review, Web status/enable/revoke, McpManager and TaskCenter. Explicit startup configuration and restart install Web tools; the panel reports unavailable installation truthfully. Owner-selected MCP configs stay Engine-only; opening the panel never Connects.

Task drafts and immutable create UUID/request payloads survive panel/conversation switches in-window. Committed tasks/answers live in Engine storage; an unconfirmed create can lose its in-window retry identity on quit. Task Activity uses independent bounded streams and never replaces chat observation. Quitting Wivyn stops execution until reopen; cancellation cannot undo effects. Typography/layout/composer/IME behavior retain the existing shell. See [contracts](../../docs/CONTRACTS.md) and [integration evidence](../../docs/evidence/p1-005d/README.md).


## P1-006D mounted proactive flows

The context bar opens `ProactivePanel` with Inbox, Routines, Tasks and Settings. It composes the existing controlled RoutineEditor/Center, Inbox/ResidentControls and paged TaskHistory/Result UI. `TaskWorkspace` also replaces the old lifetime-list parent in Skills & actions. Summary pages retain cursors/filters, follow empty-page next, and fetch details/results on demand. Pending previews reload original immutable payloads after Renderer loss; revised pending/confirmed definitions use new proposal IDs and exact owner confirmation.

Manual task review captures current public capability selections, allowance and immutable task/request/retry-of IDs. Unknown replies retain original operation closures and reconcile authoritative state. Task Activity remains independent of chat. Result reference stages an untrusted quoted excerpt into the existing draft; it never sends automatically, and owner Send uses the existing journal/new request ID. Main platform status reports actual tray/notification availability separately from desired settings. Read/hide/approval actions stay explicit.

Use `pnpm e2e:isolated` on macOS. [Mounted Electron evidence](../../docs/evidence/p1-006d/README.md) is separate from static component checks and OS adapter simulations; native IME/screen-reader/OS permission certification remains deferred.


PR #72 review follow-up retains unknown manual admissions, but a validated
refusal plus authoritative `task_detail` not-found releases Cancel review while
keeping the draft for fresh permission review. Saved attention targets carry
both public conversation/task IDs into a direct detail read, including archived
or later-page work, independently of the selected chat. Selected detail precedes
the history list so the target is visible on navigation. Notification navigation
uses this same route after Renderer recreation. See [regressions](../../docs/evidence/p1-006d/review-72/README.md).
