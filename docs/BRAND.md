# Wivyn brand and interaction identity

Status: **native brand assets and motion implemented**. Earlier Electron references below are historical; current native behavior is described in STATUS.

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

This is a **design language**, not a mandate to use flower icons for every control. Library components are a temporary scaffold for building fast; Wivyn will replace them with its own brand component family. Those components should stay simple: the wisteria is not literal decoration on every control. The meaning behind it (高贵、温柔、思念、清冷) is in [PRODUCT](PRODUCT.md#brand-commitments).

## Historical desktop redesign baseline (2026-10-21; superseded by ADR-0019)

The owner selected [`docs/design/wisteria-elements.html`](design/wisteria-elements.html) as the visual reference for the full desktop UI/UX redesign (desktop only; its dark colours are superseded by the light tokens in the baseline). The product is built library-first from shadcn/ui, AI Elements, prompt-kit and Cult UI; deep branding comes in a later phase. The reference is cleaned to the 墨紫 banned list: no gold, glow, noise, photos, glass, bubbles or pills. Tokens, banned elements and the required component stack are in the [redesign baseline](design/README.md). It supersedes the temporary MonoCode-inspired shell from [Issue #18](https://github.com/Yeman-sker/Wivyn/issues/18) (historical scope, captures). Keep Wivyn's name, the native Electron titlebar, visible keyboard focus and accurate local-history/provider disclosure. Add no fictitious panels.

## The wisteria in the native app (2026-11-10)

The owner retired 小藤团子 on 2026-11-10: no mascot, no kaomoji face, no moods. The section below is history. What carries the brand in the native app is the noble half alone, the ASCII wisteria, and it is tied to state instead of a character: it grows down while the core starts, sways, sheds petals and deepens under the pointer's light on a new conversation, and stands grey and still when the core is lost. It hangs over the upper half of pages that have nothing to read on them and never behind a transcript. Its inks are `Palette.bloom` in both themes; the night photograph's specks are ivory in 漆夜. In the sidebar, 藤序 carries work in progress: a single W curls into the wisteria icon, unfolds petals and unthreads back to W over 10.8 seconds. Its vector outlines retain tapered tips at sidebar size, with a narrow silver reflection and violet tail that travel along the strands and into the petals. All sidebar marks move together, hold still in background windows and show a still W under Reduce Motion. A run that ends unseen leaves the existing still `O`. The core-starting page keeps its bud (`· o O o`). The colophon at the foot of a new conversation is the tagline: *Wivyn — grows with you*.

## 小藤团子 and the runtime (WIVYN-48, owner-approved 2026-10-25; mascot retired 2026-11-10)

The deep-branding phase began with WIVYN-48. The owner lifted the earlier constraints for it and approved a brand pair. The **cute** half is 小藤团子: a round dango with a wisteria sprig on top, drawn in monospace characters with a kaomoji face (`src/dango/`). The **noble** half is a full-photo ASCII wisteria backdrop (`src/backdrop/`). It has night and day versions; the app shows the day version edge to edge behind every conversation, a faint ink draft that a slow purple light and a still pool of light turn deep violet; under a transcript it steps back behind a paper veil. The night version and its gold specks stay on the design canvas, since the product is light only.

The dango comes in two sizes. M (five rows) leads each of Wivyn's turns and naps on the composer of a new conversation. S (two rows) sits beside the wordmark and on the sidebar row of the open conversation while Wivyn works. Each of eight moods is acted through the sprig and the face:

| Mood | Shown when | Acting |
| --- | --- | --- |
| queued | not started yet, or a new conversation | asleep in bud, a little hop, `z` |
| thinking | between steps, live reasoning | the sprig sways, it looks around, bubbles rise |
| acting | a tool runs | the sprig is tugged, `>ω<` |
| drafting | the answer streams | florets open `·→o→O`, then `^ω^` |
| waiting | an open ask or confirmation | head tilts at a `?` |
| settled | answered | full bloom, `^ω^`, a rare glint |
| stopped | cancelled | the top floret is snipped off |
| failed | failed | the sprig wilts grey, `T_T` |

The dango only carries feeling. Results are always stated in words or with ✓ and ×. A step in progress shows a bud that cycles `· o O o` instead of a spinner. Only the newest turn moves; history holds still. One shared timer drives every glyph, and reduced motion keeps each on its still frame.

Respect `prefers-reduced-motion`; do not make animations prerequisites for understanding task state. Prefer CSS transforms/opacity over layout-triggering animation.

## GUI references

- [MonoCode at `904289f`](https://github.com/hardbeat920/monocode/tree/904289f497f7f87fa5cdb604ceeef1b16fe1deaf): historical (Issue #18) neutral workspace, context bar and composer reference; independently implemented CSS, no copied code/assets.
- shadcn/ui AI Elements, prompt-kit, Cult UI and libraries.dev: component shapes behind the [redesign baseline](design/README.md).
- Zeron: ideas for rendering performance and engine/UI separation.

Both are references, not dependencies and not permission to copy proprietary branding.
