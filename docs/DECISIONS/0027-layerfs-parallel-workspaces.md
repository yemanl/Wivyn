# ADR-0027: Isolate parallel coding tasks with LayerFS

> **Accepted** Give project-bound general subagents separate writable workspaces.

## Decision

Concurrent writers in the host checkout could overwrite each other's changes. Git worktrees
omit ignored dependencies and build state. Share a turn-scoped project snapshot and give
each general subagent a copy-on-write LayerFS workspace. Do not silently fall back to writing
the host if isolation fails. Read-only exploration can use the host project directly.

Compare the task result with both its base and the current host. Merge clean changes through
the file evidence mechanism and return conflicts to the parent. A dry run leaves a staged branch
for explicit apply or discard.

## Consequences

Track the [upstream LayerFS branch](../../scripts/build-layerfs.ts) to pick up ongoing development.
Two builds may resolve different revisions. Record the actual commit from the build log when
comparing results or investigating regressions.

Packaging must include the native helpers. Cleanup must account for staged results as well as
completed and cancelled work. Workspace routing does not restrict the agent's general authority.
See [task execution](../../apps/core/src/modules/task/index.ts) and [merge tests](../../apps/core/src/modules/task/merge.property.test.ts).
