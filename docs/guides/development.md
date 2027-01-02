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

Keep a record only while it explains a choice that still governs the project. Before relying on one,
check the owner's intent, implementation and tests. If they disagree, surface the unresolved question
in its topic guide. Do not promote an experiment to policy.

For an accepted choice use an ID above the highest previously assigned number. Never reuse gaps. Check `git log --name-only -- docs/DECISIONS` for removed IDs.
Start with `# ADR-NNNN: Title`, a blank line and `> **Accepted** One sentence about scope.`
Explain the reason, trade-off and consequences. Correct inaccurate parts in place. Remove a decision
when its remaining constraints are covered elsewhere or no longer apply. Update incoming links and
run `pnpm docs:generate`. Git preserves the old decision and why it changed.

### Check the result

`pnpm run docs` checks local inline links, Markdown heading targets, decision records, generated
references and configuration examples. It warns about orphan pages and unusually long or repeated
prose. It does not evaluate the truth of an explanation. Follow the links as a reader and compare
claims with the implementation. Keep headings stable when other pages link to them.

## Global CLI & background Core

Run `pnpm cli:install` to build Core and install the global `wivyn` wrapper into `~/.local/bin/wivyn`
(locking the current Node executable and `apps/core/dist/cli.js`).

- `wivyn start [--foreground]` — start Core as a detached daemon (`~/.wivyn/core.pid`,
  `~/.wivyn/logs/core.log`) or in the foreground.
- `wivyn stop` / `wivyn restart` — gracefully stop (`SIGTERM`, escalating to `SIGKILL`) or restart Core.
- `wivyn status [--json]` — inspect running state, paths, non-secret `~/.wivyn` config summary, and
  LaunchAgent status.
- `wivyn logs [-f] [-n N]` — inspect or follow Core logs.
- `wivyn service install | uninstall | status` — manage the macOS LaunchAgent
  (`~/Library/LaunchAgents/com.wivyn.core.plist`) for auto-start and crash recovery.

## Deliver

Run [verification](verification.md), inspect the diff for private material, commit a coherent change
and push to main. Explain the result, evidence, known gaps and any remaining owner decisions directly
in the conversation. No issue ID or tracker update is required. Only the owner releases or deploys.
