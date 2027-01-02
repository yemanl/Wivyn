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
Cancelling pending work or archiving the parent interrupts its active subagents, including children
started on earlier turns. The child remains available for follow-up. Core drains its processes on
interruption and before publishing a completed turn. Parent background jobs survive child cleanup.

`process_start` with `tty: true` runs a command on a PTY. Start an interactive shell to keep
its directory, exports and activated environment across turns. `write_stdin` sends characters
to that agent’s process ID, including Ctrl+C, or polls with empty input. Both tools wait up to
`yield_time_ms` for exit. The optional start `timeout` limits lifetime in seconds. Model reads
retain the head and tail of unread output independently of the window’s scrollback.
The process exit is evidence for the launch command only. Terminal input may mutate files.
Cancellation and archive close the conversation’s terminals. A restart reaps surviving groups
using the saved leader and start time. Foreground bash uses Pi’s streaming and spill handling
with a pinned lifecycle patch so group cleanup starts at shell exit even if descendants hold
stdio open. Cleanup sends TERM and allows two seconds before KILL.
Consult the outcome before presenting a request as stopped.

[Live state](../../apps/macos/WivynKit/Sources/WivynKit/ConversationLive.swift) belongs to the selected
conversation and connection generation. Reject old updates after a switch. Reattach on stream gaps
and reconcile the persisted transcript. [Recovery](../../apps/core/src/modules/conversations/recovery.ts)
reopens work even when the previous app never received a final event.

Internal Core modules use distinct durable admission paths matching their input provenance, never `pulse`
exploration conversations:

- [Telegram](../../apps/core/src/modules/channels/telegram.ts) relays owner messages through
  `conversations.create` / `conversations.submit` (owner provenance; `provenance` omitted on the wire).
- [Feishu](../../apps/core/src/modules/channels/feishu.ts) uses the same owner admission path. DMs
  pin the selected owner conversation. Each allowlisted group has a stable conversation ID derived
  from the app and chat. Only an owner mentioning the bot can submit there. Replies target the
  original message. Per-chat queues serialize events, and request IDs include the app, chat and
  message ID. Core retains the latest 2,048 receipt hashes across restarts. The SDK acknowledges
  events before model completion, so a crash before admission can lose a message.
- [Automations](../../apps/core/src/modules/automations/runner.ts) create or reuse owner-visible
  conversations via `conversations.create` and admit routine prompts through internal
  `conversations.admitRoutineTrigger`, recording durable `origin: 'routine'` metadata and custom
  `wivyn.routine-trigger` entries (projected with additive `provenance: { kind: 'routine', ... }` and
  `source` omitted).
- Background subagent completion reports use internal `conversations.admitInternalReport`, recording
  `origin: 'backgroundTask'` and `wivyn.task-report` entries (projected with both existing `source` and
  additive `provenance: { kind: 'backgroundTask', ... }`).

All delivery consumers read settled replies and structured tool results strictly for the admitted `requestId` through
`conversations.requestResult`, which returns an empty `reply` while pending and excludes rejected, cancelled and superseded
`onYield` candidate answers while preserving ordinary-turn narration before tool calls. Committed
assistant answers carry optional additive `answer: 'candidate' | 'final'` stage metadata on the wire
([ADR-0032](../DECISIONS/0032-feedback-provenance.md)).

[Completion evidence](../DECISIONS/0036-completion-evidence-and-evals.md) follows the latest placed
owner instruction. Each consumed steer starts a fresh evidence range. Core records shell commands,
exit results and edit order, including nested calls and shared subagent edits. A passing check can
become stale after another edit. A compound command can succeed without matching a requested check.
[Both gaps are observations](../DECISIONS/0042-observational-verification.md). They leave the
answer eligible for independent review and never trigger a retry or rejection on their own.

A missing required edit or unresolved owner question can trigger one continuation. Pi may skip it
when new input is waiting. If Pi abandons the continuation, the original answer stands. An explicit
failed review still rejects the candidate. Each projection reads durable feedback and task outcomes
again so a late failure or cancellation remains visible without a restart.
A precheck exception produces durable failed feedback. Recovery checks durable review and generation
outcomes even when Core exited before observing run end.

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

Subagents run as independent asynchronous child conversations controlled through Codex Multi-Agent V2
tools (`spawn_agent`, `send_message`, `followup_task`, `wait_agent`, `interrupt_agent`, `list_agents`)
([ADR-0041](../DECISIONS/0041-subagents-v2.md)).

- Subagents are addressed by hierarchical paths under `/root/<task_name>` in a tree-ready SQLite
  ledger (`tasks.sqlite`) and communicate through a tree-scoped durable mailbox (`subagent_mailbox`).
  PR 1 enforces single-level spawning (`/root` only); up to 3 subagents may be actively running per
  conversation tree while idle subagents remain reusable via `followup_task`.
  Recovery reads the last joined input's answer and retries unavailable reads. An independently
  executed follow-up keeps its own turn and report even if the preceding turn fails. Historical
  child messages inherit recoverable sender restrictions. Missing provenance suppresses outreach.
- [Project binding, worktree isolation, and promotion](../DECISIONS/0043-multiproject-subagents-and-promotion.md)
  use the same durable child identity. `spawn_agent.working_dir` selects a canonical existing
  directory, and optional `spawn_agent.isolation: "worktree"` creates an isolated detached
  `git worktree` (with macOS APFS CoW cloning of `node_modules`/`.build`/`target`, degrading safely
  when unsupported) and rejects non-Git directories without falling back to shared. Tools, project
  instructions and LSP lookup use the child's directory. Core records file and shell events in
  `subagent_file_changes`. Only edits in the parent's project affect its rewind and verification
  history. On completion, interruption, archive, shutdown, and startup recovery, clean worktrees
  are removed and pruned automatically while worktrees with uncommitted changes or new commits are
  retained on disk and reported explicitly. `task.promote` makes the existing child selectable;
  subsequent text turns reuse the mailbox and deliver results to the parent across restarts.
- **Child tool boundaries**: enforced independently via `SubagentDoc` across direct tools,
  `codemode`, and dynamic `addTools` (`rootOnly`, `waitsOnOwner`, memory writes blocked except
  `memory_recall`, and PR 1 single-level `spawn_agent`/`followup_task`/`interrupt_agent` restriction).
- **Conditional full fork (`fork_turns: "all" | "none"`)**: defaults to `"all"` — native Pi Durable
  history forking when parent and child share the same compatible model, portable sanitized context
  across providers, and explicit persisted `delegated_task` identity surviving compaction.
- **Waking & coalescing**: plain `send_message` never wakes an idle agent (using atomic `LiveDoc`
  checks and passive writes), while `FINAL_ANSWER` completions and errors wake an idle parent once
  via `admitInternalReport`, coalescing simultaneous completions.
  `interrupt_agent` aborts without emitting `FINAL_ANSWER`. After a crash, Core marks cancellation
  before Pi resumes. The child keeps its slot until the run, submissions and processes have settled.
- **Follow-ups and delivery**: Core records the outreach policy for each delegation before admission.
  Successful and failed turns retain the request IDs of all consumed instructions. Queued instructions
  that never entered the transcript do not contribute. Reports and further delegations inherit the
  delivery restrictions of every contributing turn and its prior child context. Core deduplicates
  notifications by report request and tracks briefing acknowledgments by agent and turn.

See [subagents V2 decision](../DECISIONS/0041-subagents-v2.md).
