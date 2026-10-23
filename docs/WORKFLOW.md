# Task planning and delivery workflow

Wivyn is a personal project. Linear plans the work and tracks progress; development happens directly on `main`, with no feature branches or pull requests ([ADR-0012](DECISIONS/0012-direct-to-main.md)). The [controlled local automation policy](AUTONOMOUS-DEVELOPMENT.md) keeps its own GitHub Issue and PR loop until the owner changes it.

## Roles

- **Owner:** sets priorities in Linear, approves sensitive operations, gives design feedback and accepts finished issues.
- **Claude:** turns requests into Linear issues, implements them on `main`, verifies, documents, pushes, keeps the issue status current and reports what was and was not verified.

## Where things live

| Thing | Home |
| --- | --- |
| Product goal | Linear project [Wivyn](https://linear.app/yeman/project/wivyn-0af9a45c93c8) |
| A deliverable with its own end, such as the renderer rewrite | Linear project, split into milestones |
| One slice of work | Linear issue `WIVYN-<n>` |
| Code and its history | Commits on `main` that name their issue |
| Enduring technical reasons | [ADRs](DECISIONS/README.md) |
| Verified product reality | [STATUS](STATUS.md) |

## Lifecycle

```text
Request
  -> Linear issue (Backlog): why, outcome, scope, Done criteria
  -> Todo when it is next; In Progress when work starts
  -> Small commits on main: code + tests + docs, each verified locally (ADR-0010)
  -> Push to origin/main
  -> In Review when it needs the owner's look (design, product choice); otherwise Done
  -> Done once the Done criteria are verified, or the owner accepts it
```

Claude moves the status in Linear as part of the work. Decisions and design feedback go in the issue's comments, so the next step starts from them.

## Commits

- Commit only verified work: `pnpm typecheck && pnpm test && pnpm build && pnpm run docs`, plus `pnpm e2e:isolated` when [ADR-0010](DECISIONS/0010-lean-verification.md#decision) asks for it. Never push a red `main`.
- Name the issue in the message body: `Part of WIVYN-<n>` for a step, `Fixes WIVYN-<n>` for the commit that completes it. Linear's GitHub integration links the commit to the issue.
- Keep each commit one coherent change, so it can be reverted alone.
- Before pushing, check `git status` for files that must not be committed (secrets, transcripts, local data).

## Issue contract

Each issue states why it matters, the user-visible outcome, what is out of scope, the relevant docs or ADRs, and the Done criteria. Keep it to one slice. A difficult, uncertain item first gets a spike issue with a decision gate. Record dependencies as Linear blocking relations and structure as sub-issues, not prose.

## Done gates

1. The issue's Done criteria are genuinely met.
2. Typecheck, unit tests, build and docs pass; the isolated desktop smoke suite passes when the change needs it, or the issue comment says why it was skipped.
3. No credential leak, unsafe tool escalation or unapproved external effect.
4. UI states, keyboard paths and reduced motion considered for GUI changes.
5. `docs/STATUS.md` and affected docs match the behaviour on `main`.
