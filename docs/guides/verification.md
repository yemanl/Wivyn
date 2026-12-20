# Verify a change

## Every change

Run from the root after installing the [toolchain](getting-started.md) and
[LayerFS](getting-started.md#enable-parallel-project-work).

```sh
pnpm typecheck && pnpm test && pnpm build && pnpm run docs
```

The default suite uses temporary stores and local fixtures. It exercises real Core and protocol paths
without a provider account.

## Additional checks

Run `pnpm lint`, `pnpm check:guardrails` and `pnpm smoke` to cover the remaining
[manual CI](../../.github/workflows/ci.yml) steps. Report existing violations separately.
Fix the source of a new violation. Never raise a [budget](../../scripts/guardrails-baseline.json)
to pass a check. The shortcut `pnpm check` covers typechecking, lint, guardrails and docs only.

If the protocol changed, regenerate Swift and documentation **before** running checks.
See [changing a contract](../../packages/protocol/README.md#change-a-contract).

## Native boundary

After building Core, exercise Swift and the app for native, process or protocol changes.

```sh
(cd apps/macos/WivynKit && swift test)
xcodebuild -project apps/macos/Wivyn.xcodeproj -scheme Wivyn -configuration Debug build
pnpm smoke:gui
```

The GUI smoke uses `cua-driver`, an isolated UITest channel and a loopback model. It needs a macOS
GUI session with the necessary accessibility access. For a focused sample inspection use
`pnpm verify:app -- --design --snapshot-tree`. Check keyboard paths, focus, light and dark themes and
reduced motion in the running window. Sample mode cannot establish live Core behavior.

## Interpret evidence

Report the revision or worktree tested, what ran, failures and skipped checks. Measure comparable
before and after workloads for performance claims. [Model evaluations](../../evals/README.md) are
separate from the default suite. Only the owner accepts the interface in actual use.
