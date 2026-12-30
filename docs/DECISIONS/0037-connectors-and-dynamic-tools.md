# ADR-0037: Personal-Agent connector subsystem, dynamic tool discovery, and cross-module health and event integration

> **Accepted** Refactor `apps/core/src/modules/mcp/` directly into a Personal-Agent connector subsystem with a six-state health machine, connect-time `${VAR}` secret indirection and redaction guards, static three-tool on-demand discovery and execution (`connector_status`, `connector_discover`, `connector_call`) replacing global MCP tool registration and `tool_call`, safe single schema-refresh retry rules, inbound MCP notification bridging into M4 `automations`, and change-detected connector health summaries in M6 `proactivity` briefings—with zero approval/permission gates, zero plugin manager, zero new SQLite databases, and zero legacy compatibility shims.
>
> **Note (ADR-0041)**: Plan mode (`allowInPlan`, `mutatesState`, `isExploreSafe`, and read-only planning dispatch checks) referenced below was removed under [ADR-0041](0041-subagents-v2.md). Connector `isReadOnlyTool` classification remains active for safe schema-refresh retries.

## Context

Wivyn's current [`mcp` module](../../apps/core/src/modules/mcp/index.ts) connects to stdio and Streamable HTTP servers configured in `<home>/mcp.json`, lists their tools, and registers one deferred `ModuleTool` (`mcp_<slug>_<tool>`) per remote tool alongside `tool_search` and `tool_call`. As Wivyn evolves into a daily Personal-Agent harness (building on M2 background tasks in [ADR-0031](0031-background-task-ledger.md), M3 provenance in [ADR-0032](0032-feedback-provenance.md), M4 routines in [ADR-0033](0033-routines.md), M5 typed memory in [ADR-0034](0034-typed-memory.md), M6 proactivity and briefings in [ADR-0035](0035-proactivity-and-briefings.md), and M7 completion evidence and offline evals in [ADR-0036](0036-completion-evidence-and-evals.md)), this design has five structural limits:

1. **Coarse binary health and blind error surfacing**: [`McpServerSchema`](../../packages/protocol/src/modules/models.ts) exposes only `status: 'connected' | 'failed'` with an optional freeform `error`. Missing credentials, transient disconnects, stale tool schemas, and hard spawn failures all collapse into `'failed'`, with no `lastCheckedAt`, `lastLatencyMs`, `schemaVersion`, or structured `authHint`.
2. **Plaintext credentials in `mcp.json` and zero redaction guards**: Users must paste raw API keys and `Authorization` headers into `mcp.json`, and neither tool outputs nor connection error messages scrub resolved secrets before returning them to the model, transcript, or UI.
3. **Global MCP tool-registry churn and context bloat**: Every connected server dynamically registers N `mcp_<slug>_<tool>` entries via `ctx.replaceTools(buildTools())`. Searching loads full JSON Schemas into `AgentDoc.modelTools` for the remainder of the conversation, and connect/disconnect events mutate the registered tool table (risking prompt-cache `prefix_drift`). Meanwhile, `tool_search` is conflated across both MCP tools and built-in deferred tools (`schedule_*`, `automation_*`, `telegram_send`, `proactivity_ledger`).
4. **No schema-drift handling or safe retry policy**: Calling a tool after a remote server updates its schema or drops its transport fails with an opaque error (`mcp_unavailable` or raw JSON-RPC error). There is no pre-dispatch argument validation, no error classification, no bounded output truncation, and no explicit rule distinguishing safe pre-dispatch / read-only refreshes from unsafe mid-flight retries of non-idempotent mutations.
5. **No cross-module bridge to M4 routines or M6 briefings**: Inbound MCP notifications (`notifications/resources/updated`, `notifications/tools/list_changed`, etc.) are discarded instead of entering M4 [`automations`](../../apps/core/src/modules/automations/index.ts), and `mcp` exposes no typed `ModuleApis['mcp']` so M6 [`proactivity`](../../apps/core/src/modules/proactivity/index.ts) briefings cannot surface `needs_auth`, `degraded`, or `error` connectors.

This ADR defines Milestone M8 while strictly preserving all invariants in [`AGENTS.md`](../../AGENTS.md):

- **No permission or approval layers** ([ADR-0014](0014-v2-architecture.md)): Connector tools act directly with the owner's authority. Never add approval cards, risky-action confirmation gates, or draft-before-send approval UI.
- **No plugin manager** ([Extensions](../../docs/architecture/extensions.md)): Connectors remain configured directly in `<home>/mcp.json` (mode `0600`). Installed plugin directories stay ignored.
- **No compatibility layers**: Delete `mcp_<slug>_<tool>` global tool registration, `tool_call`, and the binary `'failed'` status enum directly, and refactor all Core, protocol, Swift, and test callers in the same change.
- **No new SQLite databases** ([ADR-0019](0019-native-core.md)): `<home>/mcp.json` remains the sole connector configuration file. Live connector health and tool catalogs stay in memory; event audit/dedup stays in `automations.sqlite` and briefing change versions stay in `proactivity.sqlite`.
- **Core personal-agent harness focus**: Telegram remains low priority; connector events and health summaries inherit existing M6 channel routing automatically without Telegram-specific changes.

## Decision

Milestone M8 refactors `apps/core/src/modules/mcp/` into a structured Personal-Agent connector subsystem, moves built-in deferred tool discovery (`tool_search`) into `apps/core/src/modules/tools/`, updates `@wivyn/protocol` and generated Swift bindings cleanly, bridges connector events to M4 `automations`, integrates connector health into M6 `proactivity` briefings, and adds an offline deterministic evaluation scenario to `pnpm eval:harness`.

### 1. Connector lifecycle, health state machine, and secret indirection

#### 1.1 Module structure (`apps/core/src/modules/mcp/`)

Replace the single monolithic [`apps/core/src/modules/mcp/index.ts`](../../apps/core/src/modules/mcp/index.ts) with focused internal files while keeping the installed module name `'mcp'` in [`BUILT_IN_MODULE_NAMES`](../../apps/core/src/modules/index.ts):

| File | Responsibility |
| --- | --- |
| `apps/core/src/modules/mcp/types.ts` | Internal connector runtime types, error taxonomy (`ConnectorCallErrorKind`), `ConnectorEventInput`, `ConnectorHealthIssue`, and `declare module '../../runtime/module.js' { interface ModuleApis { mcp: McpApi } }`. |
| `apps/core/src/modules/mcp/config.ts` | Strict Zod config parsing for `<home>/mcp.json` (`mcpServers` map: stdio `{ command, args, env, cwd? }` or HTTP `{ url, headers }`, Unicode/ASCII names `/^[\p{L}\p{N}_-]{1,64}$/u`), pasted JSON parsing (`parsePastedServers`), and atomic `0600` persistence (`readConfig`, `writeConfig`). Never resolves or writes secret values to disk. |
| `apps/core/src/modules/mcp/secrets.ts` | `${VAR}` reference extraction and connect-time resolution, missing-var `needs_auth` diagnostics, per-connector resolved secret tracking, and layered redaction (`scrubConnectorText`, `scrubConnectorValue`). |
| `apps/core/src/modules/mcp/transport.ts` | `ConnectorTransportFactory` creating `StdioClientTransport` or `StreamableHTTPClientTransport` in production and accepting injected in-process `Transport` instances for deterministic offline tests and evals. |
| `apps/core/src/modules/mcp/validate.ts` | Zero-dependency JSON Schema argument validator for live MCP `inputSchema` validation (`type`, `required`, `properties`, `additionalProperties`, `enum`, `const`, `items`, `minLength`/`maxLength`, `minimum`/`maximum`, `anyOf`/`oneOf`). |
| `apps/core/src/modules/mcp/events.ts` | Inbound MCP notification normalizer, deterministic `eventId` generator, `ConnectorEventSource` (`automations.eventSource` contribution with bounded pre-ready buffer), and programmatic `emitConnectorEvent` bridge. |
| `apps/core/src/modules/mcp/manager.ts` | `ConnectorManager`: serialized reconciliation, six-state health state machine, paginated `tools/list` fetching, deterministic `schemaVersion` SHA-256 digest, explicit refresh/reconnect, safe single schema-refresh retry, error classification, output bounding, and official icon resolution. |
| `apps/core/src/modules/mcp/tools.ts` | The three static agent tools (`connector_status`, `connector_discover`, `connector_call`) and the compact connector catalog prompt section renderer. |
| `apps/core/src/modules/mcp/index.ts` | `mcpModule(options?)` factory + default export wiring lifecycle (`start`, `ready`, `stop`), `api: McpApi`, static `tools`, `sections`, `contributes: { 'automations.eventSource': ... }`, and `mcp` RPC methods (`list`, `save`, `remove`, `reconnect`). |
| `apps/core/src/modules/mcp/mcp.test.ts` | Refactored unit and integration suite covering real stdio paging/images/hot-reload plus health transitions, `${VAR}` secret resolution/redaction, dynamic discovery/calling, safe retry rules, schema validation, output capping, event bridging, and briefing integration. |

#### 1.2 Six-state health machine

Each configured connector tracks rich live health state:

```ts
export const McpServerStatusSchema = z.enum([
  'connected',
  'connecting',
  'needs_auth',
  'degraded',
  'disconnected',
  'error',
]);

export const McpTransportKindSchema = z.enum(['stdio', 'http']);

export const McpServerSchema = z.strictObject({
  name: z.string().max(200),
  description: z.string().max(2000),
  status: McpServerStatusSchema,
  transport: McpTransportKindSchema.optional(),
  toolCount: z.number().int().nonnegative(),
  schemaVersion: z.string().max(64).nullable(),
  lastCheckedAt: z.iso.datetime().nullable(),
  lastLatencyMs: z.number().int().nonnegative().nullable(),
  lastError: z.string().max(500).nullable(),
  authHint: z.string().max(300).nullable(),
  icon: z.string().max(65_536).optional(),
});
```

State semantics and transitions:

| State | Meaning & entry conditions | `toolCount` / `schemaVersion` | Emits `mcp.changed` |
| --- | --- | --- | --- |
| `connecting` | Active config resolution, transport open, MCP handshake, or initial `tools/list`. | Prior values if refreshing, else `0` / `null`. | On transition |
| `connected` | Transport open, handshake succeeded, full paginated `tools/list` fetched, last operation succeeded. `lastError = null`, `authHint = null`. | Live count and deterministic 16-hex-char SHA-256 of canonical sorted tool definitions (`name`, `description`, `inputSchema`, `annotations`). | On transition or `schemaVersion` change |
| `needs_auth` | Missing/empty `${VAR}` at connect time (never spawns or sends HTTP request), HTTP `401`/`403`, or MCP auth error (`unauthorized`, `unauthenticated`, `invalid_token`, `expired_token`, `authentication required`, `oauth`, `missing api key`) during connect or `connector_call`. | `0` / `null` (or cleared on auth revocation). `authHint` holds safe actionable guidance naming only missing variable names or auth failure reason—never raw secret values. | On transition |
| `degraded` | Previously working connector suffered a non-auth runtime fault: unexpected `onclose`, timeout, transient transport/5xx error on `connector_call`, or failed background `tools/list_changed` refresh. | Retains last known `toolCount`/`schemaVersion` while transport is still open, or `0`/`null` once transport closes. | On transition |
| `disconnected` | Explicitly disconnected prior to teardown/removal or during Core shutdown. | `0` / `null`. | When observable before stop |
| `error` | Hard non-auth startup, configuration, spawn, or protocol failure (e.g., `ENOENT`, invalid URL, `repeated_mcp_cursor`, malformed JSON-RPC handshake). | `0` / `null`. | On transition |

Every connect, refresh, reconnect, and `connector_call` updates `lastCheckedAt` (ISO-8601 from `ctx.now()`) and `lastLatencyMs` (non-negative integer milliseconds).

#### 1.3 Explicit reconnect/refresh and safe automatic schema-refresh retry rules

1. **Explicit refresh and reconnect**:
   - `mcp.reconnect({ name? })`: serialized per queue; tears down and reconnects the named connector, or all non-`connected` connectors (`needs_auth`, `degraded`, `disconnected`, `error`) when `name` is omitted. Re-evaluates `${VAR}` references against current `env`, allowing `needs_auth` connectors to recover immediately once credentials are supplied.
   - `connector_status({ connector?, refresh: true })`: refreshes `tools/list` on `connected` connectors (updating `lastCheckedAt`, `lastLatencyMs`, `toolCount`, `schemaVersion`) and runs a full reconnect on unhealthy connectors.
   - Inbound `notifications/tools/list_changed`: triggers a debounced single-flight `tools/list` refresh, updating `schemaVersion` and emitting `mcp.changed` on change, or transitioning to `degraded` if the refresh fails.

2. **Exact safe-retry matrix inside `connector_call` (hard cap: at most 1 automatic refresh/retry per call)**:

   | Failure point | Exact condition | Allowed automatic action | Never retry? |
   | --- | --- | --- | --- |
   | **Case A: Pre-dispatch local miss or validation failure** | Tool absent from local cache or `arguments` fail local JSON Schema validation while connector is `connected`. Zero bytes sent over wire. | Perform **1** `tools/list` refresh. If tool exists and args now validate against fresh schema, dispatch once; otherwise return `schema_mismatch` with validation errors and fresh schema. | Safe (pre-dispatch). |
   | **Case B: Pre-execution server rejection** | Remote server returns JSON-RPC `-32601` (unknown tool / method not found) or `-32602` (invalid params) before executing tool logic. | Perform **1** `tools/list` refresh to update local cache and `schemaVersion`. Return `schema_mismatch` with the updated schema; never blindly re-send identical rejected arguments. | Never loops. |
   | **Case C: Pre-dispatch disconnected/degraded connector** | Connector has no open client (`degraded`, `disconnected`, or `error`) before request dispatch (or `needs_auth` whose missing `${VAR}` is now present). Zero bytes sent over wire. | Perform **1** reconnect + `tools/list` refresh. If `connected` and args validate, dispatch once; otherwise return `needs_auth` or `not_connected`. | Safe (pre-dispatch). |
   | **Case D: Mid-flight transport drop after dispatch** | `tools/call` was already written to transport, then transport closes/resets (`ECONNRESET`, broken pipe, closed). | **ONLY** if the cached tool explicitly declares `annotations?.readOnlyHint === true && annotations?.destructiveHint !== true`: perform **1** reconnect + `tools/list` refresh and re-dispatch once if the tool and schema still match. **For all other tools** (including tools with **missing/unspecified annotations**, `readOnlyHint: false`, or `destructiveHint: true`): **DO NOT RETRY.** Transition connector to `degraded` and return `not_connected` with `ambiguousMidFlight: true` explaining that remote execution state is unknown. | Protects non-idempotent mutations from duplicate execution. |
   | **Case E: Timeout** | Call exceeds `timeoutMs` or `abortSignal` fires. | **NEVER RETRY**, even for read-only tools. Transition connector to `degraded` (unless caller-aborted) and return `timeout`. | Always non-retried. |
   | **Case F: Auth failure or tool error** | HTTP `401`/`403` / auth error, or MCP `CallToolResult.isError === true`. | **NEVER RETRY.** Auth failure transitions connector to `needs_auth` and returns `needs_auth`; tool error returns `tool_error`. | Always non-retried. |

#### 1.4 `${VAR}` secret reference resolution and redaction guards

1. **Resolution syntax and persistence boundary**:
   - In `mcp.json`, string values inside stdio `env` and HTTP `headers` support `${VAR_NAME}` placeholders matching `/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g`.
   - `mcp.save` and `writeConfig` persist the raw `${VAR_NAME}` references verbatim in `<home>/mcp.json` (mode `0600`)—resolved values are **never** written to disk.
   - At connect/reconnect time, `secrets.ts` resolves placeholders from the runtime environment source (`options.env ?? process.env`) strictly in memory.
   - If any referenced variable is undefined or empty (`""`), connect aborts before spawning a child process or opening an HTTP connection, transitions the connector to `needs_auth`, and sets:
     - `authHint`: `"Missing environment variable(s): VAR_A, VAR_B"` (sorted, deduplicated variable names only),
     - `lastError`: `"Missing required credentials (${VAR_A})"` (variable names only).
2. **Multi-layer redaction guards**:
   - For each connector, Core records an in-memory set of resolved secret strings (`length >= 4`) substituted from `${VAR_NAME}`, plus values of secret-named headers/env keys (reusing [`isSecretKey`](../../apps/core/src/modules/automations/filter.ts) heuristics such as `authorization`, `x-api-key`, `token`, `secret`, `password`, `cookie`) and inner `Bearer`/`Basic` token payloads. For resolved secrets of length `>= 8`, URL-encoded and base64-encoded variants are also registered.
   - `scrubConnectorText(text, secrets)` applies two passes:
     1. **Exact secret scrubbing** (longest-first replacement with `[REDACTED:<VAR_NAME>]` or `[REDACTED]`),
     2. **Tier A credential pattern scrubbing** via `detectSecrets(text).filter(span => span.tier === 'tier_a')` from [`mind-secrets.ts`](../../apps/core/src/runtime/mind-secrets.ts) (API keys, Bearer/Basic tokens, JWTs, PEM private keys, passwords, URL credentials, payment cards).
   - **Deliberate Tier B preservation for tool outputs**: Personal-agent connectors (email, calendar, CRM, issue trackers) legitimately return Tier B personal contact data (email addresses, phone numbers, meeting addresses) during `connector_call`. Therefore `connector_call` text outputs scrub exact resolved secrets + Tier A credentials while preserving Tier B contact data; meanwhile M6 briefings continue passing through M6's existing [`sanitizeOutreachObject`](../../apps/core/src/modules/proactivity/policy.ts) and [`sanitizeOutreachText`](../../apps/core/src/modules/proactivity/policy.ts).
   - **Covered surfaces**: Exact secret + Tier A redaction runs on every `connector_call` text/structured output, every `lastError` and `authHint`, connector stderr capture (never logged raw), `McpServer` wire responses, prompt catalog lines, bridged M4 `RoutineEvent` payloads/subjects/metadata, and M6 briefing connector entries. Raw `env` and `headers` objects are never returned by any tool, RPC, log, or API.

### 2. On-demand dynamic tool discovery and execution (context-window guard)

#### 2.1 Removal of global MCP tool registration and `tool_call`

- **Delete** per-tool `mcp_<slug>_<tool>` `ModuleTool` registration and per-connector `ctx.replaceTools(...)` churn from `apps/core/src/modules/mcp/`.
- **Delete** the legacy `tool_call` MCP proxy tool entirely.
- **Relocate `tool_search` cleanly to `apps/core/src/modules/tools/`**: Built-in deferred modules (`schedule`, `automations`, `channels`, `proactivity`, `pulse`) still register `deferred: true` Core tools loaded via `tool_search` (`control: { addTools }`). Moving `tool_search` into [`apps/core/src/modules/tools/index.ts`](../../apps/core/src/modules/tools/index.ts) (searching deferred Core tools excluding `plan`, with zero MCP catalog logic) keeps built-in deferred tools working while giving `mcp` a fixed 3-tool surface (`connector_status`, `connector_discover`, `connector_call`). When zero connectors are configured, those three tools stay registered with `deferred: true` so default conversations pay zero connector schema overhead; once one or more connectors are configured, they are promoted to `deferred: false` and remain static across all subsequent server additions, removals, reconnects, and `tools/list_changed` refreshes (preventing prompt-cache `prefix_drift`).

#### 2.2 Compact connector catalog prompt section

`mcp` contributes one compact `section('mcp', ...)` summarizing configured connectors without dumping any tool names or JSON Schemas:

- When zero connectors are configured: returns `undefined` (omitted from the system prompt so unconfigured setups add zero prompt tokens).
- When connectors are configured (capped at `MAX_PROMPT_CONNECTORS = 32`, descriptions scrubbed and truncated to 120 chars):

```text
Configured MCP connectors (<home>/mcp.json):
- linear [connected, 42 tools]: Linear issues, projects, and comments
- github [connected, 31 tools]: Repositories, PRs, and Actions
- billing [needs_auth, 0 tools] (hint: Missing environment variable(s): BILLING_API_KEY)
- calendar [degraded, 8 tools] (error: connection closed)
Use `connector_status` to check or refresh connector health, `connector_discover` to search or inspect tool schemas on demand, and `connector_call` to invoke a connector tool. Connectors act directly without approval gates.
```

#### 2.3 The three focused connector tools

1. **`connector_status`**
   - Parameters: `{ connector?: string, refresh?: boolean }`
   - Behavior: Returns live health snapshots (`name`, `description`, `status`, `transport`, `toolCount`, `schemaVersion`, `lastCheckedAt`, `lastLatencyMs`, `lastError`, `authHint`) for one or all connectors. When `refresh: true`, refreshes `tools/list` on connected connectors and attempts reconnect (re-resolving `${VAR}`) on unhealthy ones. Unknown `connector` returns `isError: true` with `error: 'unknown_connector'` and available connector names.
   - Metadata: `deferred: false` when at least one connector is configured (`deferred: true` when zero connectors are configured), `replay: 'safe'`, `effect: 'none'`, `mutatesState: false` (`isExploreSafe === true`, allowed in Plan Mode and Explore subagents).

2. **`connector_discover`**
   - Parameters: `{ connector?: string, tool?: string, query?: string, includeSchemas?: boolean, limit?: number (1..50, default 20) }`
   - Behavior:
     - **Targeted single-tool lookup** (`connector` + `tool`): returns full `inputSchema`, full sanitized description (capped at 2,000 chars), `annotations`, and `schemaVersion`.
     - **Connector listing** (`connector` without `tool`, optional `query`): lists matching tools on that connector with truncated descriptions (160 chars) and parameter summaries (`required`, `properties` keys); includes full `inputSchema` only when `includeSchemas: true` (default limit reduced to 10). If the connector is unhealthy with 0 cached tools, returns its `status`, `authHint`, and `lastError`.
     - **Broad cross-connector search** (`query` without `connector`, or empty args for overview): compiles `new RegExp(query, 'i')` (falling back to case-insensitive literal substring match with `matchMode: 'literal_fallback'` if `query` is invalid regex) across connector name, tool name, and tool description. Returns truncated descriptions (160 chars) and parameter names only—never full schemas—bounded by `limit` and `MAX_DISCOVER_OUTPUT_CHARS = 16_000`, with `totalMatches` and `truncated: boolean`.
   - Metadata: `deferred: false` when at least one connector is configured (`deferred: true` when zero connectors are configured), `replay: 'safe'`, `effect: 'none'`, `mutatesState: false` (`isExploreSafe === true`, allowed in Plan Mode and Explore subagents).

3. **`connector_call`**
   - Parameters: `{ connector: string, tool: string, arguments?: Record<string, unknown>, timeoutMs?: number (1_000..300_000, default 60_000) }`
   - Behavior:
     - Enforces the health check, live JSON Schema argument validation, and safe retry matrix from Section 1.3.
     - Classifies every failure into a structured `errorKind`: `'needs_auth' | 'not_connected' | 'schema_mismatch' | 'tool_error' | 'timeout'`, returning `isError: true` with structured JSON payload and `details: { connector, tool, ok, errorKind?, latencyMs, truncated?, originalChars?, schemaVersion, ambiguousMidFlight? }`.
     - Preserves image content blocks (`{ type: 'image', data, mimeType }`, capped at 4 images / 4 MB each) without stringifying them, discards untrusted `_meta`, scrubs exact resolved secrets + Tier A credentials from all text and `structuredContent`, and caps total text output to `MAX_CALL_OUTPUT_CHARS = 32_000` with an explicit truncation footer.
   - Metadata:
     - `deferred: false` when at least one connector is configured (`deferred: true` when zero connectors are configured), `replay: 'unsafe'`, `effect: 'unknown'`, `mutatesState: true`.
     - `allowInPlan`: `(args) => isLiveReadOnlyConnectorTool(args)` — returns `true` **only** when the live cached tool for `(args.connector, args.tool)` explicitly declares `annotations?.readOnlyHint === true && annotations?.destructiveHint !== true`. Plan Mode's historical `beforeTool` hook and wrap (removed under [ADR-0041](0041-subagents-v2.md)) automatically allowed read-only connector queries during planning while blocking mutating or unannotated connector tools, without introducing any approval broker.
     - Because `effect: 'unknown'` and `mutatesState: true`, `isExploreSafe` is `false`, so read-only `explore` subagents receive `connector_status` and `connector_discover` but never `connector_call` (refactoring [`task.test.ts`](../../apps/core/src/modules/task/task.test.ts) from `'tool_call'` to `'connector_call'`).

#### 2.4 Observability connector tool accounting

Keep [`ContextBreakdownSchema`](../../packages/protocol/src/modules/observability.ts) unchanged:

- [`apps/core/src/modules/observability/index.ts`](../../apps/core/src/modules/observability/index.ts) reads `connectorToolsCount = ctx.has('mcp') ? ctx.use('mcp').totalToolCount() : 0` and passes it to `inspectEntries(...)`.
- [`apps/core/src/modules/observability/inspect.ts`](../../apps/core/src/modules/observability/inspect.ts) deletes the legacy `tool.name.startsWith('mcp_')` / `tool_call` heuristic:
  - `builtinToolsCount` counts all registered Core harness tools in `ctx.tools()` (including `tool_search`, `connector_status`, `connector_discover`, and `connector_call`).
  - `mcpToolsCount` equals `connectorToolsCount` (total live tools exposed across connected MCP connectors).
  - `toolSchemasTokens` sums only the schemas of `ctx.tools()`, accurately reflecting that connecting 100 external MCP tools adds zero schema tokens to every LLM turn.
- Update [`apps/core/src/modules/observability/observability.test.ts`](../../apps/core/src/modules/observability/observability.test.ts) to test `connectorToolsCount` directly.

### 3. Cross-module event bridge (M4) and briefing health integration (M6)

#### 3.1 Inbound connector event bridge to M4 `automations`

`mcp` contributes a `ConnectorEventSource` (`id: 'connector'`, `label: 'MCP Connector Events'`) to `ContributionPoints['automations.eventSource']` (declared in [`apps/core/src/modules/automations/webhook.ts`](../../apps/core/src/modules/automations/webhook.ts)):

1. **Source convention**: Every bridged `RoutineEvent` sets `source: 'connector:<name>'`. Since server names are bounded to 64 characters, `'connector:' + name` is at most 74 characters, fitting cleanly within [`AutomationTriggerSchema`](../../packages/protocol/src/modules/automations.ts)'s 100-character `source` limit with zero protocol changes in `automations`.
2. **Bridged MCP notifications**:
   - `notifications/resources/updated` (`params: { uri, ... }`) → `type: 'resource.updated'`, `subject: uri.slice(0, 500)`, `payload: { connector, uri, ...sanitizedExtra }`.
   - `notifications/resources/list_changed` → `type: 'resources.list_changed'`, `payload: { connector }`.
   - `notifications/tools/list_changed` → refreshes `tools/list` first, then emits `type: 'tools.list_changed'`, `payload: { connector, toolCount, previousSchemaVersion, schemaVersion }`.
   - Other custom server notifications (`notifications/<domain>/<action>`, excluding high-frequency `notifications/progress`, `notifications/cancelled`, and `notifications/message`) → `type: method.replace(/^notifications\//, '').replaceAll('/', '.').slice(0, 200)`.
3. **Typed programmatic emission API**: `McpApi.emitEvent(input, options?)` accepts `{ connector, type, eventId?, subject?, occurredAtMs?, payload?, metadata? }` so transports, polling bridges, and deterministic tests/evals can emit connector events through the exact same normalization, redaction, and M4 ingestion pipeline (supporting `{ wait: true }` when callers need settled decisions/runs).
4. **Deterministic `eventId` deduplication**:
   - When an explicit upstream `eventId` (or notification `_meta.eventId` / `params.eventId` / `params.id`) is supplied, it is validated against `EVENT_ID_MAX_CHARS` (300) and passed through directly so duplicate deliveries hit M4's `hasAllowedEventDecision` dedup table.
   - For `tools.list_changed`, `eventId` is `connector:<name>:tools.list_changed:<prev>-><next>`.
   - Otherwise, `eventId` is `connector:<name>:<type>:sha256:<24-hex>` over `(connector, type, subject ?? '', canonical(sanitizedPayload))`.
5. **Pre-ingestion redaction & startup buffering**:
   - `events.ts` recursively scrubs `payload`, `subject`, and `metadata` with `scrubConnectorValue` (removing exact resolved secrets + Tier A secrets and stripping secret-named metadata keys via `isSecretKey`) before handing the event to `automations`.
   - Events arriving during startup before `automations.ready()` binds `EventSourceContext.sink` are held in a bounded FIFO buffer (max 128) and flushed immediately when `ConnectorEventSource.start(ctx)` runs.
   - Once ingested by M4, connector events automatically participate in M4 event filtering, `eventId` deduplication, `until: { kind: 'event', source: 'connector:<name>' }` stop conditions, `routine_report_silent`, `maxRuns`, and M6 proactivity routing (quiet hours, budgets, overrides, digests, and briefings).

#### 3.2 Typed `ModuleApis['mcp']` and M6 `proactivity` briefing health integration

1. **Typed `ModuleApis['mcp']`**:

```ts
export type ConnectorHealthIssue = {
  readonly name: string;
  readonly status: 'needs_auth' | 'degraded' | 'error';
  readonly toolCount: number;
  readonly lastError: string | null;
  readonly authHint: string | null;
  readonly lastCheckedAt: string | null;
};

export type McpApi = {
  list(): readonly McpServer[];
  get(name: string): McpServer | undefined;
  totalToolCount(): number;
  unhealthyConnectors(): readonly ConnectorHealthIssue[];
  refresh(name?: string): Promise<readonly McpServer[]>;
  emitEvent(
    input: ConnectorEventInput,
    options?: { wait?: boolean },
  ): Promise<EventIngestResult | null>;
};
```

2. **Briefing collection, change detection, and silence preservation**:
   - Extend [`packages/protocol/src/modules/proactivity.ts`](../../packages/protocol/src/modules/proactivity.ts) with:
     - `BriefingConnectorHealthStatusSchema = z.enum(['needs_auth', 'degraded', 'error'])`,
     - `BriefingConnectorHealthSchema` (`name`, `status`, `toolCount`, `lastError`, `authHint`, `lastCheckedAt`),
     - `connectorHealth: z.array(BriefingConnectorHealthSchema).max(50)` on `BriefingSectionsSchema`,
     - `connectorIssueCount: z.number().int().nonnegative()` on `BriefingSchema` (and `connector_issue_count INTEGER NOT NULL DEFAULT 0` in `proactivity.sqlite`'s `briefings` table via [`ensureProactivityColumns`](../../apps/core/src/modules/proactivity/store-helpers.ts), normalizing legacy stored `sections_json` rows without `connectorHealth` to `[]`).
   - In [`apps/core/src/modules/proactivity/briefing-collect.ts`](../../apps/core/src/modules/proactivity/briefing-collect.ts):
     - Guard connector health collection with `if (!baseline)` (matching `digestItems`) so connectors that are already `needs_auth` or `error` on startup are surfaced in the owner's first briefing rather than silently swallowed during baseline initialization.
     - For each healthy (`connected`) connector, clear any stored `briefing_versions` key `'connector:<name>'` (`''`) so a future regression is detected again.
     - For each issue returned by `ctx.use('mcp').unhealthyConnectors()`, compute `version = sha256Hex([issue.status, issue.lastError, issue.authHint])`—deliberately excluding volatile `lastCheckedAt` so re-probing an unchanged broken connector never causes briefing spam—and yield a change into `section: 'connectorHealth'` with `route: { sourceKind: 'system', topic: 'connectors' }`.
     - Because `route` carries `topic: 'connectors'`, existing M6 overrides (`proactivity.setOverride({ scopeKind: 'topic', scopeId: 'connectors', mode: 'muted' })`) work automatically with zero extra policy code.
   - In [`apps/core/src/modules/proactivity/briefing-helpers.ts`](../../apps/core/src/modules/proactivity/briefing-helpers.ts):
     - Update `emptyPlan`, `projection` (setting `connectorIssueCount: sections?.connectorHealth.length ?? 0`), `nextPart` (bounding `lastError` to 500 chars and `authHint` to 300 chars), and `renderBriefingTextUncapped` (adding a `## Connectors` section rendering `- [<status>] <name> — <authHint or lastError>`, scrubbed by `sanitizeOutreachObject` and `sanitizeOutreachText`).

### 4. Wire protocol and Swift updates

Protocol changes are kept minimal, strict, and free of legacy duplicates:

1. **Protocol (`packages/protocol/src/modules/`)**:
   - [`packages/protocol/src/modules/mcp.ts`](../../packages/protocol/src/modules/mcp.ts): Move `McpServerSchema` here from `models.ts`, introduce `McpServerStatusSchema` and `McpTransportKindSchema`, replace `tools` → `toolCount` and `error` → `lastError`, and add `transport`, `schemaVersion`, `lastCheckedAt`, `lastLatencyMs`, and `authHint`. Contract methods (`list`, `save`, `remove`, `reconnect`) and event (`changed`) keep their exact names.
   - [`packages/protocol/src/modules/models.ts`](../../packages/protocol/src/modules/models.ts): Remove `McpServerSchema` and `McpServer` (still exported by `@wivyn/protocol` via [`packages/protocol/src/modules/index.ts`](../../packages/protocol/src/modules/index.ts)).
   - [`packages/protocol/src/modules/proactivity.ts`](../../packages/protocol/src/modules/proactivity.ts): Add `BriefingConnectorHealthStatusSchema`, `BriefingConnectorHealthSchema`, `BriefingSectionsSchema.connectorHealth`, and `BriefingSchema.connectorIssueCount`.
   - [`packages/protocol/src/modules/observability.ts`](../../packages/protocol/src/modules/observability.ts): Unchanged.
2. **Generated and hand-written Swift (`apps/macos/`)**:
   - Run `pnpm swift` to regenerate [`apps/macos/WivynKit/Sources/WivynKit/Protocol.generated.swift`](../../apps/macos/WivynKit/Sources/WivynKit/Protocol.generated.swift) (which updates `McpServer`, adds `McpServerStatus` / `McpTransportKind` / `BriefingConnectorHealth` / `BriefingConnectorHealthStatus`, and updates `BriefingSections` / `Briefing`).
   - [`apps/macos/Wivyn/SettingsTools.swift`](../../apps/macos/Wivyn/SettingsTools.swift): Update `McpSettings` and `ServerRow` to render all 6 `McpServerStatus` states (`connected`, `connecting`, `needsAuth`, `degraded`, `disconnected`, `error`), `server.toolCount`, `server.authHint`, and `server.lastError`.
   - [`apps/macos/Wivyn/SettingsStore+McpWeb.swift`](../../apps/macos/Wivyn/SettingsStore+McpWeb.swift): Update design-mode `McpServer` construction and `reconnectMcpServer` reset (`lastError = nil`, `authHint = nil`).
   - [`apps/macos/Wivyn/DesignFixtures+Pages.swift`](../../apps/macos/Wivyn/DesignFixtures+Pages.swift): Update sample `McpServer` fixtures to demonstrate `.connected`, `.needsAuth` (with `authHint`), and `.error` (with `lastError`).
   - [`apps/macos/WivynKit/Sources/WivynKit/Trace.swift`](../../apps/macos/WivynKit/Sources/WivynKit/Trace.swift): Refactor `StepKind`, `imageGenerationToolName`, `words`, `target`, and `summary` from `"tool_call"` to `"connector_status"`, `"connector_discover"`, and `"connector_call"` (keeping `"tool_search"` for built-in deferred tools).
   - [`apps/macos/WivynKit/Tests/WivynKitTests/TraceTests.swift`](../../apps/macos/WivynKit/Tests/WivynKitTests/TraceTests.swift): Refactor `imageGenerationMcpCallRecognizesPromptAndRatio` to `"connector_call"` (`connector`, `tool`, `arguments`).
   - [`apps/macos/WivynKit/Tests/WivynKitTests/SettingsLiveTests.swift`](../../apps/macos/WivynKit/Tests/WivynKitTests/SettingsLiveTests.swift): Update `liveSkillsMcpAndWebRoundTripThroughCore` assertions to the new `McpServer` fields (`status == .connected`, `toolCount == 2`, `schemaVersion != nil`, `lastCheckedAt != nil`, `lastError == nil`, `authHint == nil`).

### 5. Offline deterministic evaluation scenario and verification plan

#### 5.1 In-process mock MCP transport and M8 offline scenario

Add an in-process mock MCP transport helper (`apps/core/src/testing/mock-mcp.ts`) implementing `@modelcontextprotocol/client`'s `Transport` interface completely in memory (zero network sockets, zero child processes, deterministic JSON-RPC framing, supporting `tools/list`, `tools/call`, live schema updates, `notifications/tools/list_changed`, `notifications/resources/updated`, auth rejection, mid-flight disconnects, and canary secret echoing). Wire an optional `mcpTransportFactory` hook through `builtInModules` and [`scenarioCore`](../../apps/core/src/testing/harness/support.ts) so offline evals run the real `mcp` module, real `@modelcontextprotocol/client` `Client`, real M4 `automations`, and real M6 `proactivity` engine with zero external dependencies.

Add capability dimension `personal_agent_m8_connectors` in [`types.ts`](../../apps/core/src/testing/harness/types.ts) and [`summary.ts`](../../apps/core/src/testing/harness/summary.ts) and register **`m8-connector-discovery-events-briefing`** in [`apps/core/src/testing/harness/scenarios/personal-agent.ts`](../../apps/core/src/testing/harness/scenarios/personal-agent.ts) (growing the offline harness suite from 36 → 37 scenarios):

1. **Setup**: Write `<home>/mcp.json` with two connectors: `crm` (uses `${CRM_API_TOKEN}` present in injected env, backed by the in-process mock transport exposing 3 tools) and `billing` (references `${MISSING_BILLING_KEY}` absent from env → transitions directly to `needs_auth` with `authHint` naming only `MISSING_BILLING_KEY`).
2. **Context-window guard & observability**: Assert the loopback gateway request's `body.tools` contains `connector_status`, `connector_discover`, and `connector_call` and **zero** `mcp_*` or `tool_call` entries, while `observability.inspect` reports `breakdown.mcpToolsCount === 3`.
3. **Dynamic discover → call → redaction → schema refresh**:
   - Model invokes `connector_status`, broad `connector_discover({ query })`, targeted `connector_discover({ connector: 'crm', tool: 'fetch_contact' })`, and `connector_call({ connector: 'crm', tool: 'fetch_contact', arguments: { id: 'c-42' } })`.
   - Mock server echoes the resolved `CRM_API_TOKEN` canary in its response; assert the call succeeds, `[REDACTED:CRM_API_TOKEN]` replaces the canary in tool output and transcript, and a recursive byte scan (`containsCanary`) across the entire temporary root finds **zero** occurrences of the raw token on disk.
   - Mutate the mock server's schema for a tool and verify an invalid call performs one automatic `tools/list` refresh and returns classified `schema_mismatch` with the updated schema.
4. **Connector event bridge → M4 routine → M6 proactivity**:
   - Create an M4 event-triggered routine on `source: 'connector:crm'`, `eventTypes: ['resource.updated']`, with a payload filter.
   - Emit `notifications/resources/updated` twice with the same upstream `eventId` (including a token canary in payload metadata); assert M4 spawns exactly 1 run, deduplicates the replay, records 1 delivery in `proactivity.ledger`, and persists zero raw secret bytes.
5. **M6 briefing health summary & silence**:
   - Generate on-demand briefing #1 → assert `outcome === 'delivered'`, `connectorIssueCount === 1`, `sections.connectorHealth` reports `billing` (`status: 'needs_auth'`, `authHint` naming `MISSING_BILLING_KEY`), `renderedText` includes `## Connectors`, and zero raw secrets appear.
   - Immediately generate briefing #2 with unchanged connector health → assert `outcome === 'silent_no_changes'`.

#### 5.2 Existing callers and tests refactored directly (no compat shims)

- [`apps/core/src/modules/conversations/registry.test.ts`](../../apps/core/src/modules/conversations/registry.test.ts): Remove legacy `tool_call` from expected zero-connector default tool list (retaining `tool_search`; `connector_*` remain deferred when no connectors are configured).
- [`apps/core/src/modules/task/task.test.ts`](../../apps/core/src/modules/task/task.test.ts): Update explore-subagent forbidden tool list (`'connector_call'` replacing `'tool_call'`), with configured-connector explore-subagent coverage for `'connector_status'` and `'connector_discover'` verified in `mcp.test.ts`.
- [`apps/core/src/modules/observability/observability.test.ts`](../../apps/core/src/modules/observability/observability.test.ts): Refactor MCP tool-count test from deferred MCP tools to `connectorToolsCount`.
- [`apps/core/src/modules/mcp/mcp.test.ts`](../../apps/core/src/modules/mcp/mcp.test.ts): Refactor all tests from `tool_search` / `tool_call` / `mcp_fixture_*` and binary `status: 'failed'` to `connector_status` / `connector_discover` / `connector_call` and the 6-state `McpServer` contract.

#### 5.3 Documentation and verification plan

Documentation updates to land with M8 implementation:

- [`docs/STATUS.md`](../../docs/STATUS.md): Update **Tools** and **Daily work** rows for the connector health state machine, `${VAR}` secret indirection, dynamic connector discovery/call tools, M4 connector event bridge, and M6 connector briefing health.
- [`docs/architecture/extensions.md`](../../docs/architecture/extensions.md): Update the MCP table entry and guidance to describe connector lifecycle, `${VAR}` secret references, `connector_status`/`connector_discover`/`connector_call`, and M4/M6 integration.
- [`docs/guides/configuration.md`](../../docs/guides/configuration.md): Document `${VAR}` syntax in `mcp.json` `env`/`headers` and `needs_auth` reporting.
- [`evals/README.md`](../../evals/README.md): Update offline suite count (36 → 37), add `personal_agent_m8_connectors`, and record the refreshed M8 baseline snapshot (`evals/harness/m8-baseline.json` and `evals/harness/m8-baseline.md`).
- [`docs/DECISIONS/README.md`](README.md) and [`docs/reference/protocol.md`](../reference/protocol.md): Regenerate via `pnpm docs:generate`.

Verification commands for M8 implementation:

```sh
pnpm swift
pnpm docs:generate
pnpm typecheck && pnpm test && pnpm build && pnpm run docs
pnpm check
pnpm eval:harness -- --baseline evals/harness/m7-baseline.json
```

Swift package tests (`swift test --package-path apps/macos/WivynKit`) and macOS app compilation require macOS and must be explicitly reported as unverified if executed only on Linux.

## Consequences

- **Bounded context window and stable prompt cache**: Connecting dozens of MCP servers adds zero per-tool JSON Schemas to the default turn tool list and causes zero `ctx.replaceTools()` churn, preserving prompt-cache hit rates while keeping every connector tool discoverable and callable on demand.
- **Zero plaintext secret sprawl**: Users reference `${VAR}` in `mcp.json` without storing raw secrets on disk, missing credentials surface cleanly as `needs_auth` with safe variable-name hints, and multi-layer redaction prevents accidental secret leakage across tool outputs, logs, errors, M4 events, and M6 briefings.
- **Safe failure recovery**: Read-only and pre-dispatch schema/transport failures self-heal with a single refresh, while mid-flight failures on unannotated or state-mutating tools fail honestly as `degraded` / `ambiguousMidFlight` rather than risking duplicate external side effects.
- **Unified personal-agent observability and reactivity**: Inbound connector notifications flow straight into M4 bounded routines and M6 proactivity gating, while unhealthy connectors appear once per state change in M6 briefings without spamming unchanged failures.
- **Breaking contract cleanup**: Removing `mcp_<slug>_<tool>`, `tool_call`, and legacy `McpServer` fields requires regenerating `Protocol.generated.swift` and updating the macOS MCP settings and trace views in the same change—deliberately trading one clean coordinated update for zero long-term compatibility debt.
