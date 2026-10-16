# P1-005D final integration evidence

Issue [#56](https://github.com/Yeman-sker/Wivyn/issues/56), parent [#52](https://github.com/Yeman-sker/Wivyn/issues/52). Owner-review branch `feat/56-final-integration`, created in a new worktree from latest fetched `origin/main` **050f1fb9fe54b08baa8129efae78eb99193f6a21**. No original feature branch/cherry-pick, merge, release or parent closure.

## Verified behavior

| Requirement | Connected evidence |
| --- | --- |
| Explicit default-off Web, selected provider, source metadata, safe targets, revocation/restart privacy | `execution-integration.test.ts`, actual Electron Web journey; [revoked screenshot](web-revoked.png) |
| Concrete production provider | Engine-only Brave fixed HTTPS adapter; offline mock verifies selected endpoint, credential header and bounded source mapping; no real provider request/key used |
| Manual MCP trust/connect/tool consent, approved call, unauthorized/changed tool refusal, explicit environment, disconnect/restart | Actual Electron MCP journey and retained module/native suites; [disconnected screenshot](mcp-disconnected.png) |
| Optional disabled/missing executable, sticky settings with removed config | Connected Engine boot/history regression plus actual Electron HTTP reopen refusal after MCP disconnect/restart |
| Hidden independent native task, stable IDs, duplicate/conflict, switch, full app restart, committed result, unavailable provider/cancel | Actual Electron task journey and connected Engine tests; [independent chat screenshot](task-independent-chat.png) |
| Quarantine before any global scheduling | Connected Engine pending-generation and previously prepared execute-phase regressions, followed by ordinary chat progress; no Action proposal created |
| Current permission gates/attention | Live Web revoke while native task generation is held; subsequent Web/Action dispatch denied and attention durably retained; committed `isError` result also blocks later Action |
| Ambiguous MCP call/restart | Actual Electron task stops after real synthetic server observes a call; restart gives attention, no reconnect/repeated call; [attention screenshot](ambiguous-task-attention.png), [restart trace](attention-restart-trace.zip) |
| Combined working personal Agent | Background native Web search/fetch + approved MCP read → committed report → proposed text Action; file absent until exact owner approval, then verified exact content; [review](combined-review.png), [applied](combined-applied.png), [trace](combined-trace.zip) |
| Privacy/concurrency/regressions | First-task creation vs HTTP snapshot/admission races; sticky HTTP rejection after config removal; independent chat/task Activity; existing Memory/Skills/Actions/Activity/conversation/security/keyboard/IME suites retained |
| Compiled production path | Package exports replace temporary relative imports; recursive build and bundle scan pass; production Main excludes test worker selector/path |

Native implementation uses one Pi Durable 1.2.0 Harness/registry/Engine-owned SQLite, one Agent runtime and native scheduling. Tasks never enter the ordinary conversation index or automatic-memory provenance. Installed 1.2.0 `dist/harness/harness.js` confirms configure is commit-only, Conversation.abort/idle waits resume global scheduling, and Harness.abortTask does not. Integration runs task reconciliation/abort marks before automatic memory or ordinary recovery.

## Commands and results

Host Node **22.22.3**, pnpm **10.6.0**, macOS arm64. Isolated real Electron runs on Docker **Linux aarch64**, private Xvfb/display/network/IPC, Chromium sandbox enabled, no host GUI automation. Electron **44.7.2**, embedded Node **24.21.0**, Playwright **1.64.1**, Pi Durable/Pi AI/Chord **1.2.0**, MCP client **2.3.1** remain pinned.

| Command | Result | Retained log |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | Pass, lockfile unchanged | [install](install.log) |
| `pnpm typecheck` | Pass | [typecheck](typecheck.log) |
| `pnpm test` | 345 core/module/integration + 20 script tests pass | [tests](tests.log) |
| `pnpm smoke` | Pass | [smoke](smoke.log) |
| `pnpm build` | Pass, compiled contracts/Engine/Main/Preload/Renderer | [build](build.log) |
| `pnpm bundle-check` | Pass, secret/runtime/test-selector checks | [bundle](bundle.log) |
| `node scripts/check-docs.mjs` | Pass | [docs](docs.log) |
| `pnpm e2e:isolated` | **46/46 actual Electron scenarios pass**, zero retries | [isolated log](electron-isolated.log), [summary](desktop-summary.json), [exit](result.json), [environment](environment.json) |

Final isolated run: `e2e-artifacts/run-fpzR5y`, container `wivyn-e2e-c4103f13-d5be-45cd-92ae-9e5f140629d3`. Full HTML/JSON reports and all 46 scenarios' screenshots/traces remain in that local ignored run directory. Selected synthetic evidence is committed here. Inspect a retained trace with `pnpm exec playwright show-trace docs/evidence/p1-005d/combined-trace.zip`.

Earlier attempts are not represented as passes: initial 45-case run had 43 pass/two new fixture failures (non-JSON native unavailable-tool output; root snapshot mistaken for selection). Both fixtures were corrected. A 45-case run then passed; a later build attempt caught an EntryId overload cast before tests, corrected to the pinned branded EntryId type. Two subsequent 46-case runs passed; the final retained run additionally verifies the bounded attachment reservation change. The 345-test default suite includes the concurrent attachment regression. A temporary docs-script failure while evidence links were being added was resolved by completing this evidence directory; final verification is the retained test/docs log.

## Narrow integration fixes and security notes

- Missing optional MCP executable identity becomes failed/disabled status rather than denying all private chat. A synthetic unavailable identity cannot enable/spawn the executable; current identity must revalidate. Settings validate first and remain sticky after removal. Explicit child environment transport is unchanged.
- Task `resolveNative` previously returned a parsed copy; refresh/quarantine now mutates the actual transactional document. Engine commits refusal state instead of rolling it back with an exception. Every guarded dispatch rechecks live/current policy, including historical native phases.
- A native tool receipt can be completed while its committed result is `isError`. Tasks now conservatively classify that path as attention before later dispatch; ambiguous MCP timeout/unavailable errors cannot lead to further Action proposals. Native receipt/result entry ownership is verified.
- Reconciliation without any task-history document initializes without creating one. Existing empty documents remain sticky private. Engine-only observation verifies task/origin binding and keeps native handles private; separate bounded streams do not replace chat observation.

Web/MCP results, webpages, Skills and descriptions remain untrusted reference data. The selected provider can receive queries/context; secrets/configuration stay Engine-only. Legacy HTTP rejects configured/historical private content before recovery/listening and dynamically for supplied Agents. Removing settings/grants is not erasure.

## Limits and follow-ups

Trusted local MCP software is not OS-sandboxed. Owner read-only attestation is not a technical/cryptographic guarantee; no host resource/descendant isolation, malicious executable/TOCTOU or perfect redaction claim. No unsafe automatic replay/reconnect. Exact approved Actions retain stable-workspace/current-grant/baseline checks; no hostile-filesystem race or exactly-once external-effect claim.

Tasks stop when the app quits, may repeat interrupted model-provider generation, and cannot roll back external operations on cancellation. Attention has no automatic resolution/resume. Up to 64 lifetime records, four active/attention slots, 64 opaque permission identities; larger MCP allowlists can exceed a task ceiling and fail closed. No cost/token budget, eviction, daemon, shell, browser/computer use, remote MCP, second runtime or database.

Task draft/create retry identity survives panel/chat switches only in-window. A quit before an unknown create is confirmed can lose that local identity; committed tasks remain discoverable from Engine list. Web tools require explicit provider configuration and restart before installation; private revoke/enable applies once installed and revocation persists. Historical private content can still be reused privately after access is removed.

All data/providers/processes/artifacts here are synthetic. No real credentials, personal transcripts, user SQLite or private memory are committed. No native macOS GUI/IME/accessibility, Windows, real Brave account, packaging/signing, power-loss durability, secure erasure, performance or model-quality certification. Owner review is required; leave #52 open until accepted integration merge.


## PR #61 owner-review corrections

See [review follow-up](review-61/README.md) for reproduction of P1 MCP discovery expansion and P2 phantom task history, the minimal fixes and fresh verification. Earlier command counts/artifacts above describe the original PR head.


The [second-round correction](review-61-r2/README.md) additionally scopes outbound discovery RPCs before server contact, with per-server request counts and ungranted-server failure isolation. The first follow-up’s projection-only test did not cover this boundary.
