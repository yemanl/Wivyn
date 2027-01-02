# How capabilities reach the agent

[Core registration](../../apps/core/src/modules/index.ts) fixes the module factories at build time.
The runtime installs their tools, prompt sections and lifecycle hooks. A new Core module requires a
source change. Configure each capability directly. Core does not discover or install plugin bundles.
To keep a capability from an old bundle, review its files and configure the relevant mechanism
below. Wivyn leaves existing bundle directories untouched.

| Mechanism | What Core consumes | Implementation |
| --- | --- | --- |
| Identity & instructions | Channel home `<home>/SOUL.md` (overrides neutral base identity while keeping learned `self` state), global `<home>/AGENTS.md`, and project `<cwd>/AGENTS.md` or `CLAUDE.md` (layered after global, deduplicated when `cwd` is `<home>`) | [context](../../apps/core/src/modules/context/index.ts) |
| Skills | Channel home (`<home>/skills`), global (`~/.agents/skills`), and project (`.agents/skills`, `.wivyn/skills`) instructions, loaded as needed | [skills](../../apps/core/src/modules/skills/index.ts) |
| MCP | Named stdio/HTTP connectors (`mcp.json`) with `${VAR}` secret indirection, six-state health tracking, on-demand `connector_status`/`connector_discover`/`connector_call` tools, M4 event bridging and M6 briefing health | [mcp](../../apps/core/src/modules/mcp/index.ts) |
| Hooks | Lifecycle actions such as commands or HTTP requests | [hooks](../../apps/core/src/modules/hooks/index.ts) |
| Automations | Schedules, standing orders and script execution | [automations](../../apps/core/src/modules/automations/index.ts) |
| LSP | Built-in server presets and channel `lsp.json` overrides | [language servers](../../apps/core/src/modules/tools/lsp-manager.ts) |

MCP connector changes go through `mcp.save`, `mcp.remove` and `mcp.reconnect`. Core persists raw
`${VAR}` references in `<home>/mcp.json` (`0600`), resolves secrets strictly in memory at connect
time, reconciles live connections, and emits `mcp.changed` while keeping the model's static
`connector_status`, `connector_discover`, and `connector_call` tool list stable (avoiding
per-tool global registration churn). Inbound MCP notifications bridge into M4 `automations` under
`source: "connector:<name>"`, and unhealthy connectors (`needs_auth`, `degraded`, `error`) surface
in M6 `proactivity` briefings. The [fixture](../../apps/core/src/modules/mcp/mcp.test.ts) covers
live configuration changes, secret redaction, safe retries, and cross-module integration. Manual
file edits have no equivalent guarantee.
