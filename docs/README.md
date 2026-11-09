# Wivyn documentation map

The documentation system is deliberately small, linked, and accountable. A [Linear](https://linear.app/yeman) issue is the executable task; the repository docs are durable product and engineering knowledge.

Start with [ARCHITECTURE](ARCHITECTURE.md) for where things live and [STATUS](STATUS.md) for what works today.

| Document | Answers | Update when |
| --- | --- | --- |
| [PRODUCT](PRODUCT.md) | What Wivyn is, for whom, and its principles | A product decision |
| [BRAND](BRAND.md) | Identity, voice and visual behaviour | Visual or copy direction changes |
| [design](design/README.md) | The visual baseline: the 藤雾 palette and the shell (partly outdated) | Visual direction changes |
| [ARCHITECTURE](ARCHITECTURE.md) | Processes, the repository map, modules, and where to look | Structure changes |
| [PROTOCOL](PROTOCOL.md) | Every method and event between the app and the core | A contract changes |
| [CONFIGURATION](CONFIGURATION.md) | The home files: model, Skills, memory, Web and MCP | A home file changes |
| [SECURITY](SECURITY.md) | Trust boundaries and data handling (owner-maintained) | A boundary changes |
| [STATUS](STATUS.md) | What works on `main` today | Every change to what Wivyn can do |
| [WORKFLOW](WORKFLOW.md) | Linear issue → commits on `main` → acceptance | The process changes |
| [EVALS](EVALS.md) | The coding evaluation and baselines | An evaluation changes |
| [AUTONOMOUS-DEVELOPMENT](AUTONOMOUS-DEVELOPMENT.md) | The local development loop's policy | The loop's policy changes |
| [REFERENCES](REFERENCES.md) | External sources and version notes | An upstream review |
| [DECISIONS](DECISIONS/README.md) | Why significant choices were made (ADRs) | A choice is made or reversed |
| [archive](archive/) | Outdated pages kept for history; do not follow them | A page goes out of date |

## Document lifecycle

- **Proposed**: concept, not implemented. Link to a Linear issue when scheduled.
- **Accepted decision**: record in an ADR, including the consequences.
- **Implemented**: demonstrated on `main` with reproducible validation; update STATUS.
- **Deprecated**: retain history, point to the superseding decision.

Use Linear as the task backlog and progress tracker; commits on `main` are the implementation record. Do not maintain a second independent task board in docs or GitHub Issues. The [Roadmap](archive/ROADMAP.md) gives priorities, not live completion claims.

## Change policy

- Each change updates the relevant docs in the same commit; do not defer documentation cleanup.
- Prefer linking to a canonical document, not duplicating paragraphs across documents.
- Architectural reversals get a new ADR marked as superseding the previous decision.
- Keep descriptions candid. No benchmark, feature, or test is "done" without evidence.
- `pnpm run docs` (`scripts/docs.mjs`) verifies required files and local Markdown links.

See [controlled local automation](AUTONOMOUS-DEVELOPMENT.md) for the approved serial controller workflow and role/merge exceptions.

## Workflow roles

- **Product owner:** chooses priorities, approves risky actions, accepts finished issues.
- **Claude:** turns requests into Linear issues, implements them on `main`, tests, documents, pushes and updates Linear.

See [WORKFLOW](WORKFLOW.md) for the exact contract.
