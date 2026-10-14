# Issue #19 — Pi Durable Agent Tools Foundation evidence

Review candidate for [Issue #19](https://github.com/Yeman-sker/Wivyn/issues/19), branched from merged main `2ab9de32623eb6f62899818c188e69f25b66b3c6`. PR #16 is merged and Issue #18 is complete. Main CI was green before implementation: [CI](https://github.com/Yeman-sker/Wivyn/actions/runs/38596806959), [docs-check](https://github.com/Yeman-sker/Wivyn/actions/runs/38596807053).

## Actual installed API

Pi Durable, Pi AI and Chord remain pinned to **1.2.0**. The implementation uses `Type.Object` / `Type.String` from Pi AI, `defineTool({ name, parameters, replay: "safe", callers: ["model"], execute, outputLimits })`, `defineExtension({ name, tools, sections })`, `section`, `createRegistry().install(extension)` and `root.configure({ model, tools, extensions })`. `execute` receives `(args, api, context)`; Chord supplies `context.abortSignal`. Returns use `{ output: [{ type: "text", text }], isError? }`. No built-in CodingTools, alternate framework or custom agent loop exists.

Installed source reviewed: `dist/harness/types.d.ts`, `registry.js`, `tool.js`, `generation.js`, `dist/storage/sqlite/migrations.js` / `storage.js`, plus the installed package's tool/extension/environment README. The Registry stores implementations in memory; conversation state stores names/tool schemas. Built-in **ToolTask version 2** validates/resolves each call and persists `{ phase: "execute", arguments, replay }` before entering execution. Only stored **and** current `safe` policies allow re-execution. Tool results enter transcript entries and task receipts. Prepared generation requests preserve a context cutoff, including historical tool schemas; removing a grant removes current executable implementations, not prior context. No upstream SQLite schema modification was made. A separate versioned app document binds the canonical workspace identity.

## Offline deterministic evidence

`apps/engine/src/workspace-tools.test.ts` runs nine scenarios using a local HTTP OpenAI-compatible SSE provider. Its responses contain actual `tool_calls`; Pi AI parses them, Pi Durable validates and executes the real tools, and SQLite persists their lifecycle. The fixture inspects real tool-result messages before returning final assistant text.

| Scenario | Asserted evidence |
| --- | --- |
| List / read / search | Exact approved tool set; list contains `notes`; read text exactly `Project ORCHID\nBudget: 42\n`; search returns `notes/report.txt`, line 1, `Project ORCHID`; committed answer contains the fixture facts |
| Adversarial access / escalation | Empty/absolute/traversing/encoded/backslash/dot paths, hidden/credential/database files, symlink files and parents, hard links, binary/invalid UTF-8/large/missing files fail; no private sentinel returned; fabricated write/edit/bash/shell/fetch/codemode calls unavailable; no output file created |
| No grant | No file tools offered; fabricated read returns native unavailable error |
| Generation interruption | Committed tool result remains unchanged after source modification and grant removal; same requestId yields one request |
| Grant/root identity | Invalid/relative/overlapping/symlink roots rejected; root replacement returns `workspace_changed`; retargeting a database rejects startup |
| Native uncommitted safe read recovery | AfterTool gate observes real file-derived result; SQLite task checkpoint says `execute` + `safe`, with no committed result yet; reopen re-reads changed fixture and commits new content |
| Native revoked read recovery | Same checkpoint, reopen without the implementation returns native `interrupted`; changed file is not disclosed |
| Bounds/cancellation | Directory >200 entries fails; search at 50 matches reports truncated; serialized-output cap fails closed; Chord cancellation and simulated deadline expiry return safe errors |
| Actual Engine process restart | Two different child PIDs, graceful stop/start, source changed after tool commit, no new grant, same requestId, one committed request using prior result |

SQLite inspection after owner close checks three terminal `pi.tool` tasks, persisted file-derived result text, one submission for the original requestId, and the separate interrupted execution checkpoint. These queries are test evidence only; GUI code never imports or queries this schema. The native `afterTool` hold is confined to tests, after real execution; it is not a mocked tool executor. The subprocess host is excluded from production builds. No production fault API was added.

## Reproduction and regression gates

Environment: macOS Darwin arm64, Node **22.22.3**, pnpm **10.6.0**; desktop Electron **44.7.2**, embedded Node **24.21.0**, Playwright **1.64.1**. Local synthetic fixtures only. Single correctness run per final gate; no performance claim or comparison.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm smoke
OPENAI_API_KEY=wivyn-bundle-secret-sentinel WIVYN_MODEL_API_KEY=wivyn-bundle-secret-sentinel VITE_API_KEY=wivyn-bundle-secret-sentinel pnpm build
pnpm bundle-check
node scripts/check-docs.mjs
pnpm e2e:desktop
# Hosted Linux runs the same actual Electron suite under xvfb-run -a.
```

Local real Electron regression: **10/10 passed** (21.5s observed run, not a benchmark). Existing tests and UI sources remain intact. Screenshots/traces/reports are generated in ignored `test-results/` and `playwright-report/`; hosted CI uploads synthetic Electron artifacts. Local full-suite result: **18/18** contract/Engine tests (including nine new tool scenarios), plus **3/3** dev lifecycle tests. Typecheck, HTTP smoke, sentinel build, bundle-check, frozen install and docs check passed. Implementation commit `f068dbd` also passes hosted Linux CI: **18/18 + 3/3** tests and **10/10** actual Electron E2E under xvfb (35.7s observed, not a benchmark). Hosted docs-check passes (39 tracked Markdown files / 148 links).

## Security limits and next stage

See [Security](../../SECURITY.md) for the exact grant, deny-name and resource policy. Cross-platform path checks are **not** a hostile-filesystem sandbox: malicious concurrent parent swaps can evade portable Node checks, and cooperative deadlines cannot kill a blocked syscall. Only stable user-controlled local macOS/Linux workspaces are supported. Windows grants fail closed. Ordinary names can contain private content; granting a directory authorizes sending extracted content to the configured provider and retaining it in private unencrypted SQLite. Removing the grant does not erase prior results. Read replay is not a filesystem snapshot or exactly-once read. Graceful/process restart evidence does not establish power-loss safety; SIGKILL ownership-lock recovery remains manual.

Block wider/hostile workspace use on OS isolation/descriptor-relative traversal and platform-specific adversarial verification. Keep write/shell/network tools absent until a separate Issue supplies explicit durable per-action approval, exact bounded targets, execution-time policy checks, cancellation and side-effect idempotency/recovery tests. File picker/tool cards/streaming and real-model quality measurements remain separate work. No automatic merge.

## Hosted review evidence

- [Draft PR #20](https://github.com/Yeman-sker/Wivyn/pull/20), owner review requested; not merged.
- [Implementation CI — successful verify and actual Electron E2E](https://github.com/Yeman-sker/Wivyn/actions/runs/38602461946), implementation commit `f068dbd`.
- [Implementation docs-check — successful](https://github.com/Yeman-sker/Wivyn/actions/runs/38602542230).
- [Latest PR checks](https://github.com/Yeman-sker/Wivyn/pull/20/checks) include subsequent documentation-only evidence updates.

Hosted artifacts are attached to the CI run as `electron-desktop-e2e` (synthetic screenshots/traces/report, seven-day retention). Existing workflow action-runtime deprecation and upcoming Ubuntu image notices are infrastructure follow-ups; they did not fail these gates. No workflow/framework upgrade is included in Issue #19.

## Blocking review remediation — unauthenticated HTTP exposure

The owner review of `0d420d1` correctly blocked merge: loopback Host/Origin checks did not authenticate local clients, so an HTTP caller could read tool-derived history or drive a granted Agent. The preferred minimal fix now disables that adapter for Workspace-capable/private-history Engines; no token system or UI change was added.

- HTTP startup checks a present Workspace setting before opening storage. It also checks the existing durable Workspace binding before admission reconciliation/Harness resume, even after grant revocation. No HTTP listener is created for either case.
- `startEngine` rejects supplied private Agents too, closing them first. Rejection after inspecting existing storage closes Harness/SQLite and releases the lock; the standalone entry emits a fixed Electron/private-IPC instruction and exits with failure.
- Never-granted no-workspace diagnostics retain their original behavior. Host and Origin are explicitly filtering rather than client authentication; the unauthenticated mode is for non-private diagnostic data only.
- The existing Electron utilityProcess entry remains private. A new actual Electron test obtains `SYNTHETIC_WORKSPACE_FACT_42` through a genuine model-issued read, confirms native HTTP is unavailable, then verifies unchanged history after keyless/no-grant private restart.

Two new Engine scenarios exercise real Harness/SQLite/local-provider behavior, not a mock Agent: granted supplied-Agent refusal; no-Origin GET `/conversation` and POST `/messages` connection refusal; persisted-history protection after revocation; no fresh data directory on preflight rejection; pending provider calls not resumed; actual HTTP entry and dev-supervisor failure exits; absent locks/listeners; private reopening preserves history and operation. Closed child PIDs are checked, and supervisor shutdown leaves both development ports unavailable. The original nine tool/restart scenarios remain intact.

Local remediation gates: frozen install, typecheck, **20/20** contract/Engine tests, **3/3** lifecycle tests, HTTP smoke, sentinel build, bundle-check, docs check, and **11/11 actual Electron Playwright** (the original ten plus one granted-private-IPC regression) all pass. Environment remains macOS arm64 / Node 22.22.3, Electron 44.7.2 / embedded Node 24.21.0 / Playwright 1.64.1. Hosted remediation CI links/results are attached to [the same Draft PR #20 checks](https://github.com/Yeman-sker/Wivyn/pull/20/checks) and PR evidence table. The earlier implementation runs above are historical evidence, not the final remediation head.

The stable-tree/TOCTOU and cooperative-I/O limits above remain unchanged. HTTP cannot be used for a database previously granted Workspace access merely by removing the setting; use Electron, or a separate never-granted diagnostic database. No new tools, Pi Durable changes, UI changes, automatic merge or release.
