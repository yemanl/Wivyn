# Wivyn documentation map

The documentation system is deliberately small, linked, and accountable. A [Linear](https://linear.app/yeman) issue is the executable task; the repository docs are durable product and engineering knowledge.

Start with [ARCHITECTURE](ARCHITECTURE.md) for where things live and [STATUS](STATUS.md) for what works today.

| Document | Answers | Update when |
| --- | --- | --- |
| [PRODUCT](PRODUCT.md) | What Wivyn is, for whom, and its principles | A product decision |
| [BRAND](BRAND.md) | Identity, voice and visual behaviour | Visual or copy direction changes |
| [design](design/README.md) | The visual baseline: the 藤雾 palette and the shell (partly outdated) | Visual direction changes |
| [ARCHITECTURE](ARCHITECTURE.md) | Processes, the repository map, modules, and where to look | Structure changes |
| [FEATURE-MAP](FEATURE-MAP.md) | User-facing UI atlas & verified accessibility IDs for runtime checks | A UI surface or accessibility ID changes |
| [STATECHARTS](STATECHARTS.md) | Mermaid statecharts for conversation turns, mind pulse/sleep, and LayerFS workspaces | A core lifecycle transition changes |
| [PROTOCOL](PROTOCOL.md) | Every method and event between the app and the core | A contract changes |
| [CONFIGURATION](CONFIGURATION.md) | Channel storage, mind databases, model, Skills, Web and MCP | A home file changes |
| [RELEASE-030](RELEASE-030.md) | Owner upgrade steps and 0.3.0 verification | Release preparation |
| [STATUS](STATUS.md) | What works on `main` today | Every change to what Wivyn can do |
| [WORKFLOW](WORKFLOW.md) | Linear issue → commits on `main` → acceptance | The process changes |
| [EVALS](EVALS.md) | The coding evaluation and baselines | An evaluation changes |
| [REFERENCES](REFERENCES.md) | External sources and version notes | An upstream review |
| [DECISIONS](DECISIONS/README.md) | Why significant choices were made (ADRs) | A choice is made or reversed |
| [archive](archive/) | Outdated pages kept for history; do not follow them | A page goes out of date |

## Document lifecycle

- **Proposed**: concept, not implemented. Link to a Linear issue when scheduled.
- **Accepted decision**: record in an ADR, including the consequences.
- **Implemented**: demonstrated on `main` with reproducible validation; update STATUS.
- **Deprecated**: retain history, point to the superseding decision.

Use Linear as the task backlog and progress tracker; commits on `main` are the implementation record. Do not maintain a second independent task board in docs or GitHub Issues. Live priorities live in Linear; [archive/ROADMAP.md](archive/ROADMAP.md) is historical only.

## Change policy

- Each change updates the relevant docs in the same commit; do not defer documentation cleanup.
- Prefer linking to a canonical document, not duplicating paragraphs across documents.
- Architectural reversals get a new ADR marked as superseding the previous decision.
- Keep descriptions candid. No benchmark, feature, or test is "done" without evidence.
- `pnpm run docs` (`scripts/docs.mjs`) verifies required files and local Markdown links.


## Workflow roles

- **Product owner:** chooses priorities, gives design feedback and accepts finished issues.
- **Implementer:** turns requests into Linear issues, implements them on `main`, tests, documents, pushes and updates Linear.

See [WORKFLOW](WORKFLOW.md) for the exact contract.
