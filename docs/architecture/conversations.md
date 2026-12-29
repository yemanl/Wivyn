# Conversations and turn ownership

A conversation ID identifies a history. A request ID identifies a durable submission within that
history. A wire ID lasts for a single call. Reuse the submission and its request ID when retrying a
lost reply. Reusing that ID for different content can produce `request_id_conflict`.

## Follow one turn

```mermaid
sequenceDiagram
    participant UI as Native app
    participant C as Core
    participant P as Pi Durable
    UI->>C: conversations.submit
    C->>P: Admit with request ID
    C-->>UI: Admission
    UI->>C: activity.attach
    loop While active
        UI->>C: activity.poll
        C-->>UI: Live projection or updates
    end
    opt Owner input requested
        UI->>C: ask.answer
    end
    C-->>UI: conversations.changed
    UI->>C: conversations.snapshot
    C-->>UI: Durable history and queue
```

The drawing shows the normal path. Notifications can race replies. [Admission](../../apps/core/src/modules/conversations/submit.ts)
and answer settlement are distinct. During a run, `followUp` queues work and `steer` requests a change
of direction. [Dequeue](../../apps/core/src/modules/conversations/queue.test.ts) can remove a pending
request while leaving the active turn alone. `conversations.cancel` stops work at conversation scope.
Consult the outcome before presenting a request as stopped.

[Live state](../../apps/macos/WivynKit/Sources/WivynKit/ConversationLive.swift) belongs to the selected
conversation and connection generation. Reject old updates after a switch. Reattach on stream gaps
and reconcile the persisted transcript. [Recovery](../../apps/core/src/modules/conversations/recovery.ts)
reopens work even when the previous app never received a final event.

Internal Core modules use distinct durable admission paths matching their input provenance, never `pulse`
exploration conversations:

- [Telegram](../../apps/core/src/modules/channels/telegram.ts) relays owner messages through
  `conversations.create` / `conversations.submit` (owner provenance; `provenance` omitted on the wire).
- [Automations](../../apps/core/src/modules/automations/runner.ts) create or reuse owner-visible
  conversations via `conversations.create` and admit routine prompts through internal
  `conversations.admitRoutineTrigger`, recording durable `origin: 'routine'` metadata and custom
  `wivyn.routine-trigger` entries (projected with additive `provenance: { kind: 'routine', ... }` and
  `source` omitted).
- Background subagent completion reports use internal `conversations.admitInternalReport`, recording
  `origin: 'backgroundTask'` and `wivyn.task-report` entries (projected with both existing `source` and
  additive `provenance: { kind: 'backgroundTask', ... }`).

All delivery consumers read settled replies and structured tool results (such as a `code_dry_run`
automation's staged LayerFS branch from `task` tool details) strictly for the admitted `requestId` through
`conversations.requestResult`, which returns an empty `reply` while pending and excludes rejected, cancelled and superseded
`onYield` candidate answers while preserving ordinary-turn narration before tool calls. Committed
assistant answers carry optional additive `answer: 'candidate' | 'final'` stage metadata on the wire
([ADR-0032](../DECISIONS/0032-feedback-provenance.md)).

[Completion evidence](../DECISIONS/0036-completion-evidence-and-evals.md) follows the latest placed
owner instruction. Each consumed steer starts a fresh evidence range. A requested repair and
verification need an observed edit followed by a passing check. Explicit checks must match the
requested commands. Help and collection modes cannot prove success. A failed concurrent attempt
needs a later retry. Shell observations include tracked files that change or become unreadable
before a timeout. A precheck exception produces durable failed feedback. Pi may skip the single continuation when new input is waiting. A candidate with a
remaining evidence gap then settles as failed. Recovery checks durable review and generation outcomes
even when Core exited before observing run end.

When a final model response ends at the output token limit (`stopReason: "length"`), Core derives the
turn status as `failed` rather than `answered` across snapshots, live activity and `requestResult`
([truncation](../../apps/core/src/runtime/completion-errors.ts)). Plain text truncation keeps the generated
text visible as a `partial` item; an incomplete tool call is never executed and is projected as a failed
tool item while earlier completed tool results in the same turn remain intact.

## Waiting for an answer

[Ask](../../apps/core/src/modules/ask/index.ts) commits the answer by conversation and call ID
before waking the tool. Repeating the same answer is safe. Changing it returns
`answer_conflict`. A first answer requires a currently waiting call, including after restart.
Stopping the turn cancels the wait. Questions resolve intent and do not gate tool use.

## Fork and rewind

- `conversations.fork` branches **after** the chosen settled turn. It preserves context and leaves files alone.
- `rewind.preview` examines the chosen turn **and subsequent turns**. Compare current content to the
  expected post-state, distinguish missing evidence from external edits and account for running processes.
- `rewind.apply` uses the preview token and conflict choices to restore tracked files and branch **before**
  that turn. A stale preview needs another inspection. File operations and the conversation store cannot
  share one transaction.
- Learned state survives by default. Explicit `eraseMind` requests [mind compensation](mind.md#reversal-and-forgetting).
  Shell commands, background jobs and remote side effects can exceed the available evidence.

See [file evidence](../../apps/core/src/modules/changes/index.ts) and [rewind coordination](../../apps/core/src/modules/rewind/index.ts).

## Child work

Exploration uses read-only tools. Project-bound general subagents use isolated LayerFS workspaces.
A three-way merge compares the shared base, child result and current host content. Disjoint changes
can merge. Conflicts return to the parent. For competing solutions, batch general tasks with
`mode: "dry_run"`, compare results and explicitly apply or discard each staged branch.
Core stores the workspace branch and mount with each child. After restart, an uncommitted mount
cannot be reconstructed from a new fork. Core interrupts the batch if its original workspace is lost.
This covers workspace edits only. Commands can still affect external files and services.

Without a project, general tasks edit directly. A dry run requires a project and a general task.
Core rejects the whole batch before starting children if any item violates this requirement.
See [workspace policy](../DECISIONS/0027-layerfs-parallel-workspaces.md)
and [merge properties](../../apps/core/src/modules/task/merge.property.test.ts).
