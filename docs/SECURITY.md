# Security and privacy baseline

> **Superseded for the agent, 2026-10-23 ([ADR-0014](DECISIONS/0014-v2-architecture.md)).** Wivyn is for the owner's own use and the agent is not gated: writes, shell, network and tool use need no approval, and the tool gates, approval rules and coding-tool release gate below no longer apply. What still holds: the Electron renderer boundary, provider secrets staying in the Engine, and private data staying out of Git. The rest of this page is history.

Status: **policy adopted**, durable Engine controls merged in PR #4; the Electron Desktop boundary is implemented and tested in merged PR #14 (Issue #13). No production-security claims.

## Threat model

Untrusted model output, websites, project files, downloaded documents, and tool results may contain malicious instructions. Agent tools can change the host filesystem, access local credentials, or transmit data over the network. Self-modification adds the risk of security-policy bypass.

## Electron Desktop security boundary

- Sandbox the renderer; `nodeIntegration: false`, `contextIsolation: true`, restrictive CSP and local packaged content only. Do not enable `webSecurity: false` or dangerous navigation/popups.
- Only a narrow, validated `contextBridge` preload API reaches main. Never expose raw `ipcRenderer`, generic channels, filesystem operations, provider keys or `require` to the renderer.
- Electron main validates each IPC request schema and sender; deny unsolicited permission requests and external navigation. Treat LLM output/Markdown as untrusted text.
- Pi Durable Harness and SQLite stay in a separate Engine worker; the tested Electron utilityProcess loads built ESM and node:sqlite. Worker-owned secrets must not cross UI/logs/artifacts. Fail closed on missing/invalid runtime or startup lock.
- Production renderer must not call the existing unauthenticated loopback HTTP adapter directly. Prove a private Engine channel (or documented authenticated local IPC) with tests before exposing private conversation data.
- Playwright E2E on **real Electron** must verify renderer isolation, deterministic Pi Durable persistence, retry safety and process cleanup. Browser-only mock E2E is insufficient.

See [DESKTOP](DESKTOP.md), [E2E](E2E.md), and [ADR-0006](DECISIONS/0006-electron-desktop-e2e.md). The actual Electron suite verifies sandbox preferences, absence of Node globals/raw IPC, blocked HTTP, denied geolocation/popups/navigation, rejected extra-window IPC, safe provider errors, idempotency and cleanup. Local renderer assets also pass the secret/runtime bundle scan.

## Minimum safeguards before broad tool access

- Local engine binds to `127.0.0.1` by default and rejects untrusted origins. Remote access requires a separate security design.
- Credentials are engine-only environment variables or trusted local secret storage. They are never bundled into GUI assets or diagnostics.
- Workspace allowlist; reject filesystem paths escaping configured roots (including symlink traversal).
- Read-only tools first; write, shell, network upload, destructive actions, and external side effects require explicit bounded permissions or approval.
- Approval displays action, target, scope, and expected side effects. Denial must fail closed.
- No unattended irreversible actions; use idempotency keys and recovery checks where possible.
- Log metadata with redaction and configurable retention. Never log secrets or complete private prompt history as telemetry by default.
- Memory data must be user-readable, editable, deletable, and not silently shared with providers beyond the explicit model request.
- Separate trusted app instructions from untrusted retrieved documents and tool output.
- No automatic merging or deployment of agent-generated code. No self-edit of permission policy without owner review.

## Release gate for coding tools

Before enabling writable `read/write/edit/bash` combinations: demonstrate traversal/symlink restrictions, deny-path tests, shell-command policy, approval flows, interrupted-task behavior, and a way to stop ongoing work.

## Data lifecycle

SQLite files, user memories, provider keys, transcripts, and local traces live outside Git. Document export and deletion behavior before calling the memory feature complete. `.gitignore` is defense in depth, not permission enforcement.

## Current local engine controls

Heartwood starts no network listener; it is reachable only through Electron's private utility-process port. There is no client authentication beyond that process boundary, so this is a same-user local design, not a multi-user one.

Provider access is opt-in with an explicit endpoint, model and Engine-only key. The configured provider receives conversation context. URL credentials, query strings and fragments are rejected, and provider requests refuse redirects. Main forwards provider settings to Heartwood at startup and deletes them from its own environment before creating the renderer.

Only Heartwood writes SQLite. An exclusive ownership lock fails closed after crashes until manually recovered. Local data includes prompts, answers, tool output and runtime failure records that can contain provider details; keep it private. This is not encrypted storage. Public snapshots exclude raw errors and provider diagnostics.

Main limits renderer payloads by schema and byte size, bounds worker requests and timeouts, and validates every reply. The app-local protocol serves only the index and hashed JS/CSS; the CSP denies network, frame and object content. Production preload has no test or fault controls. E2E launches from a temporary working directory with an allowlisted environment and synthetic offline settings, so developer `.env` files and real keys never enter screenshots or traces. Installer hardening, OS secret storage and the Windows lifecycle remain separate gates.

## Conversation boundary

Conversation IDs are strict public UUIDs mapped by Heartwood-owned metadata to native handles. Reads, admissions, request comparisons and answer lookup use the resolved conversation only; unknown IDs are refused. Archive is metadata, not deletion, cancellation or provider-history erasure.

Main's private mode-0600 `desktop-pending.json` retains up to 64 conversation-bound unresolved inputs; only an exact conversation/request/message snapshot match removes an entry. `desktop-selection.json` stores only the selected public ID. Pending-journal corruption or write uncertainty fails journal access closed until a relaunch rereads disk; only the validated capacity rejection proves nothing was written or admitted. Selection corruption warns and preserves the file.

## Issue #41 unattended E2E host isolation

On macOS, Agents use the Docker/Linux/Xvfb runner, with source allowlisting,
no host mounts/sockets/environment forwarding, no runtime external network and
non-root Electron with its Chromium sandbox enabled. The pinned Moby default seccomp
profile plus three namespace syscall allowances permits nested sandbox namespace creation without privileged mode or
additional capabilities. Native E2E requires explicit owner opt-in at both
command, Playwright-config and shared fixture entrypoints (including default CLI
discovery without `-c`); no Docker failure may trigger native
fallback. The runner rejects non-Unix Docker endpoints before source upload, pins all
operations to the resolved socket and uses the daemon-bound default builder;
remote buildx selections/endpoint overrides cannot redirect builds or cleanup.
The local CLI/configuration/socket remain trusted, including any socket proxy.
Only synthetic fixture artifacts are exported to unique host folders.
See [E2E protocol and limits](E2E.md), including consent for any clipboard sentinel
and cleanup limits after SIGKILL/daemon failure.

## Skills, Vines, MCP and Activity

File Skills in `~/.wivyn/skills` are untrusted instructions the model reads on demand. Vines in `~/.wivyn/extensions` and MCP servers in `mcp.json` are code the owner chose to run with the owner's permissions; neither is sandboxed ([ADR-0014](DECISIONS/0014-v2-architecture.md)).

Activity crosses strict private v5 IPC with a pinned attachment identity and bounded mailboxes. Projections omit reasoning, prompts, tool arguments and results, credentials, diagnostics and native handles; tool names pass only when they are well-formed identifiers. Known private roots and credentials, plus obvious path and secret patterns, are redacted from visible assistant text. Redaction is defense in depth, not general secret detection.
