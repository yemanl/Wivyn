# Security and privacy baseline

Status: **policy adopted for the project**, controls not yet implemented. No production-security claims.

## Threat model

Untrusted model output, websites, project files, downloaded documents, and tool results may contain malicious instructions. Agent tools can change the host filesystem, access local credentials, or transmit data over the network. Self-modification adds the risk of security-policy bypass.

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
