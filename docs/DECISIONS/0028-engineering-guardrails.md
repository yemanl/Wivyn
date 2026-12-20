# ADR-0028: Check engineering boundaries locally

> **Accepted** Enforce structural rules mechanically and verify behavior at its real boundary.

## Decision

Direct delivery to main makes local feedback important. Use typechecking, lint and
[guardrails](../../scripts/guardrails.ts) for constraints such as module dependencies,
clock injection, native design tokens and feature map references. Compare existing debt
against [recorded budgets](../../scripts/guardrails-baseline.json). Tighten budgets as debt falls.

Protect durable state, protocol validation and important journeys with executable tests.
Use property tests for invariants with many possible input sequences. Test actual window
behavior through the native smoke suite and owner review.

## Consequences

Keep checks reproducible and report gaps. Do not increase a budget just to pass a check.
Static checks cannot establish runtime performance or owner acceptance.
See [verification](../guides/verification.md).
