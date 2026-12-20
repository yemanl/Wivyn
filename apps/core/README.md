# Core

Core starts in [main.ts](src/main.ts). [serve.ts](src/runtime/serve.ts) resolves the channel and starts the
stdio service. The [runtime](src/runtime/runtime.ts) coordinates locks, the harness, module lifecycle and
dispatch. Keep stdout for the wire.

## Work on a module

1. Find its folder in the [registry](../../docs/reference/protocol.md). Start with the module's `index.ts`.
   For a new module use the same plain name in the folder, [install table](src/modules/index.ts) and contract.
2. Use [ModuleContext](src/runtime/module.ts) for time, paths and peer APIs. Respect installation order
   for tools and prompt sections. Defer work requiring other started modules until `ready`.
3. Define shared inputs, results and events in [protocol](../../packages/protocol/README.md).
   Serve the contract inside the owning module. Keep persistence and credentials on this side of stdio.
4. Put tests beside the implementation. [openCore](src/testing/core.ts) drives the harness with temporary
   storage. Test through a client for boundary changes and reopen storage for durability changes.

## Find the mechanism

- [Turn lifecycle](../../docs/architecture/conversations.md) and [subagent workspaces](src/modules/task/workspace.ts)
- [Mind coordination](../../docs/architecture/mind.md) and [storage](../../docs/architecture/storage.md)
- [Capabilities and extension boundaries](../../docs/architecture/extensions.md)

Start locally with `pnpm build` at the root, then `pnpm smoke` for a fixture conversation.
See [verification](../../docs/guides/verification.md) for the full checks.
