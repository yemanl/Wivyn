# Desktop UI/UX redesign baseline

Status: **owner-selected reference (2026-10-21); not implemented.** It supersedes the temporary MonoCode-inspired shell described in [DESIGN-PREVIEW](../DESIGN-PREVIEW.md).

The reference is [`wisteria-elements.html`](wisteria-elements.html): one self-contained HTML demo with a Conversation view and a Components sheet. Open it in a browser; it loads nothing remote. It shows layout, tokens, component shapes and states. Its sample content (Kyoto trip, calendar, model names, routines) is illustration only. Never ship a fictitious panel, control or number that the Engine does not back.

## What to take from the demo

- **Layout:** an inset lacquer sidebar on the left (crest, wordmark, New conversation, Inbox, conversation groups, Memories and Settings at the foot) and one main area. A 54px top bar, a centred 760px reading column and a docked composer at the bottom. No top tab bar.
- **Agent work as a trace:** every step is one Trace line (icon, title in the right tense, quiet description, expandable body). Reasoning, Chain of thought, Subagent, Plan and Queue reuse that row.
- **Confirmation card:** one shape for every restricted action. It has a source chip, a title and summary, an inset well listing effects (`+` add, `~` change, `−` remove), and a footer. Reversible answers use a click or ⌘↵. Irreversible answers use press and hold. Nothing is approved on a timer.
- **Inbox, Memories, Settings:** the same row component, opening in place. Unread is a pale bud, never an edge line.
- **Composer:** the avatar orb, attachments as chips, the model menu, the Context ring with a hover card, and send ↔ stop crossfade.
- **Thinking orb:** a dotted canvas sphere with four states: working, searching, composing and breathing.

## Tokens

Dark theme first. Follow the system font only (SF Pro / PingFang SC), with no remote fonts.

| Token | Value | Role |
| --- | --- | --- |
| night | `#0D0A13` → `#110C15` | App background (flat vertical gradient only) |
| lacquer | `#16111D` / `#1C1625` / `#221B2C` | Sidebar, raised surfaces, popovers |
| wisteria | `#8E7DC4` | Live work, crest, settled checks, focus ring, border beam |
| wisteria-pale | `#CFC3EE` | Orb highlights, shimmer, waiting state, quiet links |
| ivory | `#EFE6D6` (hover `#F6F0E6`, hold `#D9CFBF`) | The one primary action per view; memories you wrote yourself |
| moon | `#E8E3EE` / `#B9B1C6` | Primary text / secondary text and the user's words |
| mute | `#7D758C` / `#5A5366` | Tertiary text, labels |
| rose | `#D29A98` | Errors, risk, unknown outcome |
| hair | `rgba(255,255,255,.07)` / `.11` | Hairlines and inset borders |

The agent and the user share one reading size (15px, line-height 1.75). They are told apart by colour only.

## Banned (墨紫 rules, kept by the owner)

- Gold, amber or "lamp" warmth in any form.
- Photos, illustrations, textures, noise overlays and decorative backdrops.
- Glow: blurred halos, radial light, rim glow and pulsing shadows. The border beam is a thin 1px line with no halo.
- Glass: `backdrop-filter` blur. Surfaces are opaque.
- Chat bubbles, pills (fully rounded buttons) and coloured left-edge stripes.
- Message action rows and feedback widgets (copy, thumbs, regenerate under every message).

## Stack (one library per job)

| Job | Library | Notes |
| --- | --- | --- |
| Components | [shadcn/ui](https://ui.shadcn.com), Nova style | Source copied into the repo; restyle tokens, don't fork the look per screen |
| Agent components | shadcn registries [AI Elements](https://ai-sdk.dev/elements) and [prompt-kit](https://www.prompt-kit.com) | Copy source, the same as shadcn; no runtime SDK they don't need |
| Styling | Tailwind CSS v4 | Tokens above as CSS variables in one theme file |
| Icons | Lucide (`lucide-react`) | No other icon set, no hand-drawn SVG icons except the crest and the bud |
| Motion | Motion (`motion`) | `MotionConfig reducedMotion="user"`; opacity and transform only |
| Layout | `react-resizable-panels` | Sidebar / main split |
| Drag and drop | `dnd-kit` | Conversation pin reordering |
| Client state | Zustand | UI state only; Engine data stays in the existing hooks/IPC |
| Toasts | Sonner | Drop its `next-themes` peer if unused |

Dependency rules: pin exact versions. Check `pnpm list --prod` for duplicate versions after every addition. Never add a second library for a job above. Every new dependency needs the owner's `deps` grant on the task.

## Preserved behaviour

The redesign changes presentation, not truth. Everything listed under "Preserved interaction and truth" in [DESIGN-PREVIEW](../DESIGN-PREVIEW.md) still holds: the IME/composition guard, pending/failed semantics, scroll anchoring, local storage and provider disclosure. All existing Electron E2E scenarios must keep passing through `pnpm e2e:isolated`, and accessible roles and names must stay stable.

## History

The earlier exploration log (photos, palettes, voided 墨紫 sign-off) stays outside the repository. It is not part of this baseline.
