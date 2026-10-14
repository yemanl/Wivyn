# Security and privacy baseline

Status: **policy adopted**, durable Engine controls merged in PR #4; Electron Desktop security requirements accepted as a plan but **not implemented or verified**. No production-security claims.

## Threat model

Untrusted model output, websites, project files, downloaded documents, and tool results may contain malicious instructions. Agent tools can change the host filesystem, access local credentials, or transmit data over the network. Self-modification adds the risk of security-policy bypass.

## Planned Electron Desktop security boundary (not yet implemented)

- Sandbox the renderer; `nodeIntegration: false`, `contextIsolation: true`, restrictive CSP and local packaged content only. Do not enable `webSecurity: false` or dangerous navigation/popups.
- Only a narrow, validated `contextBridge` preload API reaches main. Never expose raw `ipcRenderer`, generic channels, filesystem operations, provider keys or `require` to the renderer.
- Electron main validates each IPC request schema and sender; deny unsolicited permission requests and external navigation. Treat LLM output/Markdown as untrusted text.
- Pi Durable Harness and SQLite stay in a separate Engine worker; prefer testing `utilityProcess` compatibility. Worker-owned secrets must not cross UI/logs/artifacts. Fail closed on missing/invalid runtime or startup lock.
- Production renderer must not call the existing unauthenticated loopback HTTP adapter directly. Prove a private Engine channel (or documented authenticated local IPC) with tests before exposing private conversation data.
- Playwright E2E on **real Electron** must verify renderer isolation, deterministic Pi Durable persistence, retry safety and process cleanup. Browser-only mock E2E is insufficient.

See [DESKTOP](DESKTOP.md), [E2E](E2E.md), and [ADR-0006](DECISIONS/0006-electron-desktop-e2e.md). These are **future implementation gates**.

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

The engine listens only on 127.0.0.1, enforces exact Host and GUI Origin, rejects null/foreign origins, and allows no-Origin local CLI clients. This is a trusted local-process boundary without authentication. Any trusted local process or allowed GUI can read private conversation history and submit configured model work. Remote access requires separate design.

JSON inputs have strict schemas, a 16 KiB body limit, five-second request/header timeout settings, and a 32-header limit. All endpoints, including snapshots, enforce the same origin boundary. Runtime failures expose fixed messages. No tools or extensions are enabled; model output cannot execute filesystem or shell actions.

Provider access is opt-in with an explicit endpoint, model, and engine-only key. The configured provider receives conversation context. HTTPS is required except explicit 127.0.0.1 gateways. URL credentials, query strings, and fragments are rejected. Local gateway upstream routing is the user's responsibility. No ambient key fallback is used. The supervisor loads .env only into the engine child; CI scans web assets for injected fake key sentinels and accidental Pi Durable references.

Only the engine writes SQLite. An exclusive ownership lock fails closed after crashes until manually recovered. Local data includes prompts, answers, and internal runtime failure records that can contain provider details; keep it private. Public snapshots exclude raw errors, thinking, partial output, and tool internals. Routine logs suppress runtime/provider reports. This is not encrypted storage, a retention policy, or a complete privacy export/delete feature. See [README recovery instructions](../README.md).

Coding-tool approvals, remote authentication, secret-store integration, and memory lifecycle gates remain pending. Do not infer production security from passing local boundary tests.
