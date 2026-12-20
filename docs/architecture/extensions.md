# How capabilities reach the agent

[Core registration](../../apps/core/src/modules/index.ts) fixes the module factories at build time.
The runtime installs their tools, prompt sections and lifecycle hooks. A new Core module requires a
source change. Configure each capability directly. Core does not discover or install plugin bundles.
To keep a capability from an old bundle, review its files and configure the relevant mechanism
below. Wivyn leaves existing bundle directories untouched.

| Mechanism | What Core consumes | Implementation |
| --- | --- | --- |
| Skills | Home and project instructions, loaded as needed | [skills](../../apps/core/src/modules/skills/index.ts) |
| MCP | Named servers and deferred tools | [mcp](../../apps/core/src/modules/mcp/index.ts) |
| Hooks | Lifecycle actions such as commands or HTTP requests | [hooks](../../apps/core/src/modules/hooks/index.ts) |
| Automations | Schedules, standing orders and script execution | [automations](../../apps/core/src/modules/automations/index.ts) |
| LSP | Built-in server presets and channel `lsp.json` overrides | [language servers](../../apps/core/src/modules/tools/lsp-manager.ts) |

MCP settings changes go through `mcp.save` and `mcp.remove`. Core reconciles connections, replaces
the available tools when the set changes and emits `mcp.changed`. The [fixture](../../apps/core/src/modules/mcp/mcp.test.ts)
covers live configuration changes. Manual file edits have no equivalent guarantee.
