# Desktop UI/UX redesign baseline

> **Partly outdated.** [ADR-0019](../DECISIONS/0019-native-core.md) moves the desktop to a native macOS app. The 藤雾 tokens and the shell direction carry over, now in light and dark (see [Tokens](#tokens)); the web component stack and the banned-library list went with the Electron renderer (WIVYN-90).

Status: **owner-selected reference (2026-10-21); foundation, T-8 shell, T-9 conversation and T-10 confirmations and T-11 work rows implemented and validated. T-12 feature surfaces implemented and validated; T-13 pin sorting and canonical styles implemented and validated; T-14 mounted-feature coverage implemented and validated; final independent acceptance remains a merge gate.** It supersedes the temporary MonoCode-inspired shell described in DESIGN-PREVIEW.

## Scope

- **Chinese UI.** Every label, button, status, placeholder and message is Simplified Chinese (owner decision, 2026-10-23). Keep technical terms as they are: Wivyn, Agent, MCP, Skill, Web, Token, model names and file paths, and Wivyn's part names from the glossary (deleted in WIVYN-89) (Heartwood, Hiraeth, Vines, Graft …).
- **Light theme only** (owner decision, 2026-10-23; replaces the earlier dark-only rule). Do not build a dark theme or a theme switcher.
- **Desktop Electron only.** No mobile or tablet layouts. Do not add breakpoints below the desktop minimum window.
- **Library-first, then branding.** Build the product from mature component libraries. Deep branding began with WIVYN-48 (2026-10-25): the 小藤团子 mascot, the bud progress glyph and bespoke motion ([BRAND](../BRAND.md#小藤团子-and-the-runtime-wivyn-48-owner-approved-2026-10-25)).

## How to build: libraries first, the demo as visual reference

**Function first.** The demo predates much of the implemented product, and its screens and flows differ from what the app actually does. The implemented features decide **what** each screen contains and how it behaves: its structure, navigation, flows, states and copy. The demo only guides **how it looks**: type, density, spacing and component shapes. Colour comes from the [tokens](#tokens) below, not from the demo, which is still dark. When they differ, follow the implemented feature and give it the demo's look. Never drop, hide, reorder or reshape a working feature to match the demo, and never add a demo element the product doesn't back.

[`wisteria-elements.html`](wisteria-elements.html) is a **visual reference**, not a pixel spec. It is one self-contained HTML demo with a Conversation view and a Components sheet; open it in a browser, it loads nothing remote. It shows the intended density and component states; its dark colours are superseded by the tokens. Its sample content (Kyoto trip, calendar, model names, routines) is illustration only. Never ship a fictitious panel, control or number that the Engine does not back.

1. Compose every screen from the libraries in the stack below. Install components through the shadcn CLI and its registries, so their source lives in the repo and stays editable.
2. Keep a library component's structure, behaviour and accessibility. Make it look like the demo through theme tokens and Tailwind classes, not by rewriting it.
3. When the demo and a library component disagree, the library component wins. Match the demo's look as closely as tokens allow.
4. Hand-write a component only when no listed library has one that fits. Say why in the Linear issue.
5. Never add a second library for a job that the stack already covers.

## Stack (one library per job)

| Job | Library | Used for |
| --- | --- | --- |
| Base components | [shadcn/ui](https://ui.shadcn.com), Nova style | Buttons, inputs, menus, dialogs, popovers, tooltips, switches, scroll areas, sidebar |
| Agent components | [AI Elements](https://ai-sdk.dev/elements) (shadcn registry) | Message, Conversation, Reasoning, Chain of Thought, Tool, Task, Plan, Queue, Confirmation, Checkpoint, Context, Prompt Input, Suggestion, Inline citation |
| Agent components | [prompt-kit](https://www.prompt-kit.com) (shadcn registry) | Text shimmer, Thinking bar, System message, Scroll button, Source |
| Composer and effects | [Cult UI](https://www.cult-ui.com) (shadcn registry) | Prompt composer patterns: staggered placeholder, send ↔ stop crossfade |
| Effects catalogue | [libraries.dev](https://libraries.dev) | Thinking orb and border beam, only through a listed library or copied component source |
| Styling | Tailwind CSS v4 | The tokens below as CSS variables in one theme file |
| Icons | Lucide (`lucide-react`) | Every icon; no other icon set |
| Motion | Motion (`motion`) | `MotionConfig reducedMotion="user"`; animate opacity and transform only |
| Layout | `react-resizable-panels` | The sidebar / main split |
| Drag and drop | `dnd-kit` | Conversation pin reordering |
| Client state | Zustand | UI state only; Engine data stays in the existing hooks and IPC |
| Toasts | Sonner | Drop its `next-themes` peer; there is one theme |
| Markdown and code | Streamdown, shiki, pele | Wivyn's answers as Markdown; code and file views highlighted by shiki's JavaScript engine with a CSS-variables theme from the tokens (granted 2026-10-23); ```mermaid blocks rendered as themed inline SVG by pele with links and images off (granted 2026-10-28, WIVYN-55) |

`apps/pergola` enforces this table through `apps/pergola/stack.json`; see [ADR-0011](../DECISIONS/0011-frontend-v2.md).

Dependency rules:

- Pin exact versions.
- Run `pnpm list --prod` after every addition and check for duplicate versions.
- Registry components may pull their own dependencies. Check each one against the table first, and keep only what is needed.
- Every new dependency needs the owner's `deps` grant on that task.

## What the demo shows

These are visual patterns to reuse where an implemented feature needs them, not a feature list.

- **Layout (WIVYN-47, owner design, 2026-10-25):** the sidebar, 40px top strip, and 28px bottom strip form one continuous canvas. The main work page has 12px corners, an 8px right inset, and an 8px left inset when navigation is collapsed. The sidebar is 240px wide. Reading and input columns are at most 720px. Empty conversations center the existing composer above the vertical midpoint; messages or pending submissions dock it at the bottom without replacing the textarea. There is no top tab bar.
- **Navigation:** there are no feature rows yet; Vine pages will add them (WIVYN-79). Small header buttons retain ordinary and project conversation creation. Pinned, project, and 日常 groups use saved conversations. Wivyn's dropdown stays inside the sidebar and contains Settings. Open conversations are tabs in the title strip, and a tab's tooltip shows project metadata; the composer owns project selection and removal. Archives live in Settings.
- **Settings mode:** the sidebar changes to 返回 Wivyn and vertical 模型, Vines, Graft, 归档, and 关于 navigation. The main page changes with the category while the outer strips remain stable. Returning restores the working page, draft, and reading position. Settings forms stay mounted, hidden sections leave the focus and accessibility trees, and leaving a probe's page invalidates its result.
- **Density and motion:** navigation uses 13px text with 20px line height and 28px rows. Auxiliary labels use 12px with 18px line height. Reading text stays 15px with 1.75 line height. Page and composer corners are 12px, ordinary controls 8px, navigation and menus 6px, and compact notices 4px. Sidebar transitions take 220ms, can reverse from the current position, do not scale text, and stop for reduced motion. These are Wivyn targets, not measurements of Linear's DOM.
- **Agent work as a trace:** every step is one line: an icon, a title in the right tense, a quiet description and an expandable body. Reasoning, Chain of thought, Subagent, Plan and Queue reuse that row.
- **Confirmation:** one card shape for every restricted action. It has a source chip, a title and summary, an inset list of effects (`+` add, `~` change, `−` remove), and a footer with the answers.
- **Lists that open in place:** one row component, opening in place. Unread is a pale dot, never an edge line.
- **Composer:** attachments as chips, the model menu, a Context indicator and send ↔ stop.

## Tokens

**These tokens fix the colour palette.** The owner chose **藤雾 (Wisteria Mist)** on 2026-10-23 from three prototypes, for the feeling of purple, noble, calm and longing (思念). WIVYN-95 (2026-11-09) refined it into light and dark themes, warmer and more even. The source of truth is [`apps/macos/Wivyn/Theme.swift`](../../apps/macos/Wivyn/Theme.swift); the owner picks follow the system, light or dark in Settings → 外观.

How the scale is built:

- **OKLCH**, so equal steps in lightness look equal (the reason Linear and Evil Martians generate themes in LCH/OKLCH), with **Radix's step roles**: grounds, interactive fills, hairlines, text. Each token has one job.
- **Both themes stay in the wisteria hues (288–302).** Round 2 tried a warm lilac (hue 325) and a colourless dark; the owner found the first pink and the second an ordinary dark theme with no purple and no character.
  - **Light, 藤雾**: a violet mist, never white. Grounds sit at L 0.93–0.98, softened by lightness rather than by warming the hue, with violet-black ink.
  - **Dark, 漆夜 (lacquer night)**: noble through restraint. A flat ink-violet near-black, like lacquer, with just enough chroma (≈0.024) to read as violet; the words in warm ivory, everything secondary in violet-grey; wisteria muted and kept to a few small marks. No glow or gradient: round 3's saturated indigo ground, lavender text, bright accent and moonlight glow read as cheap, generic "AI" dark mode.
- The app's accent colour (`Assets.xcassets/AccentColor`) is a pale wisteria, so text selection is a light lilac rather than a heavy purple. Controls that need the full accent take `Palette.wisteria` explicitly.
- Every reading pair is at least 4.5:1. `ink-4`, used only for timestamps and placeholders, is at least 3.4:1.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| canvas | `#E9E5F0` | `#0A0711` | Window, title strip and sidebar |
| paper | `#F3F1F8` | `#110E19` | The page |
| surface | `#F8F6FC` | `#191522` | Raised: the composer, popovers |
| well / hover / select | `#EEEBF5` `#EBE7F4` `#E1DCF2` | `#15111E` `#1C1725` `#241E31` | Inset area / hover fill / selected row |
| line-soft / line / line-2 | `#EAE6F1` `#DFD9E9` `#D1CADF` | `#181520` `#24202E` `#332E3F` | Dividers / card borders / control borders |
| ink | `#282238` | `#E4DFD5` | Reading text, Wivyn's and the owner's words |
| ink-2 / ink-3 / ink-4 | `#524B62` `#6C657A` `#7F788B` | `#B5B2BD` `#928E9C` `#757080` | Secondary / labels / timestamps and placeholders |
| wisteria (hover, pressed) | `#6852AD` (`#5B459C`, `#503C8A`) | `#9687C4` (`#A597D1`, `#8778B3`) | The one primary action per view, live work, the spinner |
| wisteria-soft / wisteria-ink | `#E4DFF8` / `#533F8D` | `#1F1A2B` / `#BEB3E0` | The owner's words, highlights / accent text, links |
| petal | `#A08FD0` | `#9083B5` | Focus ring, reasoning marks |
| fog / moss / rose | `#686F92` `#416F52` `#B0455C` | `#A1A9CB` `#84B99C` `#DC8492` | Waiting / done / failed |
| rose-soft / rose-ink | `#FAE3E6` / `#8E3649` | `#391D23` / `#EFACB5` | Error fill / error text |

Radii are 6 (inline code, navigation), 10 (controls), 12 (rows, the page), 16 (cards) and 24 (the composer). Durations are .12s for feedback, .24s for opening and switching and .36s for entrances, eased `cubic-bezier(.22,1,.36,1)`; loops ease in and out. Two shadows: card `0 10px 30px rgb(60 40 120 / .07)` and pop `0 20px 50px rgb(60 40 120 / .14)`. Lucide icons get an animate-ui-style hover motion (`animate-icon-*`), off under reduced motion. Fonts stay system fonts: Songti SC for the wordmark, SF Mono for code and the dango.

Map these onto the shadcn theme variables (`--background`, `--card`, `--primary`, `--muted`, `--border`, `--ring`, `--destructive` and so on) instead of inventing a parallel set. Type is small, after Linear (WIVYN-95): the agent and the user share one reading size, 13.5pt with about 1.75 leading and 0.15pt tracking; the chrome (sidebar, title) is 12.5, labels 11.5, timestamps 11, the empty-state greeting 17. The reading column is 600pt, about 44 Chinese characters a line. System fonts (SF with PingFang SC). The source of truth is `Metrics` in `Theme.swift`. The agent and the user are told apart by colour only.

## Banned (墨紫 rules, kept by the owner)

- Gold, amber or "lamp" warmth in any form.
- Photos, illustrations, textures, noise overlays and decorative backdrops, except the owner-approved WIVYN-48 brand pair (the 小藤团子 mascot and the ASCII wisteria backdrop).
- Glow: blurred halos, radial light, rim glow and pulsing shadows. A border beam, if used, is a thin 1px line with no halo.
- Glass: `backdrop-filter` blur. Surfaces are opaque.
- Pills (fully rounded buttons) and coloured left-edge stripes. (Chat bubbles were lifted by the owner on 2026-10-23 for the transcript. Since WIVYN-48 only the owner's message is a bubble, on the right in wisteria-soft; Wivyn's words are plain text led by the dango.)
- Message action rows and feedback widgets (copy, thumbs, regenerate under every message).

## Preserved behaviour

The redesign changes presentation, not truth. Everything listed under "Preserved interaction and truth" in DESIGN-PREVIEW still holds: the IME/composition guard, pending/failed semantics, scroll anchoring, local storage and provider disclosure. The desktop smoke suite runs through `pnpm e2e:isolated`; give controls stable accessible roles and names so its journeys can find them.

## History

The earlier exploration log (photos, palettes, voided 墨紫 sign-off) stays outside the repository. It is not part of this baseline.

## Frontend v2 (2026-10)

The previous renderer and its T-7…T-14 application log were deleted on 2026-10-23; they remain in git history before [ADR-0011](../DECISIONS/0011-frontend-v2.md). The rewrite in `apps/pergola` follows this baseline and the rules in its README. Its feature list comes from the product component tree. The v2 component plan is in components-v2.
