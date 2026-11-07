# ADR-0016: ask_owner, the one place Wivyn waits for the owner

Status: accepted, 2026-10-23 (owner decision on [WIVYN-40](https://linear.app/yeman/issue/WIVYN-40)).

## Context

With approvals gone ([ADR-0014](0014-v2-architecture.md)) the confirmation card had nothing to confirm, but a proactive agent still meets decisions that are the owner's to make. Ending the turn and hoping the owner's next message answers the question loses the thread; the answer belongs to the question.

## Decision

- `ask_owner` is a core tool (`wivyn.ask`, always installed): a question, optional detail, 2–4 options and whether a free answer is allowed. The call waits, with no timeout, until the owner answers; the answer is the tool result and the turn continues. Nothing else in Wivyn stops to wait for the owner.
- The tool is `replay: "safe"`. The answer is saved in a conversation document (`wivyn.ask`, keyed by call ID) before the call is woken, so a restart reruns the call, which either waits again or returns the saved answer.
- Answers are idempotent: the same answer again succeeds, a different one is `answer_conflict`. Only a call that is waiting now takes a first answer (`unknown_ask` otherwise, including the moment after a restart before the call resumes). Stopping the turn aborts the wait; the ask closes unanswered.
- Heartwood projects the call as a transcript `ask` item, so Pergola renders it without knowing tool names. Pergola answers through the private v16 `ask_answer` operation; Main keeps no journal, because resending the same answer is safe. (Superseded by WIVYN-79 under [ADR-0017](0017-trellis.md): the call stays a `tool` item and Pergola's ask Vine registers the card as its tool view; the answer goes through `ask.answer`.)

## Consequences

- While an ask is open the conversation is busy: a new message queues behind it, and stop cancels the ask with the rest of the turn.
- An answer sent in the short window after a restart, before the call resumes, is refused and must be sent again.
