# ADR-0002: Documentation and tasks

> **Superseded** See [ADR-0029](0029-documentation-and-delivery.md).

Original status: accepted; the branch and PR flow is superseded by [ADR-0012](0012-direct-to-main.md) and the CI docs gate by local verification ([ADR-0010](0010-lean-verification.md)).

## Decision
(Task tracking moved to Linear; the branch and PR flow is superseded by [ADR-0012](0012-direct-to-main.md).) GitHub Issues define scoped work; Codex implements via branches and PRs; the owner approves merges. ADRs explain enduring design choices; `docs/STATUS.md` must represent verified implementation reality. Docs checks run in CI.

## Consequences
Every implementation PR supplies verification evidence and updates impacted docs. See [workflow](../guides/development.md).
