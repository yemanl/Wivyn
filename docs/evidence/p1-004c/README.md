# Issue #46 — standalone Agent Activity and Streaming

Draft module delivery for [Issue #46](https://github.com/Yeman-sker/Wivyn/issues/46),
under the frozen [Issue #43 contract](https://github.com/Yeman-sker/Wivyn/issues/43).
Base: latest merged main at start, `15c39b66e3fd726598a09a9f9db4e2c5adbeaf8a`.
Branch: `feat/46-agent-activity`, isolated `Wivyn-agent-c` worktree.

This module observes real Pi Durable state. It has **not been wired into the
Desktop window**. The sequential Integrator owns observer authorization, private
transport, mounting, final exports/build discovery, shared docs and Desktop
acceptance. Shared files remain untouched as required by #43. In particular,
`docs/STATUS.md` still truthfully describes the merged product without streaming.

## Architecture and installed API evidence

Pinned installed `@earendil-works/pi-durable` **1.2.0** declarations and JavaScript
were inspected in `dist/harness/{types,view,live,tool,generation,inbox}`,
`dist/entries`, `dist/types`, and `dist/session/observation`. Context7's upstream
README corroborates the findings; installed code is the version authority.

- `Conversation.viewState(context)` is a disposable read-only Chord mount of
  active entries and built-in docs. Tests compare its real projection with a
  delivered native watch frame, then dispose it.
- `Conversation.watch(context)` atomically acquires an initial immutable view
  and buffers later frames until `start`. Callbacks run serially. It retains
  up to 100 undelivered frames; overflow replaces them with a latest-value
  root replacement operation. `closed` reports termination. `stop()` detaches
  observation, without aborting model execution.
- `pi.live.generation.message` holds **committed throttled partials** of the
  current provider attempt. Their persistence does not make them final answers.
  Generation clears/replaces them on retries, tool rounds, completion or abort.
- `pi.live.tools` and `nestedTools` expose actual pending/running/done slots.
  Tool entries retain committed result messages after live slots disappear.
  A terminal ToolTask has `state.status = terminal` and a distinct outcome;
  tests inspect a genuine `pi.tool` completed outcome.
- Finality requires `tx.submissionByRequest(nativeId, requestId)` to be a native
  input with `status = done`, referencing a `pi.assistant` entry. A terminal
  provider message or submission ACK alone is insufficient. Failed/unanswered
  and aborted receipts become fixed public states.

[projection.ts](../../../apps/engine/src/activity/projection.ts) derives a small
privacy-safe projection from an exact native view plus bounded submission reads.
These use an ordinary **read-only native commit callback**, not new persisted
state. The adapter never configures, resumes, submits, cancels, executes tools,
or writes documents. It adds no database, scheduler, polling daemon or event log.

Receipt reads can be newer than a queued watch frame. An answer is withheld until
that frame contains its entry or a later entry. For reset/compaction, the adapter
can then recover an older answer through `tx.entry()` after checking entry kind
and conversation ownership. This avoids promoting a newer receipt into an older
frame while preserving answers removed from the active context. Missing or
unexpected receipts remain pending; the canonical conversation snapshot remains
the full authoritative history.

[stream.ts](../../../apps/engine/src/activity/stream.ts) attaches one native watch
per independent subscriber. It buffers eight validated projection events, then
drops the pending suffix and seals it with `resync_required`. No observer controls
another conversation or the Agent lifecycle. A close during an asynchronous
projection prevents that projection from publishing into the retired attachment.

## Activity event contract

The canonical [activity.ts](../../../packages/contracts/src/activity.ts) contains
strict runtime Zod schemas, inferred types and the bounded parser. It imports no
Pi, provider, Node or database implementation.

| Field | Meaning |
| --- | --- |
| `schemaVersion: 1` | Independent activity DTO version; does not amend existing Desktop envelopes |
| `conversationId` | Engine-verified public conversation UUID, never the native numeric ID |
| `streamId` | Random UUID for this attachment, pinned by the client before consuming events |
| `seq` | Positive safe integer, strictly increasing per attachment; initial snapshot is 1 |
| `snapshotGeneration` | Random UUID for the initial full snapshot; constant for its attachment |
| `kind: snapshot` | Initial authoritative bounded projection at native watch attachment |
| `kind: update` | Full replacement projection, never token append instructions |
| `kind: resync_required` | Terminal instruction: overflow, upstream replacement or unavailable |

Each projection contains run status (`idle`, `queued`, `running`, `tools`,
`retrying`, `failed`, `cancelled`), optional provisional text, safe tools, recent
request outcomes and a `windowed` notice. Cancellation is display-only. Run status
means native persisted execution state, not a guarantee of active provider I/O;
Integrator should pair it with existing provider/worker readiness.

Tool status is pending/running/completed/failed/unavailable. Completion uses the
native result's error flag, or nested summary. A done slot without evidence of a
result is **unavailable**, never invented success. Names are a fixed enum of
existing read/memory tools; unknown/model-controlled names become `tool`. Public
tool identities hash native task IDs or local slot identity; raw call IDs, paths
and arguments never cross the boundary. Pending slots may acquire a different ID
when the runtime allocates their task. These are projection row keys, not durable
replay cursors. Tool state can disappear between coalesced observations; the
module does not invent unseen starts or guarantee a complete tool history.

Bounds: 8,192 UTF-16 code units per visible text, 16 recent admission IDs,
32 tool rows, eight queued events, 1,000,000 serialized UTF-8 bytes per event.
Each text has an explicit `truncated` flag; `windowed` indicates omitted history.
The upstream view can still contain a full active transcript: these bounds cover
Wivyn's projection and delivery queue, not upstream storage/view memory.

## Reconciliation and privacy

[reducer.ts](../../../apps/renderer/src/features/activity/reducer.ts) pins both
conversation and stream before accepting snapshots. It ignores other
conversations/streams and duplicate/older sequences. A gap, generation mismatch,
malformed message, update before snapshot, or explicit resync marks the attachment
stale and clears provisional text. Disconnect does the same. Committed answers
remain visible; cached tool/pending states are labelled last observed. After
staleness, even an old snapshot cannot reactivate the attachment.

Recovery always acquires a **new stream and snapshot**. There is no historical
replay, durable cursor, exactly-once delivery or gap repair by appending old text.
Sequence numbers count this adapter's observations, not provider tokens/native
commits. Native root replacement is explicitly surfaced as resync even though it
contains a usable full view, so skipped activity cannot look continuous.

Only assistant `text` blocks are selected. System/user prompts, reasoning/thinking,
model/tool arguments, tool output/results/details/diagnostics, provider metadata,
retry errors, internal task data and native failures are never copied. Known
credential/root values supplied by Engine are replaced (including a streaming
suffix that is only a prefix of a known secret). Conservative patterns also mask
URLs, absolute Unix/Windows/UNC paths, common credential forms and unsafe control
characters. Unknown tools and failures receive fixed labels.

This filtering is defense in depth, **not general semantic secret detection**.
Assistant text can quote arbitrary user/private content; obfuscated or unknown
secret values cannot be identified reliably. Engine must supply current known
credentials and roots, use the private authorized transport, and preserve
existing model-provider/data disclosure. No redaction claim extends to private
SQLite history or provider data. Never log projections or attach real transcripts
to evidence. All test data here is synthetic and offline.

[ActivityView.tsx](../../../apps/renderer/src/features/activity/ActivityView.tsx)
renders untrusted text through React text nodes, never HTML/Markdown evaluation.
Provisional and committed answers have distinct labels. A polite status region,
native lists and wrapping preserve accessibility. There is no animation, timer,
auto-focus, scroll write, command button or global state; reduced motion is the
default behavior. Parent scroll/focus and independent conversation state remain
under the Integrator's control. Token changes are not an assertive live region.

## Integrator instructions

1. Resolve the selected public UUID to its already-authorized ownerless native
   conversation in Engine. Never accept native IDs, request IDs or redaction
   values from renderer. Supply `ProjectionSource` with that handle, public UUID,
   Engine-owned recent admission IDs in chronological order and known `secrets`.
   The module slices the last 16 IDs; supplying more sets `windowed`.
2. Call `attachActivity(source, context)` with a subscription-lifetime context,
   independent of Agent execution. Return its `streamId` and
   `snapshotGeneration` in a validated private attach reply. Pin the stream using
   `beginActivity` before draining `next()`. Buffer/send the first snapshot only
   after the receiver is ready; avoid a push-before-handshake race.
3. Each `next()` returns one already-validated event, or null when ended. Keep
   downstream IPC bounded as well; an eagerly drained Engine mailbox cannot
   bound an unrelated unbounded transport queue. Main/preload must validate
   sender/frame/URL, schema and raw byte limits before decoding and publishing.
   `parseActivityEvent` is a second check on decoded values. Do not add HTTP
   endpoints or generic renderer IPC.
4. Apply `reduceActivity` to incoming events. Null/disconnect/worker loss or
   resync requires `disconnectActivity`/fresh attachment; ignore old callbacks
   using the pinned ID. Mount `ActivityView` in a conversation-keyed parent.
   Reconcile the existing full conversation snapshot separately for complete
   transcript/history and readiness. No admission ACK becomes a final answer.
5. Stop the old attachment with `close()` or its subscription context on
   conversation switch/window destruction. This only stops observation; held
   model work in that conversation continues. Avoid retaining retired client
   states/transport queues indefinitely. Clean up on shutdown.
6. Add canonical activity re-exports/version negotiation to contracts and switch
   local source imports to `@wivyn/contracts` before wiring Engine production
   entrypoints. Local relative imports keep this standalone branch typechecked
   without editing the forbidden aggregator. Engine's production `rootDir: src`
   requires package imports once these files join its entrypoint dependency graph.
7. Add the nested activity test globs below to the shared test script. The frozen
   package script explicitly enumerates existing folders and cannot discover the
   new C-owned folders. No path satisfies both default discovery and the exclusive
   footprint; this branch uses explicit discovery without modifying manifests.
8. Update shared STATUS/contracts/security/architecture docs and run actual
   Electron activity acceptance, including selected-conversation switching,
   reconnect/restart, focus/scroll and reduced-motion/assistive behavior. Existing
   Electron regression success is not new activity UI acceptance.

## Verification

See [verification.md](verification.md) for commands, environment, results and
limitations. The tests run actual pinned Harness/SQLite, a held local SSE provider,
and held real ToolTasks. They do not simulate a typing animation or a runtime.
