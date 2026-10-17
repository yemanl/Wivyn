# Issue #91: unread Inbox pages

Scope: one explicit Desktop checkbox backed by a strict private v10 read projection
over existing native Inbox rows/catalogs. The Engine predicate combines exact
hidden state and optional unread state. Read/hidden decisions remain durable;
filters remain ephemeral. No dependency, durable-format, scheduler, notification
policy, governance, workflow, Docker or trusted-harness change is included.

## Acceptance map

| Criterion | Connected implementation | Regression coverage authored |
| --- | --- | --- |
| A1: checkbox/default, authoritative unread/hidden membership and order | Controlled Inbox checkbox → ProactivePanel page controller → fixed preload/Main v10 → worker → native shared scanner | Contract filters; native all four pairs and exact IDs/order; mounted 34-completion, decision and hidden-view journeys |
| A2: saved history, at most 32 scanned positions, requested limit, explicit empty continuation | Shared native scanner stops at scan/return bounds; page status and Next reflect only this page | Native proxy counts actual InboxCatalog snapshot calls over 101 facts and a nonmatching 32-row prefix; Electron creates 34 real completed tasks, marks first 32 read, explicitly traverses empty first page |
| A3: signed bindings, safe rejection, legacy compatibility, marker-free reads | Distinct v2 store/filter cursor uses existing manifest key/signature and 15-minute expiry; legacy v1 decoder/scanner retained | Native tampered fields/signature, both filters, foreign store, expiry, cross-protocol, append/high-water/current flags, empty/no-marker and v1 traversal; contract strict versions/byte bounds |
| A4: explicit decisions, independent saved selection/result | Read path has no wake/decision/admission call; selection uses existing saved-ID reauthorization; confirmed decisions refresh page only | Connected native/message-port read/decision/reopen checks; mounted Mark read removes row but retains exact result/Find/reader/focus, hidden/unread restore, provider counters and journal comparisons |
| A5: filter/request/lifetime fences and retained Find | Page generation controller clears incompatible rows and fences success/failure/unmount; mutation invalidates prior reads before awaiting | Held filter A→B success/failure, delayed refresh failure, disposal, decision-refresh ordering, malformed rows, independent selection/result assertions; mounted same-result refresh/decision Find preservation |
| A6: distinct loading/unavailable/empty, explicit retries, disconnect and uncertain writes | Page state has nullable confirmed page plus status; same-view failure retains stale page; different-filter failure has no old rows; connection warning/disables preserve local Find | Controller failures/empty continuation/retry inputs; static presentation/busy/disconnected callbacks; Electron graceful Engine termination and unchanged absent-admission journal |
| A7: full keyless reopen retains IDs/decisions and resets filter | Existing native rows unchanged; panel-only booleans reset on remount | Native close/reopen; connected real task delivery/reopen; Electron fully stops app+Engine, reopens same data keyless, inspects visible/hidden subsets with unchanged provider count |
| A8: keyboard/focus/status/media/layout and chat/work preservation | Native labelled controls; polite page status; safe errors; guarded focusable filter/detail controls; separate chat/selection/mutation owners | Static controls/status/outside-filter tests; real Electron keyboard, themes, forced colors/reduced motion, 760×560/900×700, retained detail focus/reader, chat draft/Find/reader/title filter/pins, held native task continuation and same-ID admission recovery |
| A9: default discovery, actual Electron and exact-head verification/review | Existing contract/Engine/Inbox globs and Desktop `*.spec.ts` discover additions; shared fixture unchanged | Tests are authored but dependency-backed suites and mandatory full verification/review have not run in this coding environment. Acceptance is not demonstrated here. |

## Source map

- [Pure v10 contracts](../../../packages/contracts/src/inbox-filter.ts) and [contract regressions](../../../packages/contracts/src/inbox-filter.test.ts).
- [Native scanner](../../../apps/engine/src/inbox/service.ts), [cursor helper](../../../apps/engine/src/inbox/store.ts), [native tests](../../../apps/engine/src/inbox/inbox.test.ts).
- [Private read service](../../../apps/engine/src/inbox-filter-service.ts), [safe delegation/error tests](../../../apps/engine/src/inbox-filter-service.test.ts), [worker dispatch](../../../apps/engine/src/desktop-service.ts), [connected native/message-port regression](../../../apps/engine/src/proactive-integration.test.ts), [Main](../../../apps/desktop/src/main.ts), [preload](../../../apps/desktop/src/preload.ts).
- [Panel composition](../../../apps/renderer/src/ProactivePanel.tsx), [page controller](../../../apps/renderer/src/features/inbox/page-controller.ts), [async tests](../../../apps/renderer/src/features/inbox/page-controller.test.ts), [controlled Inbox](../../../apps/renderer/src/features/inbox/Inbox.tsx), [static regressions](../../../apps/renderer/src/features/inbox/Inbox.test.ts).
- [Six actual-Electron journeys](../../../tests/desktop/inbox-unread.spec.ts), plus the [existing boundary scenario's additive allowlist/sender assertion](../../../tests/desktop/desktop.spec.ts).

Native Inbox module tests use committed synthetic native source journals, real
Pi Durable/SQLite and synthetic peer adapters; they are distinguished from the
connected test's production task/delivery services. The new Desktop scenarios
produce actual native tasks through the existing private admission operation and
wait for real durable delivery. They do not insert Renderer rows or replace the
fixture, provider, Harness or database. Delayed/malformed replies are tested in
the focused page controller, without adding a test-host fault API.

## Local commands and results

Environment observed: isolated Linux task snapshot, Node **22.22.3**. `pnpm`,
`tsx`, `tsc`, installed `node_modules`, Electron and Docker are unavailable.
No network/dependency installation was attempted. There is no supplied validation
run or review for this new Issue in `LOOP-ISSUE.json` (`review` is null).

Executed:

- `node --test apps/renderer/src/conversation-filter.test.mjs apps/renderer/src/transcript-find.test.mjs`: **5 passed, 0 failed**. These are existing preservation checks, not execution of the new Inbox suites.
- `node --experimental-strip-types --check <file>`: passed for **19 changed `.ts` files** across contracts, Engine, transport, controller and tests. These checks parse TypeScript syntax only; they do not typecheck imports, execute tests or validate JSX.
- `node scripts/check-docs.mjs`: passed after documentation updates (**96 Markdown files / 592 local links**).

Unavailable here: frozen installation, `pnpm run docs`, `pnpm typecheck`,
`pnpm test`, `pnpm smoke`, `pnpm build`, `pnpm bundle-check`, the complete
`pnpm e2e:isolated` suite, and fresh independent review. No pass, screenshots,
traces, benchmark, full-suite result or exact-head acceptance is claimed for
those gates. The controller owns execution and SHA/diff-bound evidence under the
existing [verification rules](../../E2E.md#ci-and-artifacts).

## Compatibility and limitations

V7 `inbox_page` and v1 cursors retain hidden-only behavior; v10 uses a distinct
v2 cursor. Both paths share the scanner and existing native formats. New cursor
signatures cover store, filters, membership high-water, position and expiry.
All complete v10 wire envelopes obey 4,096-byte request / 4,000,000-byte reply
caps with existing safe proactive errors, exact argument counts, correlation,
kind, sender/top-frame/app-URL validation and no HTTP addition.

Pages freeze membership, not mutable flags. Later deliveries need a new traversal;
changed read/hidden state behind the current position may need refresh from the
beginning. Empty pages can have next, and neither an empty page nor the checkbox
reports a global unread count. No automatic read/approval, bulk action, filter
persistence, index, automatic scan, polling loop or model request is added.
Existing uncertain decisions stay captured and explicitly retried through their
original path. Linux checks do not certify native macOS IME/screen readers,
Windows, OS delivery, hostile filesystems, power-loss behavior or large-history
performance.
