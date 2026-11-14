# ADR-0003: Local-first safety

> **Superseded** by [ADR-0014](0014-v2-architecture.md) (the agent is not gated: no authority checks for host changes or side effects) and [ADR-0019](0019-native-core.md) (no loopback engine: the core talks to the app over stdio). Provider secrets still stay in the core; see [SECURITY](../SECURITY.md).

Status: accepted as policy; controls pending implementation.

## Decision
Restrict engine to loopback by default, keep provider secrets on engine, require explicit authority for host modifications and external side effects. Do not auto-merge or silently self-modify security policies.

## Consequences
Coding tool enablement requires a safety gate. See [security](../SECURITY.md).
