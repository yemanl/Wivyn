# ADR-0012: Develop directly on main

> **Amended** Direct push stands. Tracker requirements retired by [ADR-0029](0029-documentation-and-delivery.md).

Original decision, 2026-10-23. Supersedes the branch and pull request flow of [ADR-0002](0002-documentation-and-tasks.md). See the [current workflow](../guides/development.md).

## Context

Wivyn has one owner and one coding agent. A branch, a PR and a merge for every issue added waiting and bookkeeping without adding a second reviewer.

## Original workflow

- Commit and push directly to `main`. No feature branches or pull requests.
- The original workflow used Linear for progress and required issue IDs in commits. ADR-0029 retired both requirements.
- The verification rules of [ADR-0010](0010-lean-verification.md) apply before every push.

## Original consequences

Work lands in minutes. There is no review gate before `main`, so a broken change reaches `main` until the next commit fixes or reverts it; local verification before each push is the only guard. The owner reviewed design and product choices directly.
