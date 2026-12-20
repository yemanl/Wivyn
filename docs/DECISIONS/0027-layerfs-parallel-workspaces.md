# ADR-0027: LayerFS 2.0 native workspaces for parallel subagents

> **Accepted** Isolated parallel workspaces.

- Status: Accepted
- Date: 2026-11-21

## Context

`task` (`kind: "general"`) allows Wivyn to run multiple execution subagents in parallel within one turn. Running concurrent mutating subagents directly against the host project directory risks interleaved writes, dirty build state and clobbered edits. Git worktrees isolate tracked files, but omit `.gitignore`d dependencies and build caches (`node_modules`, `.build`), forcing repeated installs/rebuilds per subagent.

## Decision

1. **Single isolation engine (`layerfs_v2_0_0`, native macOS loopback NFS)**: Every `general` subagent in a project-bound conversation runs in its own LayerFS 2.0 `native` workspace (no fallback to unisolated host execution or git worktrees). `explore` subagents remain read-only directly against the host project directory.
2. **Turn-scoped shared snapshot**: Concurrent `general` subagents within the same parent turn share one APFS clone-staged LayerFS project snapshot and sandbox (stripping Unix sockets/FIFOs such as `.git/fsmonitor--daemon.ipc` before `project init`), each mounting its own CoW branch workspace under a short `/tmp/wivyn-lfs/<tag>/` home so loopback NFS paths stay below macOS `MNAMELEN`.
3. **Auto-merge clean edits + surface conflicts**: On subagent completion, non-ignored workspace changes (excluding `.git/`, `.build/`, `.DS_Store`) are committed to the branch. Non-conflicting edits are applied atomically to the host project through `changes.applySubagentChanges` (preserving baselines, POSIX modes, `viaSubagent` attribution and `rewind` support). Concurrent edits to the same path are never silently overwritten; conflict files and previews are returned to the parent agent and recorded in `TaskDetails.conflictFiles`.
4. **Bundled binaries**: `layerfs` and `layerfs-daemon` are built from pinned `layerfs_v2_0_0` (`pnpm layerfs:build`), bundled inside `Wivyn.app/Contents/Resources/bin/` beside `node`, signed inside-out, and audited by `auditBundleClosure`.

## Consequences

- Parallel subagents reuse full `node_modules` and `.build` caches with sub-second workspace mount times and zero Docker dependency on macOS.
- All existing Wivyn tools (`read`, `write`, `edit`, `grep`, `find`, `lsp`, `bash`) operate transparently inside the mounted workspace via Pi Durable's per-conversation `cwd`.
- Every workspace and sandbox is torn down on subagent completion, abort or core shutdown.
