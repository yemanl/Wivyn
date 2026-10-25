# Desktop UI/UX redesign baseline

Status: **owner-selected reference (2026-10-21); foundation, T-8 shell, T-9 conversation and T-10 confirmations and T-11 work rows implemented and validated. T-12 feature surfaces implemented and validated; T-13 pin sorting and canonical styles implemented and validated; T-14 mounted-feature coverage implemented and validated; final independent acceptance remains a merge gate.** It supersedes the temporary MonoCode-inspired shell described in [DESIGN-PREVIEW](../DESIGN-PREVIEW.md).

## Scope

- **Chinese UI.** Every label, button, status, placeholder and message is Simplified Chinese (owner decision, 2026-10-23). Keep technical terms as they are: Wivyn, Agent, MCP, Skill, Web, Token, model names and file paths, and Wivyn's part names from the [glossary](../GLOSSARY.md) (Heartwood, Hiraeth, Vines, Graft …).
- **Light theme only** (owner decision, 2026-10-23; replaces the earlier dark-only rule). Do not build a dark theme or a theme switcher.
- **Desktop Electron only.** No mobile or tablet layouts. Do not add breakpoints below the desktop minimum window.
- **Library-first, branding later.** Build the product from mature component libraries. Deep branding is a later, separate phase: the crest, the raceme and bud glyphs, and bespoke motion. Until then, use the text wordmark and Lucide icons as placeholders.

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
| Markdown and code | Streamdown, shiki | Wivyn's answers as Markdown; code and file views highlighted by shiki's JavaScript engine with a CSS-variables theme from the tokens (granted 2026-10-23) |

`apps/pergola` enforces this table through [`apps/pergola/stack.json`](../../apps/pergola/stack.json); see [ADR-0011](../DECISIONS/0011-frontend-v2.md).

Dependency rules:

- Pin exact versions.
- Run `pnpm list --prod` after every addition and check for duplicate versions.
- Registry components may pull their own dependencies. Check each one against the table first, and keep only what is needed.
- Every new dependency needs the owner's `deps` grant on that task.

## What the demo shows

These are visual patterns to reuse where an implemented feature needs them, not a feature list.

- **Layout (WIVYN-47, owner design, 2026-10-25):** the sidebar, 40px top strip, and 28px bottom strip form one continuous canvas. The main work page has 12px corners, an 8px right inset, and an 8px left inset when navigation is collapsed. The sidebar is 240px wide. Reading and input columns are at most 720px. Empty conversations center the existing composer above the vertical midpoint; messages or pending submissions dock it at the bottom without replacing the textarea. There is no top tab bar.
- **Navigation:** Hiraeth is the only feature row. Small header buttons retain ordinary and project conversation creation. Pinned, project, and 日常 groups use saved conversations. Wivyn's dropdown stays inside the sidebar and contains Settings. The conversation header displays project metadata without directory controls; the composer owns project selection and removal. Archives live in Settings.
- **Settings mode:** the sidebar changes to 返回 Wivyn and vertical 模型, Vines, Graft, 归档, and 关于 navigation. The main page changes with the category while the outer strips remain stable. Returning restores the working page, draft, and reading position. Settings forms stay mounted, hidden sections leave the focus and accessibility trees, and leaving a probe's page invalidates its result.
- **Density and motion:** navigation uses 13px text with 20px line height and 28px rows. Auxiliary labels use 12px with 18px line height. Reading text stays 15px with 1.75 line height. Page and composer corners are 12px, ordinary controls 8px, navigation and menus 6px, and compact notices 4px. Sidebar transitions take 220ms, can reverse from the current position, do not scale text, and stop for reduced motion. These are Wivyn targets, not measurements of Linear's DOM.
- **Agent work as a trace:** every step is one line: an icon, a title in the right tense, a quiet description and an expandable body. Reasoning, Chain of thought, Subagent, Plan and Queue reuse that row.
- **Confirmation:** one card shape for every restricted action. It has a source chip, a title and summary, an inset list of effects (`+` add, `~` change, `−` remove), and a footer with the answers.
- **Inbox, Memories, Settings:** the same row component, opening in place. Unread is a pale dot, never an edge line.
- **Composer:** attachments as chips, the model menu, a Context indicator and send ↔ stop.

## Tokens

**These tokens fix the colour palette only.** The owner chose **藤雾 (Wisteria Mist)** on 2026-10-23 from three prototypes, for the feeling of purple, noble, calm and longing (思念). Component design, detailed layout, spacing and type are not decided yet; when they are designed, they must take every colour from these tokens. The source of truth is [`apps/pergola/src/theme.css`](../../apps/pergola/src/theme.css).

Light theme only. The system font only (SF Pro / PingFang SC), no remote fonts. The whole window sits in a faint wisteria grey so no colour jumps out; ink is violet-black, never pure black; fog blue marks "not yet" states. Every text pair used for reading is at least 4.5:1.

| Token | Value | Role |
| --- | --- | --- |
| canvas | `#F1EFF6` | Window and sidebar background |
| paper | `#FBFAFD` | Main area, cards, popovers |
| well | `#F4F2F9` | Inset areas inside a card |
| hover / select | `#E9E6F0` / `#E2DEEC` | Hover fill / selected row |
| ink | `#261F36` | Primary text, Wivyn's words |
| ink-2 | `#5D5570` | Secondary text, the owner's words |
| ink-3 / ink-4 | `#6E6684` / `#A9A2B9` | Labels and placeholders / disabled |
| line / line-2 | `#E7E3EF` / `#D9D3E5` | Hairlines / input and card borders |
| wisteria | `#6956B0` (hover `#5D4AA4`, pressed `#523F98`) | The one primary action per view, live work, focus ring |
| wisteria-soft / wisteria-ink | `#ECE8F7` / `#4B3B8E` | Highlight fill and the text on it; links |
| fog | `#5E6894` | Waiting, time, "waiting for you" |
| moss | `#3A7868` | Done, settled checks |
| rose / rose-soft | `#AE3F57` / `#F8ECEF` | Errors, risk, unknown outcome / their fill |

Map these onto the shadcn theme variables (`--background`, `--card`, `--primary`, `--muted`, `--border`, `--ring`, `--destructive` and so on) instead of inventing a parallel set. The agent and the user share one reading size (15px, line-height 1.75). They are told apart by colour only.

## Banned (墨紫 rules, kept by the owner)

- Gold, amber or "lamp" warmth in any form.
- Photos, illustrations, textures, noise overlays and decorative backdrops.
- Glow: blurred halos, radial light, rim glow and pulsing shadows. A border beam, if used, is a thin 1px line with no halo.
- Glass: `backdrop-filter` blur. Surfaces are opaque.
- Pills (fully rounded buttons) and coloured left-edge stripes. (Chat bubbles were lifted by the owner on 2026-10-23 for the transcript: the owner on the right in wisteria-soft, Wivyn on the left in the well colour.)
- Message action rows and feedback widgets (copy, thumbs, regenerate under every message).

## Preserved behaviour

The redesign changes presentation, not truth. Everything listed under "Preserved interaction and truth" in [DESIGN-PREVIEW](../DESIGN-PREVIEW.md) still holds: the IME/composition guard, pending/failed semantics, scroll anchoring, local storage and provider disclosure. The desktop smoke suite runs through `pnpm e2e:isolated`; give controls stable accessible roles and names so its journeys can find them.

## History

The earlier exploration log (photos, palettes, voided 墨紫 sign-off) stays outside the repository. It is not part of this baseline.

## Frontend v2 (2026-10)

The previous renderer and its T-7…T-14 application log were deleted on 2026-10-23; they remain in git history before [ADR-0011](../DECISIONS/0011-frontend-v2.md). The rewrite in `apps/pergola` follows this baseline and the rules in its [README](../../apps/pergola/README.md). Its feature list comes from the [product component tree](component-tree.md). The v2 component plan is in [components-v2](components-v2.md).
