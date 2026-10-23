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

## Desktop redesign baseline (2026-10-21)

The owner selected [`docs/design/wisteria-elements.html`](design/wisteria-elements.html) as the visual reference for the full desktop UI/UX redesign (desktop only; its dark colours are superseded by the light tokens in the baseline). The product is built library-first from shadcn/ui, AI Elements, prompt-kit and Cult UI; deep branding comes in a later phase. The reference is cleaned to the 墨紫 banned list: no gold, glow, noise, photos, glass, bubbles or pills. Tokens, banned elements and the required component stack are in the [redesign baseline](design/README.md). It supersedes the temporary MonoCode-inspired shell from [Issue #18](https://github.com/Yeman-sker/Wivyn/issues/18) ([historical scope](DESIGN-PREVIEW.md), captures). Keep Wivyn's name, the native Electron titlebar, visible keyboard focus and accurate local-history/provider disclosure. Add no fictitious panels.

## Motion states (proposed)

- Idle: nearly still, no gratuitous GPU work.
- Thinking: subtle, bounded petal/leaf motion.
- Acting: clear tool activity and progress; function over animation.
- Completed: restrained bloom/repose, not a distracting celebration.

Respect `prefers-reduced-motion`; do not make animations prerequisites for understanding task state. Prefer CSS transforms/opacity over layout-triggering animation.

## GUI references

- [MonoCode at `904289f`](https://github.com/hardbeat920/monocode/tree/904289f497f7f87fa5cdb604ceeef1b16fe1deaf): historical (Issue #18) neutral workspace, context bar and composer reference; independently implemented CSS, no copied code/assets.
- shadcn/ui AI Elements, prompt-kit, Cult UI and libraries.dev: component shapes behind the [redesign baseline](design/README.md).
- Zeron: ideas for rendering performance and engine/UI separation.

Both are references, not dependencies and not permission to copy proprietary branding.
