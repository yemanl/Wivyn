# ADR-0003: Local-first safety

> **Superseded** Agent authority [ADR-0014](0014-v2-architecture.md) and process boundary [ADR-0019](0019-native-core.md).

Original record: accepted as policy; controls pending implementation.

## Decision
Restrict engine to loopback by default, keep provider secrets on engine, require explicit authority for host modifications and external side effects. Do not auto-merge or silently self-modify security policies.

## Consequences
Coding tool enablement requires a safety gate. See security.
