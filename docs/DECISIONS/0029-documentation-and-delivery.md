# ADR-0029: Maintain current knowledge and deliver without a task tracker

> **Accepted** Current documentation and direct delivery without a tracker.

## Context

The owner works directly with an agent on main. A second record of task progress became unnecessary.
Handwritten inventories drifted from the protocol. Appending each implementation to architecture and status
made routine work require reading unrelated history.

## Decision

Retire the Linear workflow, including mandatory issues, commit identifiers, status changes and evidence
comments. The current request sets scope. Report verification and remaining uncertainty directly to the owner.
Keep direct commits and pushes to main, local verification, owner UI acceptance and owner-only releases.

This replaces [ADR-0002](0002-documentation-and-tasks.md) and the tracker provisions of
[ADR-0012](0012-direct-to-main.md) and [ADR-0010](0010-lean-verification.md).
Earlier issue references identify historical context only.

Keep instructions short and route by task. Maintain one current explanation per topic.
Generate inventories from the module registry and contracts. Keep operational examples executable against
their schemas. Preserve decisions with their scope and successors. Retain reproducible findings with
evaluations. Git holds obsolete instructions and implementation history.

## Consequences

A new session can establish the current contract without access to a tracker. Transient plans can disappear
with a conversation, so move lasting decisions into this directory when made. Check generated references
locally. Human review still has to establish semantic correctness and applicability of old decisions.
