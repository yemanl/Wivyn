# ADR-0009: Exact-head local verification and optional manual Actions

> **Retired, 2026-11-09.** The local development loop (wivyn-loop) is no longer used and its policy page is deleted. Work follows [WORKFLOW](../WORKFLOW.md).

Status: owner-approved decision; takes effect through the linked owner-maintenance PR for Issue #81.

Supersedes the required hosted-CI portion of ADR-0002/ADR-0008 and the prior workflow. Product architecture, trust boundaries and mandatory test coverage remain unchanged.

## Context

The external controller already runs frozen dependency installation, docs, typecheck, core/integration/script tests, smoke, build, bundle-check and the complete actual Electron suite through OrbStack Docker/Linux/Xvfb on an immutable source snapshot. It stores synthetic artifacts privately and binds results to the exact commit and diff digest.

PR #80's tested head passed 64/64 isolated Electron tests locally. The hosted Electron test step also succeeded, but its artifact-upload step failed because the GitHub Actions storage quota was exhausted. Such an infrastructure error must not cause product-code rework or require duplicate hosted verification of every automated commit. The owner explicitly chose full local gates and manual-only optional Actions.

## Decision

- The trusted host controller owns mandatory full local verification. Desktop UI still requires real Electron plus Playwright; no browser-only substitute or native macOS fallback is allowed.
- Both Actions workflows use only `workflow_dispatch`, preserving optional hosted reproduction commands. Optional remote checks, including absent/pending/failing uploads, do not satisfy or block local acceptance gates. A real defect found by optional diagnostics remains review evidence.
- A fresh independent Reviewer examines every Issue criterion, full diff, connected source and actual exact-head local logs. It may not infer a pass from a Coding summary. Same-user logical Review remains a SHA-bound COMMENT, never formal self-approval.
- Before ordinary `--match-head-commit` merge, verify local HEAD and evidence diff identity and fetch/check that current main is an ancestor of the tested head. If main advanced, integrate it and repeat full verification and fresh review.
- After merge, verify main ancestry, equality of merged/tested trees and Issue closure before cleanup or next planning. Any discrepancy stops further automation for owner inspection.
- GitHub's actual merge restrictions, distinct-user approvals and unresolved review threads remain binding. This decision does not change repository rules, credential scopes or permit `--admin`/force pushes.
- Artifacts remain owner-local, with synthetic-only summaries in the PR. Manual hosted artifact uploads can still be affected by GitHub storage/billing restrictions; those diagnostics are optional.

## Recovery and limits

A local machine/OrbStack failure stops progress; it does not authorize skipping tests or using the owner's native GUI. Logs or evidence for a different head are invalid. Existing journals, worker locks, subprocess timeouts and bounded rework/error recovery remain. Request/session counts remain observational without quotas, as separately requested by the owner.

The controller cannot atomically lock GitHub main against an independent external writer. It checks main immediately before merge and verifies the resulting tree afterwards; an unexpected race blocks subsequent tasks for owner inspection, without automatic rollback or destructive recovery.

## Consequences and review

Routine automation does not require hosted compute, artifact storage or a readable protection API. The trusted owner-local controller and its retained evidence become the primary verification authority; it must remain outside model-writable workspaces. Review after the first local-gated feature delivery, before changes to controller trust or before enabling a second concurrent writer.
