# Task planning and review workflow

Linear plans the work; GitHub holds the code and its review. The [controlled local automation policy](AUTONOMOUS-DEVELOPMENT.md) is the one exception: the serial controller still files and closes its own GitHub Issues until it is moved to Linear.

## Roles

- **Owner:** sets priorities in Linear, approves sensitive operations, gives design feedback, reviews and merges PRs.
- **Claude:** turns requests into Linear issues, implements them on a branch, tests, documents, opens the PR and reports what was and was not verified.

No one may imply an issue is done until its PR has merged and its acceptance criteria are verified.

## Where things live

| Thing | Home |
| --- | --- |
| Product goal | Linear project [Wivyn](https://linear.app/yeman/project/wivyn-0af9a45c93c8) |
| A deliverable with its own end, such as the renderer rewrite | Linear project, split into milestones |
| One reviewable vertical slice | Linear issue `WIVYN-<n>` |
| Implementation and review | GitHub PR, linked to its issue |
| Enduring technical reasons | [ADRs](DECISIONS/README.md) |
| Verified product reality | [STATUS](STATUS.md) |

## Lifecycle

```text
Request
  -> Linear issue (Backlog): why, outcome, scope, Done criteria
  -> Todo when it is next; In Progress when work starts
  -> Branch named after the issue's Linear branch name
  -> Code + tests + docs, verified locally (ADR-0010)
  -> PR whose description says "Fixes WIVYN-<n>"  (issue moves to In Review)
  -> Owner review and feedback, revisions
  -> Owner merge  (issue moves to Done)
```

The status moves are automatic once the Linear GitHub integration is connected to the repository.

## Issue contract

Each issue states why it matters, the user-visible outcome, what is out of scope, the relevant docs or ADRs, and the Done criteria, including which checks must pass. Keep it to one reviewable slice. A difficult, uncertain item first gets a spike issue with a decision gate, not permission to rewrite the app. Record dependencies as Linear blocking relations, not prose.

## Pull request review gates

1. The issue's Done criteria are genuinely met.
2. Typecheck, unit tests, build and docs pass. The isolated desktop smoke suite passes when the change needs it ([ADR-0010](DECISIONS/0010-lean-verification.md#decision)); otherwise the PR says why it was skipped. GitHub Actions are optional manual diagnostics.
3. No credential leak, unsafe tool escalation, or unapproved external effects.
4. UI states, keyboard paths, and reduced motion considered for GUI changes.
5. Correctness cannot regress for the sake of a performance number.
6. `docs/STATUS.md` and affected docs match the merged behaviour.

## Communication

Open questions and decisions go in the Linear issue's comments, not only in chat. Design feedback on a step goes on that step's issue, so the next round starts from it.
