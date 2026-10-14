# ADR-0003: Local-first safety

Status: accepted as policy; controls pending implementation.

## Decision
Restrict engine to loopback by default, keep provider secrets on engine, require explicit authority for host modifications and external side effects. Do not auto-merge or silently self-modify security policies.

## Consequences
Coding tool enablement requires a safety gate. See [security](../SECURITY.md).
