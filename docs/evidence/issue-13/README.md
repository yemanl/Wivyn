# Issue #13 Electron evidence

This is a first runnable desktop slice, not installer/release evidence. Architecture requirements were read from unmerged Draft [PR #12](https://github.com/Yeman-sker/Wivyn/pull/12), branch `docs/electron-desktop-e2e-decision` at `6cfb5a2`; this branch incorporates that approved direction without merging #12 or any GPUI work. Base: merged main `3ae2720`. All pictured prompts/answers are synthetic offline fixtures.

## Local verification

Environment: Apple M4 MacBook Pro, 16 GB RAM, macOS 27.0.1 ARM64; toolchain Node 22.22.3/pnpm 10.6.0; Electron 44.7.2 (embedded Node 24.21.0), Playwright 1.64.1; Pi Durable/Pi AI/Chord 1.2.0. Actual GUI session, built local assets, no Vite service or online model. Tested 2026-10-14.

| Check | Command | Result |
| --- | --- | --- |
| Frozen installation | `pnpm install --frozen-lockfile` | Passed |
| Strict TS, including E2E | `pnpm typecheck` | Passed |
| Actual Harness/SQLite and HTTP/lifecycle/contracts | `pnpm test` | Passed; 9 TS tests + 3 lifecycle tests |
| HTTP smoke | `pnpm smoke` | Passed |
| Build with fake key sentinels | `WIVYN_MODEL_API_KEY=wivyn-bundle-secret-sentinel OPENAI_API_KEY=wivyn-bundle-secret-sentinel VITE_API_KEY=wivyn-bundle-secret-sentinel pnpm build` | Passed; existing nonfatal Zod annotation warnings |
| Renderer/web bundle and production test flags | `pnpm bundle-check` | Passed |
| Markdown links | `node scripts/check-docs.mjs` | Passed |
| Actual Electron suite | `pnpm e2e:desktop` | 6 passed, no retries; local report retained outside Git |

The utilityProcess compatibility gate passed with the existing built Engine ESM: real provider transport, durable answer settlement, reopening node:sqlite and interrupted model work are exercised inside Electron. No alternate runtime or system Node sidecar is needed. Dev uses the same built local paths; packaged installer/ASAR compatibility remains untested.

## Hosted verification

Hosted Linux PR run on implementation commit `ea1d8cc` **passed all six actual Electron tests** in 18.0 seconds, no retries or skips. Downloaded and inspected its machine-readable report; expected=6, unexpected=0, flaky=0. The command was `xvfb-run -a pnpm e2e:desktop` and sandbox remains enabled (no `--no-sandbox` flag).

- [CI run](https://github.com/Yeman-sker/Wivyn/actions/runs/38570947009)
- [Actual Electron E2E job](https://github.com/Yeman-sker/Wivyn/actions/runs/38570947009/job/115875664987)
- [Verify job](https://github.com/Yeman-sker/Wivyn/actions/runs/38570947009/job/115875665485): frozen install, docs, typecheck, tests, smoke, build and bundle checks passed.
- [Screenshots, traces, HTML/JSON reports and process metrics artifact](https://github.com/Yeman-sker/Wivyn/actions/runs/38570947009/artifacts/11897197636): `electron-desktop-e2e`, seven-day retention. No SQLite or developer credentials uploaded.

The final follow-up removes inactive fault code from the production host and verifies native window close and main SIGTERM cleanup in addition to Playwright app close; its head checks are shown on [Draft PR #14](https://github.com/Yeman-sker/Wivyn/pull/14).

## Screenshots

- [Committed answer](answer.png): actual Electron window after real Pi Durable settlement.
- [Keyless history after full restart](restart.png): same UUID and answer; sending disabled.
- [Lost ACK / retained submission](lost-ack.png): real admission happened but response/snapshot fault retains original draft.
- [Disconnected Engine](disconnected.png): safe provider failure and unsent draft, sending disabled.

## Basic process-tree observation

Command: `pnpm e2e:desktop`. `boot-N.json` report attachments record launch-to-visible-conversation time and `app.getAppMetrics` for Browser, GPU, Network Service, Tab and Wivyn Engine. An initial successful five-scenario run sampled eight launches: first observed launch 1,967 ms / 510 MiB summed workingSetSize; subsequent launches 452–515 ms / 540–553 MiB. These are warm-cache readiness observations with Playwright debugging/tracing, not cold-to-input measurements or idle memory. Shared pages may be double-counted in the sum. Different fixtures/configuration make these unsuitable as a controlled benchmark. Current suite repeats this measurement per launch in its report.

No before/after comparison, CPU/battery/10k-scroll result or Electron-versus-GPUI performance claim. The only regression gate here is behavior/security/persistence/cleanup.

## Remaining limits

Native Pinyin candidate/commit and screen readers, Windows, long-list stress, installer/signing/ASAR, encrypted storage, crash-lock reclamation, ordinary draft persistence and automatic Engine restart remain unverified or deferred. Unknown submissions persist, but no power-loss guarantee is asserted. An unfinished model request may run again after interruption; the durable turn remains unique. No online model-quality test was run for this Issue.
