# Desktop E2E

The desktop E2E is one smoke suite, [`tests/desktop/smoke.spec.ts`](../tests/desktop/smoke.spec.ts), run against the real Electron app with Playwright. The scope is set by [ADR-0010](DECISIONS/0010-lean-verification.md).

| Case | Protects |
| --- | --- |
| Security boundary | Sandboxed renderer without Node, the exact preload bridge, strict IPC payloads, no direct Engine access, denied navigation and popups, an untrusted second window refused |
| Answer survives a full quit | One provider call, the committed answer persisted and reloaded keyless |
| Provider failure | The failure is shown and no answer is invented |
| Conversations | Create, rename, per-conversation drafts, switching, archive disables sending |
| Panels | Every panel and Routines & inbox view opens; Back returns focus and keeps the draft (captures each view) |
| Memory | A manual memory survives a full quit |

The fixture ([`fixtures.ts`](../tests/desktop/fixtures.ts)) starts a deterministic local provider, a private data directory and the built app. `desktop.mode(...)` switches provider behaviour, and `desktop.capture(name)` saves a screenshot to the report.

## When to run

Not on every change: it is slow. [ADR-0010](DECISIONS/0010-lean-verification.md#decision) lists when it is required: desktop host, IPC, Engine lifecycle, bridge contracts, the harness itself and runtime upgrades, plus once per milestone and on the owner's request.

## Run

On macOS, use only the isolated runner. It needs OrbStack already running:

```sh
pnpm e2e:isolated
```

It builds a source-only Linux image, runs the suite under Xvfb with no network and no host mounts, then copies the results to `e2e-artifacts/run-<id>/` (`test-results/`, `playwright-report/desktop/index.html`, logs). The container and image are removed afterwards. Runner inputs and the sandbox profile are described in [tests/isolated/README.md](../tests/isolated/README.md).

`pnpm e2e:desktop` runs the same suite natively and is meant for Linux CI. On macOS it refuses to start unless the owner sets `WIVYN_ALLOW_NATIVE_E2E=1`; agents never set it. If Docker fails, that is a blocker, not a reason to fall back to native.

## Adding a case

Add a case only for a core journey or a safety boundary, and locate elements by role and accessible name. Copy, layout and edge-case recovery belong in review or in a focused unit test next to the logic.
