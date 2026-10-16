# P1-005B — standalone opt-in MCP client

Implements [#54](https://github.com/Yeman-sker/Wivyn/issues/54) under the frozen
[#52](https://github.com/Yeman-sker/Wivyn/issues/52) ownership contract. Base is
latest `origin/main` at start, `c213bfad5a333bde4a57d406c5afd6929a61a8f4` (merged
Stage 0 PR #59); this is a recorded base, not a historical-SHA integration pin.
No production bootstrap, HTTP, IPC, shared export, main Renderer, dependency,
lockfile or other track changes. Owner review is required; do not self-merge.

## Delivered behavior

`McpService.open(configs, persistence, knownSecrets)` validates trusted Engine
configuration and loads authorization without spawning. Servers and tools start
disabled. Owner `setServer` persists explicit executable/configuration consent;
owner `connect` starts exactly one managed process and negotiates **2026-07-28**.
No automatic start on load/restart, automatic reconnect, retry, package install,
remote transport, OAuth, sampling, roots, elicitation or secondary Agent exists.
Reconnect means another explicit owner Connect operation; it never retries a
pending tool call. A global one-operation limit rejects concurrency as `busy`.

Discovery requires tools capability and one bounded list page. Tool identity is
a canonical SHA-256 of the entire validated definition (including description,
schema and annotations). Tools require separate explicit owner attestation that
they have been reviewed as read-only. `readOnlyHint` grants nothing. Before each
list/call/enable, the service verifies executable/configuration identity and
freshly requests the tool list without a client cache. Changed/unknown/revoked
identities cannot execute. An owner can revoke a tool while disconnected or
after its definition changes; revocation does not require a successful discovery.
Disabling a server stops it, including when executable validation now fails.

Executable identity includes canonical absolute path, bounded SHA-256 contents,
device/inode/mode, fixed args, explicit environment, canonical cwd identity, and
contents/identity of absolute file arguments. Symlink paths, shells, package
launchers and eval flags are rejected. Node/Python entry scripts must be absolute
file arguments. Absolute arguments currently must be regular files; select a
working directory using `cwd`, not a directory-valued absolute argument. Relative
arguments are fixed trusted configuration, not model input. Transitive runtime
imports/dependencies and relative data files are **not** recursively fingerprinted:
only approve stable owner-controlled installations and working directories.

`createMcpExtension(ports)` uses the actual pinned Pi Durable 1.2.0
`defineExtension`, `defineTool`, `section` registration. Exactly
`mcp_list_tools` and `mcp_call` are model-callable; **both use `replay: "unsafe"`**.
No owner management method appears in model parameters. Strict pre-validation
prevents native argument coercion and raw argument error echoes. MCP execution
uses a single `Client.request` with the SDK's exported Standard Schemas instead
of `callTool`, avoiding definition-refresh/retry and input-required/task loops.
The modern wire codec validates `resultType` then removes it from the logical
result; the implementation consumes the logical `content` representation.

Only bounded text results are returned. Image/audio/resource blocks are refused;
unknown metadata/structured content is dropped. Every model result is explicitly
untrusted. Server descriptions/schemas stay tool data, never system prompt text.
Known Engine secrets supplied via `knownSecrets`, obvious bearer/key strings,
absolute-path patterns, terminal controls and bidi override controls are redacted.
Redaction is defense in depth: arbitrary secrets, encodings and paraphrases are
not detectable. No protection against reasoning-level prompt injection is claimed.
Tool inputs/results can reach the configured model and private SQLite history.

## Persistence and private history

The injected `McpSettingsPort` is Engine-owned; `save` must complete only after a
durable commit. One service owns the port. Strict versioned settings fail closed
on corruption; an ambiguous save poisons the service and stops its children until
reopen. `createMcpSettingsPort(harness)` uses `wivyn.mcp.settings` on the **existing
Session**, through native Harness commits. It never opens another SQLite database.
The sticky `privateHistory` bit is committed before any process starts and cannot
be cleared through this adapter. Disabling everything or removing all startup
configurations preserves the bit. Startup itself never replays MCP invocations.

This is a module primitive, **not a delivered HTTP privacy gate**. The Integrator
must inspect persisted settings before native configure/recovery and install the
private IPC/HTTP exclusion and shared admission coordinator. See
[integration instructions](integration.md). Those shared files are reserved for D;
`docs/STATUS.md` and other shared architecture/security docs are deliberately not
edited by B. Their required change map is in that page.

## Resource and environment boundary

| Resource | Enforced bound |
| --- | --- |
| Configured servers / tools per server | 8 / 32; duplicate IDs/names rejected |
| Concurrent service operations | 1; excess rejected, never queued |
| Protocol | Pinned 2026-07-28; SDK client 2.3.1; one list page |
| Wire buffer / lifetime stdout | 65,536 bytes / 32 × 65,536 bytes |
| Lifetime stderr | 65,536 bytes, discarded, never logged |
| Input / schema / projected output | 8,192 / 8,192 / 48,000 serialized UTF-8 bytes |
| Schema complexity | 128 nodes, depth 8; strict finite subset |
| Text content blocks | 32 maximum; no non-text blocks |
| Protocol operation timeout | 2 seconds; abort stops connection |
| Teardown | SIGTERM, 300 ms grace, SIGKILL to process group; await direct-child exit |
| Hashed file | 160 MB, checked during streaming and checked for changes afterward |

Schema support: object/array/string/number/integer/boolean/null, properties,
required, `additionalProperties: false`, items, enum, simple numeric/string/array
bounds, title/description. Refs, patterns/regex, formats, combinators and unknown
keywords fail closed. SDK's **installed AJV export** compiles this subset in
strict, no-coercion mode; no added validator dependency. Unsupported schemas fail
the connection/discovery instead of exposing a partially usable catalog.

`SafeStdioTransport` implements the SDK's actual `Transport` interface. Node
`spawn` receives only the supplied allowlisted **LANG/LC_ALL/TZ** entries, with
`shell: false`, explicit cwd, private pipes and a dedicated POSIX process group.
It does not use the SDK stdio helper that merges default inherited environment.
The real child test injects canaries into HOME, PATH, USER, SHELL, NODE_OPTIONS,
PYTHONPATH, WIVYN_MODEL_API_KEY, ELECTRON_RUN_AS_NODE and
__CF_USER_TEXT_ENCODING; none reaches the child. On macOS the child runtime/OS
independently synthesizes a `__CF_USER_TEXT_ENCODING` value (UID and locale
metadata), even under `/usr/bin/env -i`. The test checks its hex-only form, proves
it is not the parent's canary, then requires the rest of the environment to equal
`{ LANG: 'C' }`. This platform-added metadata is an explicit boundary observation,
not an assertion of a literally empty macOS environment.

The fixture verifies direct child cleanup, SIGTERM-resistant child escalation,
and a same-group descendant. Descendants that deliberately detach/escape the
process group, hostile filesystem replacement races, CPU/memory consumption by
arbitrary native software, uninterruptible kernel I/O and power-loss durability
are not controlled by this adapter. **Trusted local stdio is not an OS sandbox.**
Windows is rejected. No native macOS Electron, Windows, packaging/ASAR or hostile
server security certification is claimed.

## Standalone UI

`McpManager({client})` / `McpPanel({model})` live only under
`apps/renderer/src/features/mcp/`. Injected `McpManagementClient` carries strict
public DTOs, never executable paths, fixed arguments, environment, provider keys,
native handles or SQLite. Owner controls show server status, explicit enable and
Connect/Disconnect, current tool identity/schema, and individual read-only
attestation/disable. Plain React text escapes hostile descriptions. Errors map to
fixed actionable text. No optimistic grants, auto-reconnect or mutation retries.
An ambiguous write locks mutations until a successful explicit status reload.

The design reuses the existing neutral desktop `--ink`, `--surface`, `--divider`
tokens and system font. Native buttons/disclosures, live status, alerts, keyboard
focus, wrapping and forced-colors support avoid new UI dependencies and motion.
The component is not mounted in the product. Tests use real React SSR plus its
observable model, following existing repository component tests; these are not
claims of mounted Electron MCP UI acceptance.

## Reproduce and actual results

Host: macOS arm64; Node **22.22.3**, pnpm **10.6.0**, TypeScript **5.9.3**;
MCP Client/Core **2.3.1**; Pi Durable/Pi AI/Chord **1.2.0**. Synthetic offline
JSON-RPC stdio server and loopback SSE model only; no real keys/services or user
files. Native integration uses **real Harness + node:sqlite**, not a mock runtime.

| Check | Command | Result |
| --- | --- | --- |
| Frozen install | `pnpm install --frozen-lockfile` | Passed |
| Module + standalone React tests | `pnpm exec tsx --conditions=development --test apps/engine/src/mcp/*.test.ts apps/renderer/src/features/mcp/*.test.ts` | **24/24 passed** |
| Workspace + desktop typecheck | `pnpm typecheck` | Passed |
| Standalone compiled ESM | `pnpm exec esbuild apps/engine/src/mcp/index.ts --bundle --platform=node --format=esm --packages=external` plus import assertions | Passed; actual native exports import |
| Build | `pnpm build` | Passed; no production registration of this module |
| Existing full tests | `pnpm test` | **277 core/integration + 20 script tests passed** |
| HTTP smoke | `pnpm smoke` | Passed |
| Bundle boundary | `pnpm bundle-check` | Passed |
| Actual isolated Electron regressions | `pnpm e2e:isolated` | **41/41 passed**, no skips/retries; Linux arm64, embedded Node 24.21.0 |
| Documentation | `node scripts/check-docs.mjs` | Passed |
| Owned-path / whitespace checks | `git diff --check`; inspect changed path list | Only B-owned paths |

Module tests are explicitly invoked: default repository globs do not yet include
`mcp/**` or standalone MCP React tests, and production engine build entrypoints do
not reach the module. D owns that wiring. The isolated Electron run verifies the
existing product and Stage 0 utilityProcess compatibility, **not mounted MCP
behavior**. It completed before the final module-only adversarial-test/hardening
pass; production-connected files were unchanged. No native GUI was launched.

Raw command outputs are in [verification.txt](verification.txt); isolated runner
and Playwright totals are in [electron-result.json](electron-result.json). Full
synthetic screenshots/traces/reports remain locally at
`/private/tmp/wivyn-54/e2e-artifacts/run-CdKxZb/` (not committed). The runner removed
its container and per-run image. Test development exposed and corrected the SDK
logical-result/wire distinction, macOS synthesized encoding variable, shutdown
behavior, and native parallel-tool busy handling; only the final passing module
run is counted above.

## Acceptance map

| Acceptance | Demonstrated evidence |
| --- | --- |
| Discover/connect/call/reconnect/shutdown | Service test and real native list/call ToolTasks |
| Disabled default / per-tool owner consent | Disabled initial snapshot, rejected connect, rejected unknown tool and forged grant args |
| Schema/current identity validation | Strict AJV inputs, description change invalidation, changed executable/config grant defaults disabled |
| Unknown/revoked/disabled tools | No dispatch; disconnected/changed-definition revocation persists |
| Resource/malformed/untrusted results | Oversize/stdout/stderr, invalid JSON/UTF-8, invalid content and non-text blocks refused |
| Failure/timeouts/cleanup | Handshake/call timeout, child exit, cancellation, SIGKILL escalation, same-group descendant, close during call |
| Environment boundary | Assertions on the actual spawned process environment with parent canaries |
| Persistent restart authorization | Native Session settings survive SQLite close/reopen; disconnected until explicit owner Connect |
| Actual native tool execution | Real model SSE → list ToolTask → call ToolTask → model result; two terminal `pi.tool` rows |
| Interrupted unsafe recovery | Native durable `execute/replay=unsafe` checkpoint inspected before restart; recovery reports partial-run warning; fixture call count stays **1**, including another reopen |
| Source distrust | Static prompt guidance, untrusted JSON, known-secret/path/control filtering, escaped React text |
| Standalone management behavior | Real React render, observable mutations/busy/uncertain status, malformed reply and sanitized failure tests |

No performance, exactly-once, secure deletion, generalized prompt-injection or
OS sandbox claim. Scope ends at this independently testable module and PR.
