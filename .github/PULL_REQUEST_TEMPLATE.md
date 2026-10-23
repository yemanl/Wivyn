Fixes WIVYN-

## What and why

- What changed for the user?
- What was deliberately left out?

## Verification ([ADR-0010](../docs/DECISIONS/0010-lean-verification.md))

- [ ] `pnpm typecheck && pnpm test && pnpm build && pnpm run docs`
- [ ] `pnpm e2e:isolated`, only when the change needs it ([when](../docs/DECISIONS/0010-lean-verification.md#decision)); otherwise say why it was skipped
- Not run, and why:

## Safety

- [ ] No secrets or private data committed.
- [ ] New permissions, untrusted input or side effects are reviewed, or there are none.
- [ ] `docs/STATUS.md` matches the change.

## Risks and follow-ups
