# Wivyn documentation map

The documentation system is deliberately small, linked, and accountable. The GitHub Issue is the executable task; the repository docs are durable product and engineering knowledge.

| Document | Answers | Update trigger |
| --- | --- | --- |
| [PRODUCT](PRODUCT.md) | Why, whom for, scope and principles | Product decision |
| [DESKTOP](DESKTOP.md) | Electron product architecture and Pi Durable process isolation | Desktop direction or packaging decision |
| [E2E](E2E.md) | Real Electron + Playwright local merge gates, artifacts and optional manual Actions | Every Desktop UI and test infrastructure change |
| [ARCHITECTURE](ARCHITECTURE.md) | Boundaries and technical design | Structural change |
| [CONTRACTS](CONTRACTS.md) | GUI-engine protocol and deferred extensions | Transport change |
| [P1-006-CONTRACT](P1-006-CONTRACT.md) | Frozen proactive task delivery DTOs, ports and A/B/C/D handoff | P1-006 shared contract change |
| [SECURITY](SECURITY.md) | Trust, approvals and data handling | Any new capability/tool |
| [EVALS](EVALS.md) | Baselines and hill-climbing | Any quality/perf optimization |
| [DESIGN BASELINE](design/README.md) | Owner-selected redesign reference, tokens, banned elements, component stack | Visual direction or UI dependency change |
| [DESIGN-PREVIEW](DESIGN-PREVIEW.md) | Historical Issue #18 shell; interactions the redesign must preserve | Preserved interaction change |
| [BRAND](BRAND.md) | Wivyn identity, visual behavior | Visual and copy change |
| [ROADMAP](ROADMAP.md) | Priorities and staged gates | Scope/priority changes |
| [STATUS](STATUS.md) | What demonstrably exists right now | Every implementation PR |
| [WORKFLOW](WORKFLOW.md) | Issue -> Codex -> PR -> acceptance | Process changes |
| [DECISIONS](DECISIONS/README.md) | Why significant choices were made | New/reversed choice |
| [REFERENCES](REFERENCES.md) | External sources and version notes | Upstream/API review |
| [BOOTSTRAP](BOOTSTRAP.md) | Repo creation/import steps | Setup changes |

## Document lifecycle

- **Proposed**: concept, not implemented. Link to an Issue when scheduled.
- **Accepted decision**: record in an ADR, including the consequences.
- **Implemented**: demonstrated by a merged PR and reproducible validation; update STATUS.
- **Deprecated**: retain history, point to the superseding decision.

Use GitHub Issues as the task backlog and GitHub PRs as the implementation record. Do not maintain a second independent task board in docs. The [Roadmap](ROADMAP.md) gives priorities, not live completion claims.

## Change policy

- Each PR updates the relevant docs in the same PR; do not defer documentation cleanup.
- Prefer linking to a canonical document, not duplicating paragraphs across documents.
- Architectural reversals get a new ADR marked as superseding the previous decision.
- Keep descriptions candid. No benchmark, feature, or test is "done" without evidence.
- `node scripts/check-docs.mjs` verifies required files and local Markdown links.

See [controlled local automation](AUTONOMOUS-DEVELOPMENT.md) for the approved serial controller workflow and role/merge exceptions.

## Workflow roles

- **Product owner:** chooses priorities, approves risky actions, merges accepted PRs.
- **ChatGPT:** refines requests into testable GitHub Issues, reviews PR evidence and suggests next tasks.
- **Codex:** implements only the assigned Issue, tests, documents, and opens a PR.

See [WORKFLOW](WORKFLOW.md) for the exact contract.

P1-006D production integration on the review branch is mapped in [STATUS](STATUS.md#p1-006d-production-integration-67-owner-review-pending) and [connected/Electron evidence](evidence/p1-006d/README.md). Stage 0 and standalone module evidence remains historical; integration acceptance awaits owner review. The independently changed #62 state is recorded in STATUS.
