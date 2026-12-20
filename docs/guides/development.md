# Make a change

Start from the owner's request and agree on the observable outcome. Inspect the worktree first.
Use [the system map](../ARCHITECTURE.md) to choose a package and read its README.
Keep changes local to the task. Work directly on main and preserve unrelated edits.

## Maintain the docs

Write for a future reader doing a specific job. Replace obsolete statements where they live.
Keep the smallest explanation that would prevent a mistake. A purely internal refactor can leave
the prose unchanged.

| When this changes | Update |
| --- | --- |
| Product goals or experience | [Product](../PRODUCT.md) or [design](../design/README.md) |
| Visible capability or limitation | The affected row in [status](../STATUS.md) |
| Process boundary or cross-module behavior | [System map](../ARCHITECTURE.md) or its linked explanation |
| Setup, maintenance or verification | The relevant task guide under this directory |
| Registry, protocol, model or Web input | Run `pnpm docs:generate` and inspect the diff. Update [examples](configuration.md) as needed |
| A significant technical choice | A short record in [decisions](../DECISIONS/README.md) |
| Evaluation method or durable finding | [Evaluations](../../evals/README.md) |

Use a separate page only for a distinct reader question. Link it from the nearest entry point.
Prefer source links for local implementation details. Check behavior in tests. Leave task logs,
temporary plans, old instructions and progress updates out of current documentation.
Delete obsolete pages after resolving inbound links. Git preserves old versions.

### Record a decision

Use the next free four-digit ID and a short filename. The heading is `# ADR-NNNN: Title`.
Follow with one summary line, for example `> **Proposed** Explain the scope.`
Use Proposed, Accepted, Amended, Superseded or Retired. Explain context, choice and consequences.
Preserve the original rationale. For amendments and replacements, link the old summary to the
decision or explanation that now applies. Record the affected scope in the successor.
Run `pnpm docs:generate` to refresh the index. Approval belongs to the owner.

### Check the result

`pnpm run docs` checks local inline links, Markdown heading targets, decision records, generated
references and configuration examples. It warns about orphan pages and unusually long or repeated
prose. It does not evaluate the truth of an explanation. Follow the links as a reader and compare
claims with the implementation. Keep headings stable when other pages link to them.

## Deliver

Run [verification](verification.md), inspect the diff for private material, commit a coherent change
and push to main. Explain the result, evidence, known gaps and any remaining owner decisions directly
in the conversation. [ADR-0029](../DECISIONS/0029-documentation-and-delivery.md) defines this workflow.
