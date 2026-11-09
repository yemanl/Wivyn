# Desktop E2E

> **Outdated.** [ADR-0019](DECISIONS/0019-native-core.md) replaces this suite with an XCUITest smoke suite for the native app; it applies to the Electron app until the switch.

The desktop E2E is one smoke suite, [`tests/desktop/smoke.spec.ts`](../tests/desktop/smoke.spec.ts), run against the real Electron app with Playwright. It holds the security boundary and the core journeys, written against the Frontend v2 renderer ([ADR-0011](DECISIONS/0011-frontend-v2.md)); the offline provider fixture answers, fails, stalls or requests an actual Tendril file write. The scope is set by [ADR-0010](DECISIONS/0010-lean-verification.md).

| Case | Protects |
| --- | --- |
| Per-turn changes | Actual native write, clickable saved diff and keyless full restart. |
| Project directory | Main picker cancellation and selection, native cwd persistence across keyless restart, project sidebar grouping and removal. The test replaces the OS dialog response; it does not certify native dialog rendering. |
| Security boundary | Sandboxed renderer without Node, a preload of only `call`/`on`, envelope and input rejections with their codes, an event reaching the window, no direct Engine access, denied navigation and popups, an untrusted second window refused |

Fresh-install smoke journeys require the composer to appear directly after launch, without opening a sidebar conversation. The answer-and-relaunch journey also checks that this initial selection persists through a full quit (WIVYN-21).

The fixture ([`fixtures.ts`](../tests/desktop/fixtures.ts)) starts a deterministic local provider, a private data directory and the built app. `desktop.mode(...)` switches provider behaviour, and `desktop.capture(name)` saves a screenshot to the report.

## When to run

Not on every change: it is slow. [ADR-0010](DECISIONS/0010-lean-verification.md#decision) lists when it is required: desktop host, IPC, Engine lifecycle, bridge contracts, the harness itself and runtime upgrades, plus once per milestone and on the owner's request.

## Run

On macOS, use only the isolated runner. It needs OrbStack already running:

```sh
pnpm e2e:isolated
```

It builds a source-only Linux image, runs the suite under Xvfb with no network and no host mounts, then copies the results to `e2e-artifacts/run-<id>/` (`test-results/`, `playwright-report/desktop/index.html`, logs). The container and image are removed afterwards. A run that was killed before cleanup leaves them behind, so each run first removes stopped `wivyn-e2e-*` containers and their images that are more than an hour old; anything newer may belong to a concurrent run. Docker's build cache is not touched; it grows by about 1.5 GB each time the lockfile changes, so prune it with `docker builder prune` when space runs low. Runner inputs and the sandbox profile are described in [tests/isolated/README.md](../tests/isolated/README.md).

`pnpm e2e:desktop` runs the same suite natively and is meant for Linux CI. On macOS it refuses to start unless the owner sets `WIVYN_ALLOW_NATIVE_E2E=1`; agents never set it. If Docker fails, that is a blocker, not a reason to fall back to native.

The model Settings smoke journey also configures an additional gateway model, selects it through the production Composer menu, checks independent defaults in another conversation, checks the context indicator, and verifies both selections after relaunch. The integrated suite exercises these assertions through `pnpm e2e:isolated`.

The WIVYN-44 journeys exercise effective environment-source display, blank-Key reuse, changed-endpoint disabling, model discovery and selection, a real connection test, draft nonmutation, live save/send and keyless relaunch against the local fixture.

The focused `pnpm test:renderer` regressions bundle the actual SettingsPage, ModelSection, and AppShell. A deferred synthetic bridge checks save completion while hidden, stale probe success and failure, key clearing, draft retention, independent settings navigation, archive restoration, IME handling, composer identity, reading position, animation reversal, and unavailable/error states. The tests run headless Chrome on macOS when installed, or Playwright Chromium elsewhere. They do not launch Electron or call a provider.

WIVYN-47 adds real BrowserWindow default/workArea, close/relaunch geometry, offscreen recovery, and explicitly simulated OS display-change cases. The standard isolated display is 1280×900. A separate temporary 1920×1080 Xvfb run captures 1440×900, 1280×800, and 900×600 content areas; both final runs pass all 16 desktop cases, including expansion of saved undersized bounds without leaving the work area. Those runs do not certify native macOS window decoration or physical monitor hotplug. The implementation preserves the same direct Composer project picker and removal controls while moving archives into Settings.

## Adding a case

Add a case only for a core journey or a safety boundary, and locate elements by role and accessible name. Copy, layout and edge-case recovery belong in review or in a focused unit test next to the logic.
