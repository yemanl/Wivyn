# Desktop UI/UX redesign baseline

Status: **owner-selected reference (2026-10-21); foundation, T-8 shell, T-9 conversation and T-10 confirmations and T-11 work rows implemented and validated. T-12 feature surfaces implemented and validated; T-13 pin sorting and canonical styles implemented and validated; T-14 remains pending.** It supersedes the temporary MonoCode-inspired shell described in [DESIGN-PREVIEW](../DESIGN-PREVIEW.md).

## Scope

- **Dark theme only.** Do not build a light theme or a theme switcher.
- **Desktop Electron only.** No mobile or tablet layouts. Do not add breakpoints below the desktop minimum window.
- **Library-first, branding later.** Build the product from mature component libraries. Deep branding is a later, separate phase: the crest, the raceme and bud glyphs, and bespoke motion. Until then, use the text wordmark and Lucide icons as placeholders.

## How to build: libraries first, the demo as visual reference

**Function first.** The demo predates much of the implemented product, and its screens and flows differ from what the app actually does. The implemented features decide **what** each screen contains and how it behaves: its structure, navigation, flows, states and copy. The demo only guides **how it looks**: colour, type, density, spacing, surfaces and component styling. When they differ, follow the implemented feature and give it the demo's look. Never drop, hide, reorder or reshape a working feature to match the demo, and never add a demo element the product doesn't back.

[`wisteria-elements.html`](wisteria-elements.html) is a **visual reference**, not a pixel spec. It is one self-contained HTML demo with a Conversation view and a Components sheet; open it in a browser, it loads nothing remote. It shows the intended layout, density, colour and component states. Its sample content (Kyoto trip, calendar, model names, routines) is illustration only. Never ship a fictitious panel, control or number that the Engine does not back.

1. Compose every screen from the libraries in the stack below. Install components through the shadcn CLI and its registries, so their source lives in the repo and stays editable.
2. Keep a library component's structure, behaviour and accessibility. Make it look like the demo through theme tokens and Tailwind classes, not by rewriting it.
3. When the demo and a library component disagree, the library component wins. Match the demo's look as closely as tokens allow.
4. Hand-write a component only when no listed library has one that fits. Say why in the PR.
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

Dependency rules:

- Pin exact versions.
- Run `pnpm list --prod` after every addition and check for duplicate versions.
- Registry components may pull their own dependencies. Check each one against the table first, and keep only what is needed.
- Every new dependency needs the owner's `deps` grant on that task.

## What the demo shows

These are visual patterns to reuse where an implemented feature needs them, not a feature list.

- **Layout:** an inset sidebar on the left (wordmark, New conversation, Inbox, conversation groups, and Memories and Settings at the foot) and one main area. A 54px top bar, a centred 760px reading column and a docked composer at the bottom. No top tab bar.
- **Agent work as a trace:** every step is one line: an icon, a title in the right tense, a quiet description and an expandable body. Reasoning, Chain of thought, Subagent, Plan and Queue reuse that row.
- **Confirmation:** one card shape for every restricted action. It has a source chip, a title and summary, an inset list of effects (`+` add, `~` change, `−` remove), and a footer with the answers.
- **Inbox, Memories, Settings:** the same row component, opening in place. Unread is a pale dot, never an edge line.
- **Composer:** attachments as chips, the model menu, a Context indicator and send ↔ stop.

## Tokens

The system font only (SF Pro / PingFang SC). No remote fonts.

| Token | Value | Role |
| --- | --- | --- |
| night | `#0D0A13` → `#110C15` | App background (flat vertical gradient only) |
| lacquer | `#16111D` / `#1C1625` / `#221B2C` | Sidebar, raised surfaces, popovers |
| wisteria | `#8E7DC4` | Live work, settled checks, focus ring |
| wisteria-pale | `#CFC3EE` | Highlights, shimmer, waiting state, quiet links |
| ivory | `#EFE6D6` (hover `#F6F0E6`, pressed `#D9CFBF`) | The one primary action per view; memories you wrote yourself |
| moon | `#E8E3EE` / `#B9B1C6` | Primary text / secondary text and the user's words |
| mute | `#7D758C` / `#5A5366` | Tertiary text, labels |
| rose | `#D29A98` | Errors, risk, unknown outcome |
| hair | `rgba(255,255,255,.07)` / `.11` | Hairlines and inset borders |

Map these onto the shadcn theme variables (`--background`, `--card`, `--primary`, `--muted`, `--border`, `--ring`, `--destructive` and so on) instead of inventing a parallel set. The agent and the user share one reading size (15px, line-height 1.75). They are told apart by colour only.

## Banned (墨紫 rules, kept by the owner)

- Gold, amber or "lamp" warmth in any form.
- Photos, illustrations, textures, noise overlays and decorative backdrops.
- Glow: blurred halos, radial light, rim glow and pulsing shadows. A border beam, if used, is a thin 1px line with no halo.
- Glass: `backdrop-filter` blur. Surfaces are opaque.
- Chat bubbles, pills (fully rounded buttons) and coloured left-edge stripes.
- Message action rows and feedback widgets (copy, thumbs, regenerate under every message).

## Preserved behaviour

The redesign changes presentation, not truth. Everything listed under "Preserved interaction and truth" in [DESIGN-PREVIEW](../DESIGN-PREVIEW.md) still holds: the IME/composition guard, pending/failed semantics, scroll anchoring, local storage and provider disclosure. All existing Electron E2E scenarios must keep passing through `pnpm e2e:isolated`, and accessible roles and names must stay stable.

## History

The earlier exploration log (photos, palettes, voided 墨紫 sign-off) stays outside the repository. It is not part of this baseline.


## Desktop shell application (T-8)

The first shell slice composes Nova Sidebar with the library Resizable split,
retaining the actual conversation management and three existing workspace entry
points rather than copying the demo navigation. Only frame geometry, tokens and
icons change. Existing Settings remains in Routines & inbox; no fictitious model
selector, counts or controls are introduced. The native titlebar is unchanged.
The [implementation and validation record](../evidence/t8-desktop-shell/README.md)
distinguishes the authored shell from completed Electron proof and later cards.


## Conversation application (T-9)

The existing conversation uses library Conversation/Message structure with a
shared reading size and color-only role distinction. Current native tool/status
information becomes library trace/status rows; the composer uses Prompt Input
without adding unsupported controls. The existing Find, reading, draft and
admission controllers keep ownership. The [acceptance and provenance record](../evidence/t9-conversation-components/README.md)
tracks actual validation separately from authored code and later approval cards.


## Owner-confirmation application (T-10)

One AI Elements/Nova card presents the existing file, routine, task and memory
confirmation flows. Actual source attribution, exact review facts and controls
remain; source chips, inset effect lists and answer footers use canonical tokens.
Risk/expired states use rose without adding demo holds or timers. The
[implementation and validation record](../evidence/t10-owner-confirmations/README.md)
records actual frozen checks and source-bound Electron captures separately from
final independent acceptance.


## Background-work rows (T-11)

CLI-generated Nova Item composition supplies one native-li row across Inbox,
routines/occurrences, task summaries and existing Activity. Original hierarchy,
content, controls and explicit decisions remain. T-9 traces and T-10 confirmations
retain their library presentation inside the shared composition. See the
[matched native captures and acceptance record](../evidence/issue-126/README.md).


## Feature surfaces (T-12)

Memories, Skills/capabilities, current inspectors, MCP and existing Settings share
Nova rows and controls while original controllers, native control semantics,
copy and exact operations retain authority. Shared theme rules replace two page
stylesheets; memory authority uses ivory/pale-wisteria text without changing
provenance. See the [actual validation and native image record](../evidence/t12-feature-surfaces/README.md).


## Pin sorting and canonical styles (T-13)

Separate Nova actions compose dnd-kit pointer/keyboard sensors over existing
conversation selection rows. Confirmed Engine order alone ranks manual pins;
filtering preserves hidden slots and cancel/IME/source changes preserve authority.
Native li semantics are distinct from the grip source and row drop target.
Legacy style.css is deleted into canonical/domain owners, with obsolete overrides
merged. See the [actual native validation/image record](../evidence/t13-pin-sorting/README.md).
T-14 remains the final implemented-feature inventory and design-gap pass.
