# Issue #56 integration requirements for B

Historical handoff; the Issue #56 review branch now connects these ports. See [D evidence](../p1-005d/README.md) for the implemented lifecycle, narrow optional-executable fix and actual connected verification.

Parent [#52](https://github.com/Yeman-sker/Wivyn/issues/52); implementation
[#54](https://github.com/Yeman-sker/Wivyn/issues/54). These are instructions for
D after reviewed A/B/C merges, not production changes made by B.

1. Re-export `packages/contracts/src/mcp.ts` through the shared package entrypoint.
   Change the module-local relative contract imports in Engine/renderer to
   `@wivyn/contracts` during integration. They currently intentionally avoid
   editing the reserved shared exports; do not copy source-relative paths into a
   packaged Engine build (`rootDir: src`). Add default test discovery for both
   `apps/engine/src/mcp/*.test.ts` and
   `apps/renderer/src/features/mcp/*.test.ts`. Keep fixture/test-support/test code
   outside production build imports. The synthetic fixture `.mjs` is test-only.
2. Use one service and **the existing** Engine Harness/SQLite. Register
   `createMcpExtension(modelPorts)` on the existing registry before Harness open;
   bind `modelPorts.listTools`/`call` to the service after opening the Harness.
   Do not pass a spread of the entire management service to the model. Open the
   service with validated Engine-only `McpServerConfig[]`, the
   `createMcpSettingsPort(harness)` adapter and the existing known provider-secret
   redaction values. `McpService.open` does not spawn or reconnect. Configure all
   authorized private conversations through existing native paths.
3. Before configure/reconciliation/resume/listening, read and validate
   `McpSettingsDoc` **even with zero current servers**. Reject HTTP when current
   MCP configuration exists, persisted server settings exist or `privateHistory`
   is true. Corruption must reject, never reset. `requiresPrivateTransport()` is
   available after service open; never use it as a substitute for the pre-resume
   storage gate. Before the first enable can spawn, settings commit the sticky
   marker. Preserve it after disable, config removal and keyless reopen.
4. Serialize first MCP owner enablement/settings commits with the existing HTTP
   admission/privacy coordinator (the same principle as first-memory and Skills
   privacy). Dynamic supplied-Agent HTTP checks must include MCP history before
   and after snapshots and through admission. Never expose this management port,
   status, tools, tool-derived content or retained history on HTTP. B provides the
   durable primitive; D owns complete connected enforcement and race tests.
5. Add strict bounded private IPC schemas/operations and narrowly allowlisted
   preload methods for `McpManagementClient`. Validate owner sender/frame/app URL,
   input and reply schemas and 48,000-byte reply / 8,192-byte input budgets.
   Server configuration/executable/args/environment stay Engine-only trusted
   startup configuration; neither renderer nor model can invent commands or env.
   Explicit server consent must carry `serverId + identity`; tool consent also
   carries `toolIdentity + vettedReadOnly: true`. A read-only hint is not consent.
6. Mount `McpManager` with a stable typed private client from the existing
   capabilities panel. Do not turn opening the panel, enabling a server, listing
   or restarting into Connect. Only an explicit owner Connect spawns; Disconnect
   stops it while preserving consent. A model call cannot connect. Preserve the
   trusted-local/not-sandboxed and provider/private-history disclosures.
7. Keep `mcp_call` and `mcp_list_tools` unsafe. Never change them to replay-safe
   based on read-only hints. Never retry after ambiguous call/timeout/abort/reopen.
   An error may follow a real external effect. Existing exact-preview Actions
   approval cannot be replaced by an MCP mutating-tool claim: this wave permits
   only explicitly owner-vetted read-only tools.
8. Close the service on Engine shutdown/startup failure before releasing Engine
   ownership; join the existing Harness shutdown. Explicitly reconnect only after
   current owner consent, never from a recovery worker. A timed-out/aborted
   connection is stopped and further model calls cannot spawn a replacement.
   Persisted consent authorizes the same identity, not a process/retry schedule.
9. Run module tests plus all repository checks and `pnpm e2e:isolated`. Add actual
   Electron private management/native MCP call/restart/revocation/env-boundary,
   first-enable-vs-HTTP and sticky-history-after-config-removal tests. Browser-only
   or SSR component tests do not replace those connected Electron scenarios.

## Shared documentation change map (D-owned)

- `docs/STATUS.md`: list MCP only after connected delivery, distinguish this
  standalone PR from production enablement; retain trusted-local and replay limits.
- `docs/ARCHITECTURE.md`: existing registry/Session settings, exact spawn boundary,
  no auto-reconnect, one operation at a time and private-only lifecycle order.
- `docs/CONTRACTS.md`: shared exports/private IPC decisions, fingerprint binding,
  vetted read-only consent, fixed failures, byte limits and ambiguous-write reload.
- `docs/SECURITY.md`: sticky MCP history gate/coordinator, OS-synthesized macOS
  encoding metadata, explicit env list, stable local installations, descendant
  escape/TOCTOU limits, provider disclosure and incomplete redaction.
- `docs/E2E.md`: actual mounted MCP Electron scenarios and artifacts; preserve the
  unattended macOS isolated runner requirement.
- `docs/ROADMAP.md`: only durable planning changes from accepted integration.

Remote/OAuth/HTTP MCP, package management, automatic reconnect, arbitrary shell,
write-capable MCP, OS isolation and Windows need separate approved work. Do not
claim broad production security or host resource isolation from this module.
