# ADR-0008: Controlled local serial development

> **Retired, 2026-11-09.** The local development loop (wivyn-loop) is no longer used and its policy page is deleted. Work follows [WORKFLOW](../WORKFLOW.md).

Status: Proposed until owner merges this governance PR; accepted by that manual merge.

## Context

The owner requested a local pi/gh/Git/launchd development loop. The prior workflow permits only manually dispatched work and manual merges.

## Decision

Adopt the canonical local automation policy (deleted). It narrowly supersedes manual-only dispatch and feature-merge rules in ADR-0002/workflow, retaining every product and security invariant. One external Node controller manages one Issue/PR, separate serial Coding/Reviewer pi sessions, isolated tests and SHA-bound non-admin merges. No product runtime changes.

## Consequences

Owner approves this migration and all future policy/security/dependency/harness changes. GitHub rules and distinct-user approvals remain binding. Protection API readability is not a prerequisite; normal GitHub server rules remain binding. Validation/Actions policy is superseded by [ADR-0009](0009-local-verification-gates.md). Private runtime state stays outside the repository; this ADR does not claim a completed autonomous cycle.

## Review

Review after the first fully verified feature merge, or before changing controller privileges.
