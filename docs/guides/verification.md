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

## Pi Durable upgrades

Check the [upstream releases](https://github.com/earendil-works/pi/releases) and pin
`pi-durable`, `pi-ai` and `chord` to the same stable release in Core. Use the public APIs.
Before upgrading, use the old Core and a loopback model to create temporary stores with a
settled answer, an interrupted generation, a queued follow-up and an unanswered `ask_owner`.
Keep a copy for each attempt. Open the copies with the new Core, answer the question and
check that pending work resumes, queued inputs run in order and committed answers do not
replay. Reopen once more and retry the same request IDs to check deduplication.
See [storage and rollback](../architecture/storage.md#upgrading-pi-durable).

## Native boundary

After building Core, exercise Swift and the app for native, process or protocol changes.

```sh
(cd apps/macos/WivynKit && swift test)
pnpm smoke:gui
```

The GUI smoke uses `cua-driver`, builds the isolated `UITest` configuration into a dedicated
DerivedData folder, and runs against a loopback model. It verifies `cua-driver` is online before
building. Pass `--skip-build` to reuse the last `UITest` bundle or `--only reopen` for a fast
sample-mode window-reopen check. For a focused sample inspection use
`pnpm verify:app -- --design --snapshot-tree` (also supports `--skip-build`). Check keyboard paths,
focus, light and dark themes and reduced motion in the running window. Sample mode cannot establish
live Core behavior.

## Interpret evidence

Report the revision or worktree tested, what ran, failures and skipped checks. Measure comparable
before and after workloads for performance claims. [Model evaluations](../../evals/README.md) are
separate from the default suite. Only the owner accepts the interface in actual use.
