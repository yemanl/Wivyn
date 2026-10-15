# P1-004A verification

Implementation under test: `830ead1118b6302f37e5aeb10d75856f2f031db8`.
Base main: `15c39b66e3fd726598a09a9f9db4e2c5adbeaf8a`.
Subsequent commit contains evidence only. Local environment: macOS arm64,
Node 22.22.3, pnpm 10.6.0; Pi Durable/Pi AI/Chord 1.2.0 and frozen install.
There are no performance or exactly-once claims.

| Gate | Result | Retained evidence |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | PASS | Existing pinned lockfile, unchanged |
| `pnpm typecheck` | PASS, all five packages plus Desktop test types | `logs/typecheck.log` |
| Explicit module command below | PASS, 47 tests | `logs/module-tests.log` |
| `pnpm test` | PASS, 169 core/integration + 20 script tests | `logs/repository-tests.log` |
| `pnpm smoke` | PASS, real HTTP diagnostic security/validation | `logs/smoke.log` |
| `pnpm build` | PASS | `logs/build.log` |
| `pnpm bundle-check` | PASS, both frontend bundles and production host | `logs/bundle-check.log` |
| `node scripts/check-docs.mjs` | PASS | `logs/docs.log` |
| `pnpm e2e:isolated` | PASS, 30 existing Electron scenarios | `logs/electron.log`, `isolated-environment.json`, `isolated-result.json` |

Standalone module command (necessary because frozen #43 forbids root manifest edits):

```sh
pnpm exec tsx --conditions=development --test apps/engine/src/actions/*.test.ts apps/renderer/src/features/actions/*.test.ts
```

The 43 service/filesystem/store tests cover both injected atomic ports and real
Pi Durable Session/SQLite: exact immutable approval, missing approval, denial,
changed digest/conversation/extra fields, first-decision-wins, expiry at review,
after approval and at publication, repeated execution, concurrent claim across
service instances, immutable request retries, baseline content/inode changes,
root/parent identity changes, revoked/fabricated grant, traversal/hidden/credential
paths, symlinks/hardlinks, tampered staging and staging symlink, permissions and
privileged files, binary/invalid UTF-8/surrogates/size, BOM/CRLF/newlines, strict
corrupt-state rollback, bounded capacity and conversation-scoped projections.

Real SQLite restart cases checkpoint at intent, stage, publication and unrelated
same-content target. Recovery never invokes stage/publish. Tests also inject
post-publication errors, final-commit loss and lost-intent ACK. Uncertain outcomes
stay terminal. These are application checkpoint/reopen tests, **not kernel crash,
SIGKILL or power-failure tests**. Two actual native ToolTask tests use the local
offline provider and real Harness, including close during held afterTool followed
by reopen: unsafe proposal execution is not repeated, fabricated approve/write
tools are unavailable, malformed args are redacted. Two React static-render and
callback tests check escaped content, exact bound decision payloads, disabled
states, scope/expiry/newline copy and uncertainty guidance. Static component tests
do not certify keyboard/screen-reader use or replace actual integrated Electron
acceptance.

The isolated Electron run is the **existing regression suite**, with the current
real Harness/SQLite/utilityProcess and synthetic offline provider. It does not
exercise action GUI wiring, which is deliberately absent until D. The final run's
local screenshots/traces/HTML report are retained in the worktree's ignored
`e2e-artifacts/run-be4yHF/` folder.
The copied environment/result record identifies the private OrbStack Unix socket,
Linux architecture and UUID container. No native macOS GUI opt-in was set; no
owner clipboard/display was used. The runner removes its container and temporary
image tag. Native OS IME/accessibility, Windows and release packaging are untested.

Build emits existing upstream Zod pure-annotation warnings; SQLite emits Node's
experimental warning. Neither is a test failure. Initial clean-worktree
`pnpm test` hit the existing guard test's built-contract prerequisite; running
`pnpm build` fixed it. A verification attempt while this evidence document was
not yet written failed its Markdown link check; the complete final rerun below
uses the finished evidence files. No source/config changes were needed for those
verification failures. Full repository output is retained, rather than claiming
only the standalone tests represent the default test command.
