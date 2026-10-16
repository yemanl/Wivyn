# Stage 0 command record

Environment: macOS arm64 host, Node 22.22.3, pnpm 10.6.0. Actual desktop:
OrbStack Linux/aarch64, Electron 44.7.2 / Node 24.21.0, Xvfb, Chromium sandbox.
All commands run from the independent Stage 0 worktree, with synthetic fixtures.

| Command | Final result | Original output |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | Exit 0, pinned lockfile up to date | [install](install.log) |
| `pnpm typecheck` | Exit 0, all workspace packages and Desktop tests | [typecheck](typecheck.log) |
| `pnpm test` | Exit 0, **357/357** core/contracts/integration + **20/20** scripts | [test](test.log) |
| `pnpm exec tsx --conditions=development --test packages/contracts/src/proactive.test.ts apps/engine/src/proactive-contracts/*.test.ts` | Exit 0, **9/9**; repeated after strengthening persisted-deadline reopen assertion | [preflight](preflight.log) |
| `pnpm smoke` | Exit 0, native API/security smoke | [smoke](smoke.log) |
| `pnpm build` | Exit 0, all packages including Electron host | [build](build.log) |
| `pnpm bundle-check` | Exit 0, frontend runtime/secret sentinels and production test-hook exclusion | [bundle](bundle.log) |
| `node scripts/check-docs.mjs` | Exit 0 | [docs](docs.log) |
| `pnpm e2e:isolated` | Exit 0, **46/46**, no retries/failures | [Electron log](electron.log), [JSON summary](electron-summary.json) |
| `git diff --check` | Exit 0 | No whitespace errors |

Final isolated run: `e2e-artifacts/run-dy1j4V`, container
`wivyn-e2e-cdbe12c2-2c9a-4c48-a23e-97f55de9f135`; result.json exitCode=0,
interrupted=false. Test 36 runs pinned Temporal gap/fold fixtures and the existing
MCP SDK compatibility function inside an actual utilityProcess and asserts the
embedded Node/Electron versions. Full screenshot/trace/HTML/JSON artifacts remain
in that ignored run directory. Container and unique image tag were removed by
the runner. Earlier complete isolated run `run-rvfGAb` also passed 46/46.
No native host GUI command, Computer Use or `WIVYN_ALLOW_NATIVE_E2E=1` was used.

Intermediate failures are not final passes: the first fresh-worktree root test
run had 356 core passes and two script failures (unfinished evidence links and
missing compiled contracts before the first build). Completing docs/build and
rerunning gave 357 + 20 passes. A later typecheck caught UUID template-literal
inference in the new test's correlation Map; declaring `Map<string, string>`
fixed the test typing, and final typecheck/focused tests passed. The final root
suite also contains the added v7 operation/correlation test (hence 357 vs 356).
Existing SQLite experimental and Vite Zod annotation warnings are visible in
logs; no new runtime replacement or native bypass was used to obtain passes.

These are compatibility/recovery checks, not a performance comparison, live
provider bill, production migration or OS notification certification. See
[acceptance mapping and limits](README.md) and the [frozen contract](../../P1-006-CONTRACT.md).
