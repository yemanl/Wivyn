# Heartwood

WIVYN-43 shows durable per-turn observed Git project deltas, including shell and Vine mutations. Non-Git conversations retain known-write intent across cancellation and recovery. Git exclusion transitions report incomplete coverage without invented changes. Native write/edit intent and result captures apply the same ignored-file exclusion, including tracked matches. File rows open historical diffs with explicit scope and skipped coverage. See [contract](../../docs/CONTRACTS.md#per-turn-file-changes-wivyn-43).

Heartwood resolves effective model settings from the home file before environment configuration. Draft discovery and connection tests use bounded private v19 operations and reuse credentials only for the same normalized endpoint. See [configuration](../../docs/FILE-CONFIGURATION.md).

Heartwood owns one Pi Durable Harness, provider configuration and SQLite. `desktop.ts` starts the private Electron utility-process service. `agent.ts` binds the runtime; `transcript.ts` projects native Rings into the [transcript contract](../../docs/CONTRACTS.md#transcript-v2-wivyn-36).

Conversation project selection canonicalizes an existing directory and commits its registry metadata and Pi Durable `pi.agent.cwd` together. Project changes and clearing reject with `conversation_busy` while any admitted input remains pending. Admission and project mutations share a short queue through native submission; the pending check and cwd update use one transaction. Reconfiguration preserves cwd. Keyless reopen retains it; Tendril tools and Mien project instructions use the native execution environment. Branch names are read from Git on list reads and are not durable authority. See [conversation projects](../../docs/CONTRACTS.md#conversation-projects-wivyn-26-and-wivyn-41).

Every ordinary conversation gets Tendril computer tools, Mien context and the home-configured extensions. Tools run directly at the selected project cwd. Ordinary chat has no legacy dispatch policy or provider tool filtering. Frozen background tasks retain their scoped tool and model accounting, deadline checks and cancellation.

`openAgent` accepts no transport selection. The HTTP listener, diagnostic entrypoint, workspace grant tools, file Action service and approval IPC are removed. Web revocation and MCP settings retain operational state without sticky privacy markers. Existing engine-v2 documents retain their contents through explicit native version transitions that validate and discard obsolete privacy fields and Action deduplication IDs. The memory store upgrades native v2 to v3 and rejects native v1.

The desktop uses fresh v2 data. Only Heartwood writes SQLite. An exclusive `engine.lock` protects ownership; close stops wakes, drains operations, cancels native work and releases the lock after Harness shutdown. See the [root recovery instructions](../../README.md#storage-and-recovery).

Inbox, Routines, background Tasks, Run now, resident tray and notifications remain frozen under [ADR-0014](../../docs/DECISIONS/0014-v2-architecture.md). Their modules, historical task storage handling and shared confirmation adapters stay. The old Action delivery producer is removed; frozen Inbox Action target DTOs remain readable but cannot resolve an executable Action.

`pnpm test` runs the real Harness and SQLite against deterministic local provider and MCP fixtures. No real provider is required. Run `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm run docs` from the repository root. Desktop E2E runs through `pnpm e2e:isolated` at integration.

The 32,768-token gateway uses a native compaction policy with 4,096 reserved tokens, 8,192 recent tokens and a 4,096-token background lead. Composer and Harness share that policy, avoiding upstream defaults whose background threshold is negative for this context window.

Main accepts only version-2 pending journals and preserves rejected single-submission files. See the [desktop recovery contract](../../docs/CONTRACTS.md#issue-21-private-contract-evolution).
