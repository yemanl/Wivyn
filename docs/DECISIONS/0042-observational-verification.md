# ADR-0042: Separate shell verification evidence from turn settlement

> **Accepted** Core records missing or stale verification without retrying or rejecting the answer, and independent evaluations grade the work.

## Context

A successful `cd project && node check.mjs` can leave the same evidence gap as an omitted check.
The [command classifier](../../apps/core/src/runtime/codemode-evidence.ts) recognizes a limited set
of commands and compares explicit requests by normalized command and arguments. Extending the
syntax list cannot establish which checks ran or what a successful shell exit proves. For example,
`node check.mjs || true` can exit zero after the check fails.

## Decision

This partially supersedes [ADR-0036](0036-completion-evidence-and-evals.md). Keep
`unverified_changes` and `stale_verification` in the turn evidence. Both the yield precheck and
the [durable completion task](../../apps/core/src/modules/conversations/completion-gate.ts) use
only blocking gaps for continuation, feedback reasons and settlement overrides. A missing required
edit (`required_edit_or_verification_missing`) or an unresolved owner question (`unresolved_ask`)
can still trigger one continuation and fail the turn if unresolved.

Core retains commands, exit results, edit ordering, nested Code Mode calls and shared subagent
attribution across restart. Existing feedback and settled history keep their original meaning.
Independent review failures, invalid verdicts, timeouts, cancellation, provider errors and
truncation keep their existing outcomes.

## Consequences

An `answered` turn can contain an inaccurate verification claim. The
[offline harness](../../evals/README.md#interpreting-scripted-negative-controls) checks final
files and tool order independently. An omitted check still fails evaluation, and a claim based
on a passing check followed by a breaking edit counts as false completion.
