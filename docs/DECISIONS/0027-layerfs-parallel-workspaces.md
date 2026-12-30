# ADR-0027: Isolate parallel coding tasks with LayerFS

> **Accepted** (Superseded in full by [ADR-0041](0041-subagents-v2.md)) Historically gave project-bound general subagents separate LayerFS workspaces; LayerFS isolation, dry runs, staged branches, and native LayerFS helper binaries have been removed completely in favor of shared-workspace subagents.

## Decision

Concurrent writers in the host checkout could overwrite each other's changes. Git worktrees
omit ignored dependencies and build state. Share a turn-scoped project snapshot and give
each general subagent a copy-on-write LayerFS workspace. Do not silently fall back to writing
the host if isolation fails. Read-only exploration can use the host project directly.

Compare the task result with both its base and the current host. Merge clean changes through
the file evidence mechanism and return conflicts to the parent. A dry run leaves a staged branch
for explicit apply or discard.

## Consequences

Historically tracked an upstream LayerFS build script and bundled native helpers. All LayerFS
build scripts, helpers, workspace isolation, and merge paths were removed under
[ADR-0041](0041-subagents-v2.md). See [task execution](../../apps/core/src/modules/task/index.ts).
