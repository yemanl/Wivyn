# Activity verification — Issue #46

Implementation revision: `df4f9e74dbf0174af3e9b688ae9bb45231312e11`.
Subsequent changes in this PR are documentation/evidence only.
Base main: `15c39b66e3fd726598a09a9f9db4e2c5adbeaf8a`.

Host: macOS/Darwin arm64, Node **22.22.3**, pnpm **10.6.0**.
Desktop regression environment: OrbStack Docker **Linux/aarch64**, daemon-bound
local default builder, real Electron **44.7.2**, Playwright **1.64.1**, Xvfb,
runtime network disabled and non-root sandbox. No native macOS GUI was launched.
Pi Durable/Pi AI/Chord are the frozen installed **1.2.0** versions. Tests use
synthetic data, an offline loopback SSE provider and temporary SQLite databases;
no real model credentials/provider service.

## Commands and results

Run from repository root after `pnpm install --frozen-lockfile`:

| Check | Command | Result |
| --- | --- | --- |
| All TypeScript sources | `pnpm typecheck` | Pass, including standalone activity Engine/renderer/tests |
| Existing suites | `pnpm test` | 169 core/integration tests and 20 script tests |
| Activity suites | `pnpm exec tsx --conditions=development --test apps/engine/src/activity/*.test.ts apps/renderer/src/features/activity/*.test.ts` | **17/17 passed** |
| HTTP/security smoke | `pnpm smoke` | Pass |
| Existing production build | `pnpm build` | Pass |
| Bundle isolation | `pnpm bundle-check` | Pass |
| Documentation links | `node scripts/check-docs.mjs` | Pass after completing evidence links |
| Existing real Electron regression | `pnpm e2e:isolated` | **30/30 passed**, exit 0 |
| Standalone Engine compile | `pnpm exec esbuild apps/engine/src/activity/stream.ts --bundle --platform=node --format=esm --packages=external --outfile=/tmp/wivyn-c-activity-engine.mjs` | Pass |
| Standalone renderer compile | `pnpm exec esbuild apps/renderer/src/features/activity/ActivityView.tsx apps/renderer/src/features/activity/reducer.ts --bundle --platform=browser --format=esm --outdir=/tmp/wivyn-c-activity-renderer` | Pass |

The shared test script does not enumerate the new nested activity folders.
The explicit command above is required until Integrator updates that forbidden
manifest. Root `pnpm build` builds the existing wired entrypoints; it does not
emit the standalone Engine module or mount the new React view. The additional
esbuild commands compile the actual new entry modules separately. No dependency
or lockfile changes were needed. Vite reports existing Zod annotation warnings;
they are not compilation failures. Node's SQLite experimental warning is expected.

The documentation regression briefly failed while README linked to the not-yet
written verification page. This page completes that link; documentation checks
and the repository suite were rerun after evidence was complete.

## Acceptance evidence

Tests under `apps/engine/src/activity/activity.test.ts`:

1. Held **real** SSE generation produces persisted provisional text, while its
   native request remains pending. `viewState()` projection matches the watch.
   The native view contains a synthetic hidden reasoning sentinel; public frames
   exclude it. Disconnect/finish/reattach produces a committed answer with seq 1.
2. A real held `read_text_file` ToolTask exposes running activity, then completion
   and an actual native terminal/completed task outcome. Raw call IDs, arguments,
   output, details and result sentinels are absent from every public frame.
   An independent ownerless conversation completes while the first is held.
3. Closing/reopening the real SQLite Harness retains a provisional partial and
   pending request. Attaching an observer does not start scheduling/provider I/O.
   Resuming the Harness obtains a real final answer, with a fresh stream identity.
4. Actual provider failure becomes fixed `execution_failed`; native abort becomes
   cancelled. Both remove provisional text and exclude raw diagnostics.
5. Mailbox overflow retains only an explicit resync event; a closed waiting reader
   resolves null, and simultaneous readers reject deterministically.
6. Known credentials, partial echoes, common credential patterns, URL/path text
   and control characters are masked; visible Unicode remains and text is capped.
7. An actual unread subscriber overflows at eight events and seals its attachment;
   a fresh attachment recovers through a snapshot.
8. A held projection plus **110 genuine native commits** exercises upstream's
   real 100-frame backlog replacement; the adapter emits `upstream_replaced`
   instead of fabricating skipped activity or replaying a fake event log.
9. A committed answer remains committed after active-context reset and SQLite reopen.
10. Eighteen genuine completed submissions yield a bounded 16-request window and
    an explicit omitted-history notice.
11. Runtime close, failed initial attach and failed later projection use safe
    failure/resync paths and terminate observers without publishing raw errors.
12. Adversarial projection input (explicit unit case, not fabricated runtime
    evidence) bounds 40 tool slots, hides unknown/path-like names, excludes nested
    args/errors/details and labels missing completion evidence unavailable. A
    mismatched native conversation fails closed.

Tests under `apps/renderer/src/features/activity/activity.test.ts`:

13. Strict schema/byte limits reject raw extras, malformed values, invalid counters,
    invalid tool names, oversized text and duplicate request identities.
14. Consecutive full replacements work; duplicates/older sequences cannot regress state.
15. Gaps, generation changes, malformed data and update-before-snapshot require
    a fresh attachment; stale attachments cannot reactivate from delayed frames.
16. Old-stream/cross-conversation frames cannot replace a pinned attachment;
    disconnect clears provisional output and a fresh attachment starts independently.
17. React SSR renders labelled provisional vs committed state, fixed status,
    shortening/history notices, last-observed tools and escaped hostile Unicode
    text. No HTML execution, animation or auto-focus is introduced.

## Practical limits

- The standalone view has SSR/component-state coverage, not activity-specific
  mounted Electron acceptance. New in-window focus/scroll behavior, transport
  sender validation and reconnection/liveness detection must be tested by D.
  Existing 30-scenario Electron regression covers the unchanged wired product.
- There is no heartbeat or timeout in the reducer; private transport must report
  disconnect/worker loss. An idle run may legitimately publish no frames.
- Recovery uses orderly native Harness close/reopen with real persisted unfinished
  work. SIGKILL/power-loss and stale Engine lock reclamation are not certified.
- Snapshot windows are bounded projections, not complete transcripts or audit
  trails. Upstream watchers/views still retain their own native bounds/history.
- Redaction selects only permitted fields and applies finite known-value/pattern
  filters; it cannot prove detection of arbitrary obfuscated private prose.
- Background memory processing and cancellation commands are not duplicated here.
  Observation never aborts execution; there are no new OS permissions, write tools,
  HTTP endpoints, persistence stores, dependencies or performance claims.

The checked-in [command output excerpt](verification-output.txt) records the final
pass counts. [Desktop result metadata](desktop-result.json) records the final
implementation-revision run and the local ignored artifact directory containing
build/electron logs, screenshots, traces and Playwright reports. The runner
reported container removal and image tag deletion. Large generated reports and
private daemon endpoint configuration are not committed.
