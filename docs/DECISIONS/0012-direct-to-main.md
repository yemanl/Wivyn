# ADR-0012: Develop directly on main

Status: owner decision, 2026-10-23. Supersedes the branch and pull request flow of [ADR-0002](0002-documentation-and-tasks.md) and the previous [WORKFLOW](../WORKFLOW.md). [AUTONOMOUS-DEVELOPMENT](../AUTONOMOUS-DEVELOPMENT.md) and its ADRs are unchanged until the owner revises them.

## Context

Wivyn has one owner and one coding agent. A branch, a PR and a merge for every issue added waiting and bookkeeping without adding a second reviewer.

## Decision

- Commit and push directly to `main`. No feature branches or pull requests.
- Linear tracks progress: Claude moves each issue through Todo, In Progress, In Review (only when the owner needs to look) and Done.
- Commits name their issue (`Part of` / `Fixes WIVYN-<n>`) so Linear links them.
- The verification rules of [ADR-0010](0010-lean-verification.md) apply before every push.

## Consequences

Work lands in minutes. There is no review gate before `main`, so a broken change reaches `main` until the next commit fixes or reverts it; local verification before each push is the only guard. Design and product review happen in Linear comments and the design preview instead of PR threads.
