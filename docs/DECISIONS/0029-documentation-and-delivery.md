# ADR-0029: Maintain current knowledge and deliver directly

> **Accepted** Work on main without a task tracker. Keep historical records in Git.

## Decision

One owner and an agent can define scope and discuss results directly. Commit verified changes
to main and push without a separate issue, branch or pull request. Report checks, failures
and remaining uncertainty in the conversation. Only the owner releases or deploys.

Keep information that helps the next reader make a correct change. Use one current explanation
per topic. Generate inventories from code and validate examples against the same schemas
that the product uses. Document significant choices with their reasons and consequences.

## Consequences

Review decisions against product intent and current evidence. Correct errors, remove obsolete
records and update references in the same change. Preserve stable IDs for surviving decisions.
Git keeps the earlier record. A discrepancy with code alone cannot establish a new owner policy.
See [maintenance](../guides/development.md#maintain-the-docs).
