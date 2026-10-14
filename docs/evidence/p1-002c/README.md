# Issue #26: standalone memory management UI

Implementation candidate for [Issue #26](https://github.com/Yeman-sker/Wivyn/issues/26), using the frozen structural contract in [Issue #23](https://github.com/Yeman-sker/Wivyn/issues/23). Base: merged `main` at `0438e29` (PR #22). Owner review requested; do not merge automatically.

**Not wired into Electron preload, no actual memory stored yet.** This slice delivers an unmounted React component, an injected-client state model and synthetic standalone tests. It does not claim real memory persistence or full Electron integration. [Issue #27](https://github.com/Yeman-sker/Wivyn/issues/27) owns private IPC, mounting, canonical DTO consolidation, real memory UI Electron E2E and shared status documentation.

## Delivered behavior and checks

| Acceptance criterion | Implementation / standalone verification |
| --- | --- |
| List, search, category and scope filters | Initial bounded list; explicit Search / reload; nonempty search uses the injected `search` with limit 10; global or exact user-entered project label; pure Unicode/CJK filtering tests |
| Manual create | Four categories; global/project scope; trimmed Unicode code-point validation (text 1–1,200, project label 1–80); UUID allocated once per new draft; only caller-supplied trusted conversation attribution |
| Edit | Loaded `expectedRevision`, text/category/scope patch only; source preserved by the client contract; tests verify unchanged provenance |
| Delete | Separate confirmation view; opening or cancelling never writes; success/observed absence removes active results; visible notice distinguishes active deletion from secure erasure |
| Conflict handling | Failed write reads current record; differing revision or missing record refreshes visible data while retaining the draft; explicit latest-version review required before another write |
| Ambiguous/disconnected writes | Original ID, revision and immutable payload retained; draft locks until read reconciliation or same-request retry; no optimistic saved claim; fixed public errors suppress raw client failures |
| Read failures and races | Previous results remain explicitly marked possibly stale; late reads cannot resurrect a confirmed deletion; latest reload wins |
| Accessible compact UI | Native labels, forms, selects and buttons; live status and alert regions; Escape/cancel; editor/confirmation focus and return focus; independently scrolling content; shell tokens; forced-colors and reduced-motion rules |
| Text/provenance safety | React text nodes only, including hostile HTML-like content and Chinese; category, project label, manual attribution, UTC timestamps and revision are visible |
| Provider disclosure | Retrieval by an online Agent may send selected memory text to the configured provider; no automatic capture; project labels confer no workspace authorization |

No UI framework, dependency, router, runtime client fallback, model API, provider call, SQLite access, Pi Durable access or renderer Node capability is added. Only new `apps/renderer/src/memory/` files and this scoped evidence page change. Shared entry points, Engine, contracts, existing styles, package scripts and shared docs are untouched, as required by the frozen parallel-track boundary.

## Integration handoff

Import `MemoryManager` from `apps/renderer/src/memory/MemoryManager.tsx`. The component imports its scoped stylesheet. Provide `client: MemoryWritePort` and `onBack: () => void`; optionally provide `selectedConversationId` **only after the integrator binds it to a registered user conversation**. Omit that prop to create manual entries with no source conversation. There is no inferred provenance or provider dependency.

Keep the client and selected attribution stable for a mounted panel. They are captured once so changing conversation selection cannot silently redirect an unresolved write or change its provenance. An intentional remount starts a new panel lifetime. Do not remount during an unresolved operation. Drafts/request identity are retained only in that mounted instance, not across quit. Back and cancel are disabled while a write is in flight/unresolved; status checks and same-request retries remain available after a failure. Escape cancels a normal editor/confirmation before returning to the parent. The parent supplies normal close/back navigation and owns mounting.

Place the panel in the shell's existing content area with a bounded height and `min-height: 0`; its header stays visible and its body scrolls. It changes no shell proportions. CSS reuses existing light/dark variables and overrides the shell's generic textarea rules only inside this panel. It adds no animation. Layout is intended for the existing 760×560 and 900×700 desktop sizes; **this unmounted slice has no actual memory-panel window-size, keyboard/focus, native IME or screen-reader certification**. SSR verifies native labelled control structure, escaped content, metadata, confirmation, conflicts and uncertain-write rendering. Focus/keyboard and media behavior must be exercised on the mounted component in #27.

The local client types mirror #23 exactly. #27 must replace/consolidate them with canonical domain/transport DTOs and enforce sender, payload and reply validation in the private bridge. Public errors are deliberately treated conservatively because #23 freezes method shapes without defining an error-code union. Write failures trigger `get(id)`; matching reads report that the *current stored memory matches the draft*, rather than claiming that a particular failed request committed. A missing record after an uncertain create remains uncertain, since a timed-out write could still finish. Retries keep the original UUID and full payload. Updates/removals use the original revision, so a delayed retry cannot silently overwrite a newer edit. No general data-availability or persistence claim is made by the UI itself.

Search semantics belong to the injected Engine client. The local substring filter is used only when placing a newly confirmed record into currently displayed results; Search / reload obtains authoritative bounded results. No ranking/quality or performance claim. Loading a newer conflict version deliberately discards the local draft only after the explicit button action. The test-only `TestClient` is an in-memory synthetic fixture imported only by tests; it is never instantiated as a runtime fallback.

## Reproduce and local results

Environment: macOS ARM64; Node 22.22.3; pnpm 10.6.0; Electron 44.7.2; Playwright 1.64.1. Tests use synthetic content and the existing deterministic offline provider fixture only. No private memories, prompts, tokens, database files, traces or screenshots are committed.

| Gate | Command | Result |
| --- | --- | --- |
| Frozen install | `pnpm install --frozen-lockfile --offline` | Passed in isolated worktree |
| Standalone component/state | `pnpm exec tsx --conditions=development --test apps/renderer/src/memory/*.test.ts` | 25 passed, 0 failed |
| Full typecheck | `pnpm typecheck` | Passed in isolated worktree |
| Existing unit/integration/lifecycle | `pnpm test` | 28 TypeScript tests + 3 lifecycle tests passed |
| API smoke | `pnpm smoke` | Passed |
| Build | `pnpm e2e:desktop` build phase | Passed for all packages and separate E2E host |
| Existing bundle boundary | `pnpm bundle-check` | Passed |
| Standalone browser compile | `pnpm exec esbuild apps/renderer/src/memory/MemoryManager.tsx --bundle --format=esm --platform=browser --jsx=automatic --external:react --external:react/* --outfile=/tmp/wivyn-26-standalone.js` | JS and scoped CSS compile; needed because the production entry point intentionally does not import this component |
| Actual Electron baseline | `pnpm e2e:desktop` | 21 passed, 0 failed, 0 retries (1.2m); existing suite, not memory UI E2E |
| Docs | `node scripts/check-docs.mjs` | Passed: 41 Markdown files, 159 local links |

The SSR test registers a Node loader for the component's CSS import only; production still imports the real stylesheet. The standalone nested tests are not picked up by root `pnpm test`. #27 must add them to the default test/CI gate without dropping the explicit standalone checks before integration.

An initial shared-checkout typecheck encountered untracked sibling Engine work; no sibling files were changed. The authoritative checks above ran in a separate clean worktree from `0438e29`, containing only Track C's new files. An initial isolated Electron attempt stalled downloading the pinned binary and was stopped; the completed baseline uses the already-installed **same pinned version** via an untracked `node_modules/electron/dist` symlink and copied `path.txt`. No source, assertion, timeout or retry policy was changed for this local installation workaround. Fresh CI should install the pinned binary normally as described in [E2E](../../E2E.md).

## Remaining acceptance for #27

Mount this component through validated private desktop IPC and the real native Session memory store; consolidate structural DTOs; enforce HTTP history privacy; test manual create in A and recall in B, edit/conflict/delete/restart, offline management, active deletion after reopen, actual focus/keyboard/media/size behavior, isolation and provider disclosure in real Electron. Add the nested tests to default CI and record hosted Linux Electron evidence. Shared STATUS remains truthful: memory is not shipped by this standalone slice.
