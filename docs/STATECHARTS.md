# Core Statecharts

Canonical state machines for Wivyn's three stateful engines. Each diagram mirrors the real transition guards enforced by Core and `WivynKit` (and exercised by the seeded property-based tests).

See [ARCHITECTURE](ARCHITECTURE.md) for module ownership and [PROTOCOL](PROTOCOL.md) for wire contracts.

## 1. Conversation Turn, Live Activity & Rewind Lifecycle

Owned by `apps/core/src/modules/conversations/` (`index.ts`, `submit.ts`, `fork.ts`, `recovery.ts`) and tracked on macOS by `SessionGenerationFence` + `ActivityStreamTracker` + `TranscriptState` in `WivynKit`.

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Queued: "conversations.submit (idempotent requestId)"
  Queued --> Running: "Pi Durable run admitted"
  Running --> Tools: "tool_call emitted"
  Tools --> Running: "tool_result recorded"
  Running --> WaitingOwner: "ask_owner emitted"
  WaitingOwner --> Running: "conversations.answer"
  Running --> Retrying: "transient model error"
  Retrying --> Running: "backoff elapsed"
  Running --> Completed: "final assistant message persisted"
  Tools --> Cancelled: "conversations.cancel (cascades children & bg procs)"
  Running --> Cancelled: "conversations.cancel"
  WaitingOwner --> Cancelled: "conversations.cancel"
  Running --> Failed: "terminal model/runtime error"
  Completed --> Idle: "snapshot settled"
  Cancelled --> Idle: "snapshot settled"
  Failed --> Idle: "snapshot settled"

  Idle --> Forked: "conversations.fork (inclusive after turn, no file changes)"
  Idle --> RewoundFork: "conversations.rewind (exclusive before turn + restore files + optional mind erase)"
  Forked --> Idle
  RewoundFork --> Idle
```

Key invariants locked in tests:
- `SessionGenerationFence`: every connection restart or conversation switch strictly increments `selection`; all older tokens are permanently rejected.
- `ActivityStreamTracker`: accepts `snapshot` only at `lastSeq == 0`, requires strict `seq == lastSeq + 1` with matching `snapshotGeneration`, ignores foreign streams, and clears `projection` with `.resyncRequired` on any gap or mismatch.

## 2. Continuous Mind Pulse, Sleep & Exploration Lifecycle

Owned by `apps/core/src/modules/pulse/` (`index.ts`, `sleep.ts`, `exploration.ts`, `presence.ts`), coordinated across `memory`, `emotion`, and `self` via the single SQLite mind journal ([ADR-0022](DECISIONS/0022-mind.md)).

```mermaid
stateDiagram-v2
  [*] --> Booting
  Booting --> Awake: "startup verify & truth-tree ready"
  Awake --> Introspecting: "settled turn queued (non-blocking)"
  Introspecting --> Awake: "episode + appraisal committed"
  Awake --> Sleeping: "idle >= 10m & (dayCrossed or pressure >= 3) OR manual pulse.sleep"
  Sleeping --> Phase1Consolidation: "unconsolidated episodes + verbatim quotes"
  Phase1Consolidation --> Phase2Review: "self & relationship review"
  Phase2Review --> Phase3EmotionDecay: "baseline drift & decay"
  Phase3EmotionDecay --> Phase4Presence: "compose waking line (if warranted)"
  Phase4Presence --> Awake: "journal committed; sleep complete"
  Awake --> Exploring: "open curiosity & token budget remaining"
  Exploring --> Awake: "sandbox exploration turn persisted (read-only conversation)"
  Awake --> RewindingMind: "rewind.after with eraseMind=true"
  RewindingMind --> Awake: "derived rows replayed & context edits applied"
```

## 3. LayerFS Parallel Subagent Workspace & 3-Way Merge Lifecycle

Owned by `apps/core/src/modules/task/` (`index.ts`, `workspace.ts`, `stage-sync.ts`, `merge.ts`, [ADR-0027](DECISIONS/0027-layerfs-parallel-workspaces.md)).

```mermaid
stateDiagram-v2
  [*] --> TurnIdle
  TurnIdle --> BaseSnapshotted: "first general subagent in turn (APFS clone + LayerFS project init)"
  BaseSnapshotted --> WorkspaceMounted: "fork branch + loopback NFS mount"
  WorkspaceMounted --> RunningSubagent: "tool paths remapped inside mountPath"
  RunningSubagent --> DiffCollected: "subagent settles; diff workspace vs base"
  DiffCollected --> HostApply: "mode == apply"
  DiffCollected --> StagedBranch: "mode == dry_run (kept until action apply/discard)"
  StagedBranch --> HostApply: "task(action: apply)"
  StagedBranch --> Unmounted: "task(action: discard)"
  HostApply --> CleanMerged: "no host conflict OR clean 3-way merge via changes.applySubagentChanges"
  HostApply --> ConflictReported: "divergent overlap; conflict preview returned to parent without overwriting"
  CleanMerged --> Unmounted: "unmount loopback NFS & release workspace"
  ConflictReported --> Unmounted: "unmount loopback NFS & release workspace"
  Unmounted --> TurnIdle: "turn settles; prune temporary branches"
```

Key invariants locked by seeded property tests ([merge.property.test.ts](../apps/core/src/modules/task/merge.property.test.ts)):
- `threeWayMerge` satisfies identity (`merge(b, x, b) == x`), idempotence (`merge(b, x, x) == x`), and commutativity on disjoint hunks (`merge(b, a, c) == merge(b, c, a)`).
- Divergent overlapping hunks always return `{ ok: false }` with standard conflict markers and never silently drop either subagent's edit.
- `remapHostPathToWorkspace` maps every path inside `projectCwd` (normalizing `/private/tmp` vs `/tmp`) strictly inside `mountPath`.
