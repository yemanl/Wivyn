# Shared contracts

Transcript `changes` items carry bounded per-turn paths and historical diffs plus an incomplete-coverage flag and optional explicit scope with skipped-version counts. See [contract](../../docs/CONTRACTS.md#per-turn-file-changes-wivyn-43).

`model-probe.ts` defines strict private v19 discovery and test envelopes, fixed safe errors and correlation validation. Settings status includes the effective file, environment or absent source. See [configuration](../../docs/FILE-CONFIGURATION.md).

`ConversationMetadata.project` carries nullable `{ cwd, branch }` display metadata, defaulting legacy absence to null. The fixed bridge adds `chooseConversationProject(conversationId)` and v2 updates add a project variant; Main alone supplies a non-null path. See [conversation projects](../../docs/CONTRACTS.md#conversation-projects-wivyn-26-and-wivyn-41).

`settings.ts` defines private v17 home configuration DTOs, a write-only model Key input, key-free model status, file skill metadata/instructions and Vine status. `validateSettingsReply` binds correlation and expected reply kind, and binds skill reads to the requested name. The fixed `SettingsBridge` exposes get/model/skill. See [file configuration](../../docs/FILE-CONFIGURATION.md).

Strict Zod runtime schemas define health, submission, durable admission, request outcome, and conversation snapshots with explicitly ephemeral progress. TypeScript types derive from those schemas. This package contains no Pi, provider, or database implementation. See [protocol](../../docs/CONTRACTS.md) for fields, retry semantics, limits, and reconnection.

`pnpm test` runs JSON roundtrip and rejection tests. `pnpm --filter @wivyn/accord build` emits JavaScript and declarations into ignored `dist/`. Development uses the `development` export condition to read source; compiled consumers use `dist/` after a root build.

Electron uses `DesktopRequestSchema`/`DesktopReplySchema` over the private worker port with a version, correlation UUID, and allowlisted operation. `DesktopBridge` is the narrow preload surface. `DesktopConversationSchema` pairs a durable snapshot with that conversation's retained ambiguous submission, without exposing Pi internals. Heartwood has no HTTP listener.

Issue #21 adds strict private v2 list/create/update/scoped-snapshot envelopes over the private worker port. Session metadata exposes public UUID/title/times/archive only; native IDs stay Engine-private. The main-only bridge list adds a nullable persisted selection UUID, and selection has its own validated main operation. `PendingJournalSchema` validates version-2 per-conversation unresolved inputs; a legacy single-v1 journal is still accepted by main. See [contract evolution](../../docs/CONTRACTS.md).

`DesktopSubmitResultSchema` validates either v1 admission or the narrow main-only `pending_journal_full` result (`admission: "not_attempted"`, `persisted: false`). Filesystem uncertainty cannot use that result. The main-only list also carries a nullable fixed selection warning. Shared submission and admission envelopes remain available over private IPC.


`memory.ts` contains canonical pure DTO/domain schemas, read/write port types and strict private v3 memory request/reply envelopes. Store code and renderer type exports share these definitions; no runtime or storage implementation moves into this package. Six fixed operations, bounds, source UUIDs, revisions and public errors are described in [private memory v3](../../docs/CONTRACTS.md#private-memory-v3-issue-27).


Issue #36 adds strict private v4 automatic_status / automatic_set envelopes and AutomaticMemoryPort; v1/v2/v3 stay compatible. Only enablement/status crosses this interface, never trusted extraction evidence or write decisions.


P1-004D re-exports canonical `skills.ts` and `activity.ts` through the stable package entrypoint. `capabilities.ts` defines strict private v5 aggregation and the fixed CapabilityBridge; v1–v4 remain supported. All production Engine/renderer consumers use package imports. File Action DTOs and decision operations were removed by WIVYN-33. The retained protocol includes bounded discovery/settings and a pinned attach-before-poll Activity handshake; [contracts](../../docs/CONTRACTS.md#private-capabilities-v5-p1-004d) define sizes and recovery meanings.


P1-005D exports pure Web/MCP/Tasks DTOs and strict private v6 `execution.ts` aggregation. Production imports use the compiled package rather than source-relative module paths. ExecutionBridge allowlists owner Web controls, MCP management, task create/list/get/cancel and verified task Activity attachment; it exposes no native/process/SQLite/provider-secret authority. See [private v6](../../docs/CONTRACTS.md#private-execution-v6-p1-005d) for byte bounds and unknown-outcome/restart semantics.


P1-006 Stage 0 exports `routines.ts`, `task-lifecycle.ts`, `inbox.ts` and
`proactive.ts`: strict pure v7 DTOs, safe errors, bounded paging and
`ProactiveClient`. Stage 0 prepared them; D now registers production private v7 below.
Existing v1-v6 and Task clients/schemas are unchanged. See the
[frozen contract](../../docs/P1-006-CONTRACT.md) for overflow/legacy behavior.

PR #68 review freezes read-only `routine_proposal_get`/`routine_proposal_page`
(and `proposal_view`/`proposals` replies), separate Routine/Action Inbox targets,
and `TaskSummary` pages/admission replies. Full text remains in task_detail and
result_get. Tests cover worst-case serialized JSON bytes at the maximum page size.


## P1-006D registered v7

Production private unions now include v7 and the fixed `PROACTIVE_REPLY_KINDS` map. Controlled read-only `routine_get`, `routine_capabilities` and `inbox_get` support saved-ID navigation and exact public capability review without list-membership assumptions. `task_admit` requires reviewed public selections; legacy v1–v6 TaskCreate/TaskView shapes remain compatible. `desktop-host.ts` holds separate Main-only host/lifecycle and bounded platform status envelopes; no generic renderer invocation is exposed. [Production protocol](../../docs/CONTRACTS.md#private-proactive-v7-p1-006d) defines bytes, correlation, provenance and retry semantics.

## Conversation pins v8 (Issue #83)

`conversation-pins.ts` defines strict private `pins_read`, desired-state
`pins_set` and revision-bound full-membership `pins_reorder` envelopes and the narrow `ConversationPinsPort`. Replies contain a safe monotone
revision, at most 32 unique public UUIDs and an optional literal-true manual-order
marker, or a fixed error code. T-13 / Issue #136 adds `pins_conflict` for stale
revision/membership without changing existing read/set semantics. Both wire
directions are capped at 4,096 UTF-8 bytes. No native handle, provider field, toggle,
HTTP extension or model operation is exported. Desktop unions accept v8 alongside
unchanged v1–v7 schemas. Default-discovered contract tests cover malformed/extra
fields, duplicates, oversized sets, revision bounds and version isolation.
See [semantics](../../docs/CONTRACTS.md#private-conversation-pins-v8-issue-83) and
validation limits.

## Private instruction inspection v9 (Issue #89)

`skill-inspection.ts` exports strict request/reply schemas and
`validateSkillInstructionsReply`, additive to Desktop v1–v8. The sole operation
`skill_instructions_get` takes `{id:SkillId}` and returns the existing canonical
`SkillInstructionsSchema`, requiring enabled metadata and exact requested ID.
Correlation, reply kind and complete serialized UTF-8 envelopes are checked;
requests allow 4,096 bytes and replies 131,072. The fixed public errors are
`invalid_request`, `skill_unavailable` and `runtime_unavailable`.
`CapabilityBridge.readSkill(id)` exposes this read only. The existing Skills DTO,
loader limits, model tools and enablement schemas are unchanged. Contract tests
cover strictness, legacy envelopes, escaped byte budgets and malformed/mismatched
replies. See the [v9 protocol](../../docs/CONTRACTS.md#private-skill-instruction-inspection-v9-issue-89).

## Filtered Inbox pages v10 (Issue #91)

`inbox-filter.ts` exports strict additive request/reply/page schemas, the input
type and `validateInboxFilteredReply`. Only `inbox_page_filtered` is accepted;
both booleans default false, limit defaults 16 with maximum 32, and cursors remain
bounded to 512 units. Full requests are capped at 4,096 serialized UTF-8 bytes;
replies retain the proactive 4,000,000-byte ceiling and fixed safe errors.
Correlation, kind and row filter membership are revalidated at private boundaries.
`ProactiveClient.inboxFiltered` is the only added client method. Legacy v7 DTOs
and v1–v9 envelopes keep their shapes. Default contract tests cover isolation,
strict/coerced/extra inputs, malformed/correlated replies and escaped/UTF-8 bounds.
See [protocol](../../docs/CONTRACTS.md#private-filtered-inbox-pages-v10-issue-91).

## Filtered routine pages v11 (Issue #93)

`routine-filter.ts` adds only `routine_page_filtered` and
`ProactiveClient.routinesFiltered(input)`. Strict input has `activeOnly` default
false, optional cursor (1–512 units) and limit default 16 / maximum 32. Existing
`PublicPage<Routine>` replies require request correlation, expected kind, no more
than the requested number of items and active status when requested. Complete
UTF-8 envelopes retain 4,096 request / 4,000,000 reply byte caps and fixed proactive
errors. Desktop unions accept v11 alongside unchanged v1–v10 and legacy v7 pages.
See [protocol](../../docs/CONTRACTS.md#private-filtered-routine-pages-v11-issue-93).

## Task confirmation custody v12 (Issue #99)

`task-confirmations.ts` exports the complete reviewed v7 admission, strict
version-1 custody journal, public summary binding, additive v12 comparison and
fixed Main custody request/reply schemas. Complete UTF-8 bounds, correlation and
exact returned review checks apply; no native handle or permission fingerprint
crosses the boundary. Production supplies the optional additive
`ProactiveClient.confirmations` object; old private client implementations retain
compatibility. V1–v11 and old task records keep their shapes. See the
[v12 semantics](../../docs/CONTRACTS.md#private-task-confirmation-custody-v12-issue-99)
and validation limits.


The additive Main-only v12 custody `confirm` operation returns a strict summary or
an exact-review-bound preflight result proving `admission: "not_attempted"` and
`persisted: false` for `confirmation_full`. Preload validates correlation/kind and
the original complete review before reporting the fixed rejection. V7's existing
schemas/error set and the public `ProactiveClient.admit` summary return type are
unchanged; persistence/forward uncertainty remains an error without that proof.

## Exact occurrence inspection v13 (Issue #115)

`occurrence-get.ts` exports strict request/input/value/reply schemas and
`validateOccurrenceGetReply` through the existing entrypoint. The only input is
the public conversation/routine/occurrence UUID triple; both full envelopes have
4,096-byte UTF-8 limits, fixed proactive failures and exact correlation/kind/binding
checks. Desktop unions add v13 without changing v1–v12. Optional legacy-client
`ProactiveClient.occurrence` has explicit unsupported behavior; production supplies
it. [Protocol and read-only authority](../../docs/CONTRACTS.md#private-exact-routine-occurrence-v13-issue-115).

## Exact Run now custody v14 (Issue #119)

`run-now-requests.ts` exports the strict public tuple and Main-generated capture
entry, bounded summary/journal schemas, accepted-or-absent comparison, additive
private v14 `run_now_compare`, fixed Main custody operations/replies/errors and
request-bound validators. The file allows 65,536 complete UTF-8 bytes; custody
envelopes allow 32,768 and worker comparison envelopes 4,096. Comparison must echo
the exact tuple; accepted proof must contain a valid original run-now occurrence
acknowledgement. No native handle, permission fingerprint or current capability
definition crosses this boundary. V1-v13 retain their existing shapes. See the
[v14 protocol](../../docs/CONTRACTS.md#private-run-now-custody-and-exact-comparison-v14-issue-119).

## Composer v18 (WIVYN-39)

`composer.ts` defines strict conversation-bound read and model-selection envelopes, a key-free configured-model list, native-context usage telemetry, byte limits, and the fixed `ComposerBridge`. The selected model uses the existing runtime configuration and never crosses as a provider object. See [protocol](../../docs/CONTRACTS.md#composer-v18-wivyn-39).

## Transcript v2 (WIVYN-36)

`transcript.ts` defines the paged transcript that replaced the snapshot's `requests`: the `turns` ledger, ordered `items` (message, reasoning, tool, error, partial) with a `live` marker, and `page.before` for older pages. The desktop `snapshot` operation takes an optional `page`; the v1 root snapshot operation is gone. See [Transcript v2](../../docs/CONTRACTS.md#transcript-v2-wivyn-36).
