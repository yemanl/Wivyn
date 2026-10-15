# P1-005A / Issue #53: isolated Web Research module

Review branch based on latest `origin/main` `3099e6b` (PR #51), fetched before work.
This is the independently reviewable track A module, **not shipped Desktop behavior**.
No production bootstrap/IPC/HTTP registration or user setting is added. The existing
product status remains unchanged. Per [#52](https://github.com/Yeman-sker/Wivyn/issues/52),
shared STATUS/SECURITY/CONTRACTS/build/export/test-discovery updates belong to D (#56),
so track A records its implementation state here instead of editing those reserved paths.

## Delivered interface and policy

[Module documentation](../../../apps/engine/src/web/README.md) describes
`createWebExtension(ports)`, the explicit selected search adapter, constrained fetch
implementation, pure Web schemas and D integration prerequisites. Defaults install no
tools. Only trusted private Engine code supplies opt-in; live checks prevent revoked
invocations and connections after pending DNS. Model and nested-tool tests prove authority
is not granted by tool names or retrieved instructions.

No new dependency or lockfile change. The owner-only Stage 0 shared MCP dependency work
is not changed by A; the required installed native ToolTask API was independently checked
against **Pi Durable 1.2.0**, not upstream main:

- `apps/engine/node_modules/@earendil-works/pi-durable/package.json` pins 1.2.0.
- Installed `dist/harness/types.d.ts`: `defineTool` registration fields, `prepareArguments`,
  `ToolExecutionApi.executeTool`, `callers: ['model']`, `replay: 'safe' | 'unsafe'`.
- Installed `dist/harness/tool.d.ts`: actual `ToolTask` execution intent/checkpoint and
  recovery policy. Tests use actual `createRegistry`, `Harness.open`, SQLite storage,
  streamed offline model function calls, `ToolTask` hooks and native restart.

Both tools deliberately use **unsafe replay**. Search can be paid/provider-observed;
public GETs are not guaranteed free of remote effects or repeatable content. Interrupted
native execution fails closed; already committed results are reused. No exactly-once,
repeatable snapshot, prompt-injection immunity or production-security claim.

## Acceptance mapping

| #53 acceptance | Connected evidence |
| --- | --- |
| Strict model args/output/source and bounded citations | `web.test.ts`: strict/coercion/extra-field rejection, Unicode, metadata projection, URL/title/snippet/time, explicit truncation; native calls validate the same schemas |
| Missing/errors/retries; synthetic text fetch | Explicit absent adapter, safe provider errors, new caller retry with exactly one adapter dispatch per invocation; real local HTTP origin through injected DNS/socket seams, HTML/plain UTF-8, fixed GET/headers, no cookie/auth propagation |
| SSRF, redirect, overflow, timeout, abort | Mixed/empty DNS; rebind on redirect; IPv4/IPv6 special ranges, IP alternate forms, literal public/private IP; actual peer mismatch (private and other public IP); internal/credential/loop/cross-origin redirects; unsupported media/charset/compression; advertised/streamed overflow; invalid UTF-8/NUL; actual held HTTP timeout/abort; late DNS cancellation and revocation; shared concurrency cap |
| Actual pinned Harness ToolTask/model-only, no wiring | `native.test.ts`: seven model-issued calls plus two nested attempts; nested Web calls refused by native callers policy; modelTools exclusion and absent installation reject fabricated calls; SQLite terminal native tasks; both search/fetch interrupted before settlement and reopened without a second external call; committed result reused after removing implementations |
| Local suite/typecheck/build/no regressions | Commands/results below; unchanged default discovery runs the existing suite; separate Web suite and local emit compile the new module |
| Owner review PR | Draft PR created from this branch; no self-merge |

The synthetic dial seam routes validated public targets to an offline loopback server,
and explicitly supplies synthetic public peer metadata for success paths. Failure tests
exercise rejection of real/private or mismatched peer metadata. This is **not** a claim
of dialing live public infrastructure; production uses the default Node connector with
pinned IP and certificate/hostname verification. There are no real keys, private data,
public search requests or external page requests in these tests.

## Reproducible verification

Environment: macOS/Darwin arm64, Node **22.22.3**, pnpm **10.6.0**, installed Pi Durable /
Pi AI / Chord **1.2.0**. Run from repository root. Verified 2026-10-15 UTC.

| Command | Observed result |
| --- | --- |
| `pnpm install --frozen-lockfile` | Pass; dependency manifests/lockfile unchanged |
| `pnpm exec tsx --conditions=development --test apps/engine/src/web/*.test.ts` | **17/17 pass**, zero failures/skips; [captured output](module-tests.tap) |
| `pnpm typecheck` | Pass across workspaces and Desktop test project, including module-local tests |
| `pnpm test` | **276/276** existing core/integration tests and **20/20** script tests pass; default glob unchanged |
| `pnpm smoke` | Pass: health, unconfigured Agent, validation, CORS, Host, body limits and loopback binding |
| `pnpm build` | Pass; existing Zod/Rollup annotation warnings only; root Engine build intentionally does not include an unwired module |
| `pnpm exec tsc -p apps/engine/src/web/tsconfig.build.json` | Pass; isolated module/declarations emitted under ignored `dist/web-module/` |
| `pnpm bundle-check` | Pass: both frontend bundles exclude provider secrets/runtime and production host excludes test flags |
| `node scripts/check-docs.mjs` | Pass, rerun after this evidence was written |
| `git diff --check` | Pass |

No Desktop UI/IPC change, so no Electron E2E was run on this track. #52/#53 explicitly
assign mounted Electron behavior and isolated full E2E to D. No native GUI was launched.
No speed/quality improvement claim or benchmark.

## Limits and D handoff

- D must install a singleton extension only for explicit **private Engine** opt-in,
  preserve modelTools restrictions, and supply an explicit trusted read-only search
  adapter. Provider-specific credentials, TLS/response budgets and abort behavior must
  be reviewed in that adapter; arbitrary injected Engine JavaScript is trusted code.
- Shared package exports are reserved for D. Replace A's deliberate relative contract
  imports with the shared exported contract before wiring into production's rootDir
  build. Add the standalone Web test glob to the default suite then. No second Harness,
  database or runtime is introduced here.
- D must persist the sticky private-history boundary before any request and reject
  diagnostic HTTP startup/recovery/listeners for retained Web-derived history, including
  after opt-out. This unwired module cannot implement Agent/database transport policy.
- Opt-out prevents future dispatch, not erasure/recall of an already sent query or GET,
  or deletion of committed SQLite/provider history. Web-derived content can reach the
  configured model provider. D owns explicit disclosure/UI, Activity projection and
  combined Desktop acceptance.
- Public HTTP is intentionally allowed by the Issue and is unauthenticated/unencrypted;
  HTTPS uses Node certificate checks and forbids downgrade redirects. Live public DNS,
  real provider APIs, successful public TLS, OS network policy, Windows and public-site
  compatibility were not certified. Ordinary routes/VPNs remain trusted OS infrastructure.
- Only standard ports, first public DNS answer, status 200, identity encoding, and HTML/
  plain UTF-8. Malformed markup can lose text; deterministic extraction is not a complete
  HTML parser or browser readability. Compression/non-UTF-8/other media fail closed.
- Eight-second deadline and four active slots are per extension instance. A provider
  ignoring abort retains its slot; Engine code cannot forcibly terminate arbitrary JS.
  DNS cancellation stops waiting/connection initiation, not the OS resolver itself.
- No browser, login, arbitrary headers/method/body, automatic fallback/retry, UI wiring,
  sticky history migration or new dependency is included. These are explicit track
  boundaries, not delivered product claims.
