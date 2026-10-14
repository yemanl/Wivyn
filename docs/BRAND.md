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

## Visual direction (proposal for owner review)

The canonical proposed UI color tokens, components, layouts and state rules now live in [DESIGN-SYSTEM](DESIGN-SYSTEM.md), with an [offline preview](design/wivyn-shell-preview.html). The initial dark botanical palette above has been refined into contrast-tested, semantic tokens. Do not assume the new palette is shipped until its design PR is approved and a subsequent implementation PR merges.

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
