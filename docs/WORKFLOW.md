# Task dispatch and review workflow

The [controlled local automation policy](AUTONOMOUS-DEVELOPMENT.md) defines the authorized serial local controller, independent review and narrowly scoped automatic feature merges. The manual workflow below remains the default for owner work and all high-risk operations.

## Roles

- **Owner:** sets product priorities, approves sensitive operations, reviews/merges PRs.
- **ChatGPT:** issues well-scoped GitHub tasks, checks alignment with product decisions, reviews PR diffs/tests, recommends follow-ups.
- **Codex:** executes Issue-scoped work in a branch/worktree, tests, documents, opens PR, reports blockers.

No actor may imply an Issue has been implemented until its PR has merged and its acceptance evidence is verified.

## GitHub lifecycle

```text
Idea / request
  -> ChatGPT writes GitHub Issue (spec + Done criteria)
  -> Owner dispatches Issue to Codex
  -> Codex branch/worktree + code + tests + doc updates
  -> Draft PR (linked to Issue)
  -> Full local verification + isolated Electron evidence (Actions manual/optional)
  -> Review feedback / revisions
  -> Owner-approved merge
  -> Status/documentation aligned
```

## Issue contract

Every Issue must include: motivation, user-visible outcome, scope and exclusions, relevant source docs/ADRs, acceptance tests, security/performance requirements, affected areas, dependencies, and report format. Use `.github/ISSUE_TEMPLATE/implementation.yml`.

Limit each Issue to a reviewable vertical slice. A difficult, uncertain item first gets a spike Issue with a decision gate, not broad permission to rewrite the app.

## Codex dispatch prompt

```text
Implement GitHub Issue #<n> in <owner>/wivyn.
Read AGENTS.md, docs/README.md, docs/STATUS.md, and the Issue.
Stay in scope. Use a dedicated branch. Add tests and update docs in the same PR.
Open a draft PR with the repository template, link the Issue, and report
commands, evidence, residual risks and the unimplemented parts.
Do not auto-merge or deploy.
```

## Pull request review gates

1. Issue scope and defined acceptance criteria genuinely met.
2. Complete exact-head local docs/typecheck/tests/smoke/build/bundle checks and isolated Electron E2E reproducible; independent current-head review passes. GitHub Actions are optional manual diagnostics under ADR-0009.
3. No credential leak, unsafe tool escalation, or unapproved external effects.
4. UI states, keyboard paths, and reduced motion considered for GUI changes.
5. Correctness cannot regress for the sake of a performance number.
6. `docs/STATUS.md` and affected docs match the merged behavior.

## Communication protocol

ChatGPT may create/update Issues or comment/review PRs through the connected GitHub app when asked. Codex work is initiated by the owner; no background implementation is presumed. Unresolved questions are added to the Issue or PR, not buried in chat-only assumptions.

## PR and Issue source of truth

- GitHub Issue tracks work and acceptance.
- GitHub PR tracks implementation and review.
- ADRs track enduring reasons for major technical choices.
- `docs/STATUS.md` tracks verified product reality.
- Tests and benchmark artifacts are evidence.
