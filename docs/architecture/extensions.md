# How capabilities reach the agent

[Core registration](../../apps/core/src/modules/index.ts) fixes the module factories at build time.
The runtime installs their tools, prompt sections and lifecycle hooks. A new Core module requires a
source change. A Skill can teach a procedure without changing that table.

| Mechanism | What Core consumes | Implementation |
| --- | --- | --- |
| Skills | Home and project instructions, loaded as needed | [skills](../../apps/core/src/modules/skills/index.ts) |
| MCP | Named servers and deferred tools | [mcp](../../apps/core/src/modules/mcp/index.ts) |
| Hooks | Lifecycle actions such as commands or HTTP requests | [hooks](../../apps/core/src/modules/hooks/index.ts) |
| Automations | Schedules, standing orders and script execution | [automations](../../apps/core/src/modules/automations/index.ts) |
| Bundles | Manifest or convention-based contributions to Skills, MCP, LSP and hooks | [manifest reader](../../apps/core/src/modules/plugins/manifest.ts) |

MCP settings changes go through `mcp.save` and `mcp.remove`. Core reconciles connections, replaces
the available tools when the set changes and emits `mcp.changed`. The [fixture](../../apps/core/src/modules/mcp/mcp.test.ts)
covers live configuration changes. Manual file edits have no equivalent guarantee.

## Decision gap

[ADR-0019](../DECISIONS/0019-native-core.md) rules out a dynamic Core module host.
[ADR-0020 section 5](../DECISIONS/0020-packaging-and-channels.md#5-no-plugin-bundle-layer) also declines
a declarative bundle manager. The [built-in plugins module](../../apps/core/src/modules/plugins/index.ts)
implements the latter, including installation, enablement and removal. Its [integration test](../../apps/core/src/modules/plugins/plugins.test.ts)
demonstrates the behavior.

The fixed module boundary still applies. The owner has yet to reconcile the bundle choice with ADR-0020.
Document any reversal in a successor ADR. Do not infer approval for a runtime code loader from bundle support.
