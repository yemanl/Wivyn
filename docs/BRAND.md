# Wivyn brand and interaction identity

Status: **brand direction decided; assets not implemented**.

## Essence

- Name: **Wivyn** (creative blend of **Wisteria** and **Vine**).
- Symbol: **purple wisteria**, a living climbing plant rather than a generic badge.
- Tagline: **Grows with you.**
- External idea: an agent that gains useful, safe capabilities through experience and deliberate extensions.
- Voice: calm, precise, thoughtful, warm without unnecessary chatter.

## Metaphor system

- Roots = user-controlled long-term memory.
- Trunk = durable runtime and stable core.
- Vines = modular tools, skills, and connections.
- Bloom = verified tasks and delivered value.
- Pruning = testing, evaluation, simplification, and selective removal.

This is a **design language**, not a mandate to use flower icons for every control. Personal meaning behind the metaphor stays private unless the owner chooses otherwise.

## Visual direction (proposed, NOT APPROVED for product UI)

The prior browser-style mockup in [rejected PR #6](https://github.com/Yeman-sker/Wivyn/pull/6) was not accepted. No design from that PR is authoritative. Desktop UI behavior and Playwright E2E come first; a new visual direction must be reviewed by the owner before acceptance. Issue #15 authorizes a runnable preview for that review; see [primary direction and alternative](DESIGN-PREVIEW.md).

- Dark botanical foundation: `#15111D`.
- Deep wisteria: `#4D3868`.
- Accent violet: `#AC8BD5`.
- Pale lilac text/accent: `#E7DAF3`.
- Quiet greenery as rare secondary contrast: `#78917D`.

Use violet as a deliberate signal, not as a background wash over all UI. Prioritize contrast and accessible states. Provide a system font fallback and avoid decorative font loading by default.

## Motion states (proposed)

- Idle: nearly still, no gratuitous GPU work.
- Thinking: subtle, bounded petal/leaf motion.
- Acting: clear tool activity and progress; function over animation.
- Completed: restrained bloom/repose, not a distracting celebration.

Respect `prefers-reduced-motion`; do not make animations prerequisites for understanding task state. Prefer CSS transforms/opacity over layout-triggering animation.

## GUI references

- MonoCode: ideas for sessions and coding workflow interaction.
- Zeron: ideas for rendering performance and engine/UI separation.

Both are references, not dependencies and not permission to copy proprietary branding.
