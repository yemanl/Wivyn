# Issue #25 — standalone native memory extension evidence

This slice implements only `createMemoryExtension(reader)` and its tests. It is **not connected to the application** and does not make memory a shipped Desktop feature. [Issue #27](https://github.com/Yeman-sker/Wivyn/issues/27) owns installation, private transport restrictions, domain consolidation, IPC/UI wiring, default nested-test discovery and integrated Electron proof. [Issue #23](https://github.com/Yeman-sker/Wivyn/issues/23) is the frozen contract; [Issue #25](https://github.com/Yeman-sker/Wivyn/issues/25) is this slice's acceptance scope.

Branch base: merged `main` **0438e29**, PR #22. Only B-owned extension files and this evidence page change. No dependency on the unmerged store implementation, database sidecar, app entry-point edit, shared contract edit or new dependency. Shared STATUS/architecture/roadmap docs deliberately remain untouched under #23's exclusive ownership rule.

## Implementation and installed API verification

- Native `defineExtension({ name: 'wivyn.memory', tools, sections })`, `defineTool`, `section`, TypeBox `Type.Object`, explicit `callers: ['model']` and `replay: 'safe'` use installed Pi Durable / Pi AI / Chord **1.2.0**.
- Verified the installed Durable `dist/harness/define.d.ts`, `types.d.ts`, `tool.js`, README and Pi AI `dist/utils/validation.js`. Installed 1.2.0 is authoritative; upstream documentation is supplementary.
- The factory accepts the complete structural `MemoryReadPort` from #23, including `list`, but invokes only `search` and `get`. Local exported domain shapes are temporary mirrors for independent development; the integrator must consolidate against A's canonical domain.
- Search takes query, optional exact scope/category, and optional integer limit (default 10). Read takes one public UUID. Strict validation runs in native `prepareArguments` before Pi AI's coercion and argument-echoing validation, and again at execution. Invalid preparation throws only the fixed `invalid_request` message.
- Reader records are validated and projected to public ID/category/scope/text/manual source/timestamps/revision. Unknown record/source fields are stripped. Wrong read IDs, duplicate search IDs, malformed records and out-of-filter results fail closed. Search ranking/matching remains the reader's responsibility.
- Success and extension-owned errors are JSON text marked `untrusted: true`. The static prompt section instructs relevant search, fallible reference-data treatment, public ID/manual-source citation, respect for newer/conflicting user requests, and no claims without successful results. It never reads or injects stored memories.
- No writable memory tools, hooks, tasks, filesystem/network capabilities, background extraction or listing of the entire store are registered.

| Per-call bound | Behavior |
| --- | --- |
| Query | 1–200 Unicode code points, rejects blank text |
| Project label | 1–80 Unicode code points, rejects blank text; no filesystem meaning |
| Search result count | At most requested limit, 1–10; excess fails rather than silently returning a partial answer |
| Memory text | 1–1,200 Unicode code points; malformed/oversize records fail |
| Serialized model output | At most 48,000 UTF-8 bytes, with a matching native output limit; excessive escaped JSON fails |
| Reader wait | Two-second timeout and Chord AbortSignal cancellation, with listener/timer cleanup and handled late rejection |
| Errors | `invalid_request`, `memory_not_found`, `memory_unavailable`, `limit_exceeded`, `cancelled`; native unavailable/interrupted diagnostics also apply |

The timer bounds asynchronous waiting. The frozen reader interface has no cancellation parameter: a timed-out reader may finish later, and JavaScript cannot preempt a synchronously blocked event loop. The injected reader must remain a trusted, bounded, read-only Engine implementation. No hard I/O termination or per-conversation aggregate token/cost bound is claimed.

## Real native execution and recovery

`apps/engine/src/memory/extension.test.ts` uses a real Harness and node:sqlite storage with the existing pinned provider adapter pointed at a deterministic local OpenAI-compatible SSE fixture. Only the injected reader is an in-memory fake. No mock Agent loop or replacement ToolTask is used.

Twelve tests pass:

1. Root Conversation A and independently created ownerless Conversation B execute native search/read calls through the same reader. Project/global filters, CJK text, provenance and hostile stored text remain structured tool data. Provider user-message histories remain separate. SQLite confirms six terminal `pi.tool` tasks.
2. Native ToolTask rejects malformed/blank/oversize queries, invalid scopes/categories, extra fields, missing/non-UUID IDs, coercible numeric values, and fabricated write/shell/file tools without reader calls or raw argument echo.
3. Native calls return fixed missing-record/storage errors; exact 200-code-point queries and 80-code-point project labels with astral Unicode remain valid.
4. Conversation `modelTools: []` prevents fabricated calls even when the extension is installed.
5. Six recovery cases cover both tools with updated data, deleted data, or the extension absent after reopen. A test-only `afterTool` hook interrupts genuine execution before result settlement. Current readers rerun safe reads; removed implementations cannot execute. A subsequent reopen reuses committed results without another read/provider request.
6. Direct execution checks record validation/projection, absent reader, safe errors, count/JSON-byte bounds, 1,200 astral-character text, and cancellation/timeout including late rejection.

Replay-safe does **not** mean historical snapshot consistency. An interrupted, uncommitted read can observe edited or deleted memory. Already committed tool data remains in native conversation history and can be reused after deletion; deletion of active memory is not forensic erasure of historical transcripts/SQLite.

## Reproduction and local results

Environment: macOS ARM64, Node **22.22.3**, pnpm **10.6.0**, Electron **44.7.2**, Playwright **1.64.1**. All provider traffic is loopback with synthetic data and a fake key. Expected experimental node:sqlite warnings and existing Rollup annotation warnings are not test failures.

Run from the repository root:

```sh
pnpm install --frozen-lockfile --offline
pnpm typecheck
pnpm exec tsx --conditions=development --test apps/engine/src/memory/extension.test.ts
pnpm test
pnpm smoke
pnpm build
pnpm bundle-check
node scripts/check-docs.mjs
pnpm --filter @wivyn/desktop build:e2e
pnpm exec playwright test -c tests/desktop/playwright.config.ts
```

| Check | Local result |
| --- | --- |
| Frozen offline install | Passed; lockfile unchanged |
| Full typecheck | Passed, including nested extension/tests and Desktop test types |
| Explicit nested extension tests | 12 passed, zero skipped |
| Existing baseline tests | 28 contract/Engine tests + 3 lifecycle tests passed |
| HTTP smoke | Passed |
| Workspace production build | Passed; extension remains intentionally uninstalled |
| Frontend/production-host bundle checks | Passed |
| Documentation checker | Passed |
| Actual Electron baseline | 21 passed, zero retries, approximately 1.3 minutes |

The fresh worktree initially lacked Electron's binary, causing timed attempts to enter a download; the successful run reused the existing local pinned 44.7.2 binary via an untracked node_modules symlink. Initial foreground attempts were interrupted by the command timeout; the complete run above exited 0. Local ignored artifacts are `test-results/desktop-report.json` and `playwright-report/desktop/index.html`. No SQLite, private transcripts, provider credentials or raw tool logs are committed.

Existing Desktop tests prove unchanged baseline behavior, **not mounted memory UI or app-installed recall**. The root `pnpm test` still excludes nested tests; run the explicit extension command above until #27 changes the shared scripts/CI. Hosted CI results belong to the PR checks; no hosted result is claimed here. No performance, model-quality, prompt-injection immunity, encryption or secure-erasure claim.
