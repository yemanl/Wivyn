# Wivyn documentation map

The documentation system is deliberately small, linked, and accountable. A [Linear](https://linear.app/yeman) issue is the executable task; the repository docs are durable product and engineering knowledge.

| Document | Answers | Update trigger |
| --- | --- | --- |
| [PRODUCT](PRODUCT.md) | Why, whom for, scope and principles | Product decision |
| [DESKTOP](DESKTOP.md) | Electron product architecture and Pi Durable process isolation (outdated: native app per [ADR-0019](DECISIONS/0019-native-core.md)) | Desktop direction or packaging decision |
| [E2E](E2E.md) | Real Electron + Playwright local merge gates, artifacts and optional manual Actions (outdated with Electron) | Every Desktop UI and test infrastructure change |
| [ARCHITECTURE](ARCHITECTURE.md) | Boundaries and technical design | Structural change |
| [FILE-CONFIGURATION](FILE-CONFIGURATION.md) | Model, Graft, Vines, Web and MCP home files and v17 settings | File configuration change |
| [CONTRACTS](CONTRACTS.md) | GUI-engine protocol and deferred extensions | Transport change |
| [SECURITY](SECURITY.md) | Trust, approvals and data handling | Any new capability/tool |
| [EVALS](EVALS.md) | Baselines and hill-climbing | Any quality/perf optimization |
| [DESIGN BASELINE](design/README.md) | Owner-selected redesign reference, tokens, banned elements, component stack (partly outdated) | Visual direction or UI dependency change |
| [DESIGN-PREVIEW](DESIGN-PREVIEW.md) | Historical Issue #18 shell; interactions the redesign must preserve | Preserved interaction change |
| [BRAND](BRAND.md) | Wivyn identity, visual behavior | Visual and copy change |
| [ROADMAP](ROADMAP.md) | Priorities and staged gates (outdated: see ADR-0019 and Linear) | Scope/priority changes |
| [STATUS](STATUS.md) | What demonstrably exists right now | Every implementation change |
| [WORKFLOW](WORKFLOW.md) | Linear issue -> commits on main -> acceptance | Process changes |
| [DECISIONS](DECISIONS/README.md) | Why significant choices were made | New/reversed choice |
| [GLOSSARY](GLOSSARY.md) | The old names of Wivyn's parts (outdated: plain names per ADR-0019) | A new part or a rename |
| [REFERENCES](REFERENCES.md) | External sources and version notes | Upstream/API review |

## Document lifecycle

- **Proposed**: concept, not implemented. Link to a Linear issue when scheduled.
- **Accepted decision**: record in an ADR, including the consequences.
- **Implemented**: demonstrated on `main` with reproducible validation; update STATUS.
- **Deprecated**: retain history, point to the superseding decision.

Use Linear as the task backlog and progress tracker; commits on `main` are the implementation record. Do not maintain a second independent task board in docs or GitHub Issues. The [Roadmap](ROADMAP.md) gives priorities, not live completion claims.

## Change policy

- Each change updates the relevant docs in the same commit; do not defer documentation cleanup.
- Prefer linking to a canonical document, not duplicating paragraphs across documents.
- Architectural reversals get a new ADR marked as superseding the previous decision.
- Keep descriptions candid. No benchmark, feature, or test is "done" without evidence.
- `node scripts/check-docs.mjs` verifies required files and local Markdown links.

See [controlled local automation](AUTONOMOUS-DEVELOPMENT.md) for the approved serial controller workflow and role/merge exceptions.

## Workflow roles

- **Product owner:** chooses priorities, approves risky actions, accepts finished issues.
- **Claude:** turns requests into Linear issues, implements them on `main`, tests, documents, pushes and updates Linear.

See [WORKFLOW](WORKFLOW.md) for the exact contract.
