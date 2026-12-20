# Verify a change

## Every change

Run from the root using the [pinned toolchain](getting-started.md).

```sh
pnpm typecheck && pnpm test && pnpm build && pnpm run docs
```

The default suite uses temporary stores and local fixtures. It exercises real Core and protocol paths
without a provider account. For lint and architectural checks also run `pnpm lint` and
`pnpm check:guardrails`. The shortcut `pnpm check` covers those two checks, typechecking and docs.
Run `pnpm smoke` for the standalone Core journey.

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
