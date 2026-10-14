# Wivyn Design System — Wisteria / v0.1

> **Status: design proposal, not implemented.** For owner review in [DESIGN-001](https://github.com/Yeman-sker/Wivyn/issues/5). This document sets the visual and UX direction for P0-003A; source code and [actual status](STATUS.md) remain authoritative for current behavior.

## 1. Design intention

Wivyn is a local-first personal Agent, **not a purple-skinned clone of a chat product**. It feels calm, observant, capable and quietly alive. Its symbol is the botanical **purple wisteria**, rendered as a living, downward-blooming vine rather than a generic flower emoji or monogram.

- **Quiet confidence:** information hierarchy and reliable feedback before ornament.
- **Growing with you:** agent capabilities can develop over time, but the UI never suggests a capability before it exists.
- **Calm intelligence:** clear evidence, clear uncertainty, no gratuitous celebration, no fake typing or tool activity.
- **Privacy clarity:** engine and model status are distinct. A configured provider may receive conversation content; “local-first” does not mean inference is entirely offline.
- **Lightweight by design:** reduced rerenders, disciplined dependencies and modest motion.

Public brand line: **Wivyn — Grows with you.** The personal meaning behind the purple wisteria is private and excluded from public copy.

## 2. Product truth: what's real now vs next

**Current merged P0-002:** one durable root conversation; engine health/readiness; POST /messages with durable HTTP 202 admission; GET /conversation returning ordered request outcomes and a non-durable progress observation; SQLite restart recovery. GUI currently only shows connection diagnostics.

**P0-003A proposed:** a real chat composer, persisted message list, pending/completed/error states, reconnect, keyboard interaction and a genuinely usable mobile layout on top of those **existing** endpoints. Do not pretend there are multiple sessions, streaming tokens, memory editing, active tools, approval cards, task scheduling, or a working model picker.

**P0-003B proposed later:** incremental event delivery (candidate SSE), snapshot reconciliation and more sophisticated activity views, after a separate protocol ADR.

See [live API contracts](CONTRACTS.md), [architecture](ARCHITECTURE.md), [security](SECURITY.md), and [brand](BRAND.md).

## 3. Information architecture and desktop shell

| Region | Desktop reference | Role |
| --- | --- | --- |
| Left navigation | 232 px | Wivyn brand; **Current conversation** as the sole active destination; future modules clearly marked “Later” and disabled |
| Center canvas | Flexible, max transcript width 760 px | Main timeline: user messages, Wivyn committed answers, request state, errors |
| Context panel | 254 px at wide desktop only | Engine connected/disconnected, model ready/not configured, local storage notes. No invented tool timeline |
| Top bar | 64 px | “Current conversation”, small explicit readiness label, mobile navigation control |
| Composer | Bottom of center, max width 760 px | Draft field, send, keyboard instructions, error/retry guidance, never falsely marked delivered |

At widths below 1200 px hide the context panel and preserve an inline status indicator. Below 760 px the left sidebar becomes an explicit, accessible drawer; composer remains in the viewport and respects mobile safe areas. The reading surface should never horizontally scroll at 390 × 844.

Use content-first spacing and a maximum transcript width instead of filling a large monitor with stretched text. Avoid a decorative right panel if it ceases to provide accurate status.

## 4. Design tokens (dark-first proposal)

These are **design tokens** to map to CSS variables; they are not an instruction to change any running backend configuration.

| Token | Hex | Intended use |
| --- | --- | --- |
| canvas | #14111A | background |
| sidebar | #1A1622 | navigation and frame |
| surface | #211B2B | cards and composer |
| elevated | #2B2437 | hover/raised surface |
| outline | #3B3248 | borders/separators |
| text-primary | #F1EAF7 | primary text |
| text-secondary | #BDB0CC | secondary text |
| text-muted | #9F91AE | quieter labels |
| wisteria | #C5A4E2 | meaningful accent, link and focus state |
| vine | #6F548F | selected fills / subtle accents |
| leaf | #A2D4B1 | ready/success state |
| amber | #E5C997 | pending/caution |
| rose | #EEACB1 | failed/disconnected |

Measured WCAG relative contrast against canvas: primary ~15.9:1, secondary ~9.1:1, muted ~6.3:1, wisteria ~8.7:1. Against surface: ~14.2:1, ~8.2:1, ~5.7:1, ~7.8:1 respectively. **These refer to text on the defined dark backgrounds**, not all color combinations; evaluate filled buttons, overlays, transparency and hover states separately. Status uses **color plus text/icon**, never color alone.

Typography: system sans stack (Apple/Windows/Linux and Chinese fallback), no required network font loading. UI labels 12–13 px; body 14–15 px / line height 1.6; assistant body 15–16 px / 1.7; section headings 20–24 px; welcoming title 28–32 px; wordmark 21–23 px. Use tabular-nums for counters. Avoid a giant hero that consumes the conversation area.

Spacing follows 4 px base: 4 / 8 / 12 / 16 / 24 / 32 / 48. Border radii: control 10–12, card 16, composer 18–20. Border width 1 px; subtle separation before shadow. Sidebar and persistent elements should align on a consistent grid.

## 5. Wisteria as a living identity

The mark must contain a recognizable vine and dependent clusters of blossoms. Prefer a small hand-authored SVG with botanical rhythm: narrow green stem, asymmetrical purple petals, restrained irregularity. **Do not turn every action icon into a flower.**

- Idle: resting blossom; no loop required.
- Ready: one gentle accent in header; no constant animation.
- Working: up to one nonessential 2–3 s micro-motion on the mark, while **text says “正在处理”**.
- Answered: static, subtly settled state; no confetti or attention hijacking.
- Disconnected: mark stays legible; error communicated through text and status, not wilted/broken flower imagery.
- Reduced motion: honor prefers-reduced-motion; zero essential meaning depends on movement.

Use CSS transforms/opacity instead of layout-shifting effects. Pause decorative animation when document is hidden. A 3D mascot, canvas particle system and full-screen falling-petal animation are out of scope.

## 6. Components: build vs borrow

**Wivyn-owned components:** AppShell, BotanicalMark, ConversationTimeline, MessageTurn, Composer, EngineStatus, AgentReadiness, InlineNotice, EmptyConversation, and RequestOutcome. These encode Wivyn's contract and personality.

**Borrow accessible primitives only as needed:** Base UI or shadcn/ui components for Dialog, Tooltip, Popover, Menu and future Select. If using shadcn/ui, choose the Base UI flavor consistently; do **not** install Base UI and a Radix-backed copy of the same controls without need. Official references: [shadcn for existing Vite apps](https://ui.shadcn.com/docs/installation/vite), [Base UI quick start](https://base-ui.com/react/overview/quick-start).

**Styling:** lightweight CSS custom properties are enough for the current slice. Tailwind CSS v4 is a **proposed** implementation option, not an automatic permission to replace existing CSS or add another UI framework. Any new dependency requires pinned versions, bundle inspection and PR explanation. Keep primitives initially local to apps/web; add a separate shared UI package only after multiple consumers exist.

Icons: a restrained, consistent 1.5–1.75 px stroke family (e.g. Lucide); preserve stroke and size consistency. Do not rely on emoji as interactive icons. Native browser controls remain acceptable when visually aligned.

## 7. Critical UX states (P0-003A)

| State | What the user sees | Required behavior |
| --- | --- | --- |
| Initial loading | Compact loading label + stable empty shell | Fetch real health + snapshot, no fabricated messages |
| Engine connected / agent ready | Discrete green + explicit ready text | Composer enabled |
| Engine connected / agent not configured | Amber “模型尚未配置”; history remains visible | Composer disabled; link to setup instructions, no fake success |
| Misconfigured | Clear configuration error without secret details | Composer disabled; instructions |
| Engine disconnected | “无法连接本地 Engine”; retry affordance | Composer disabled; retain existing visible committed content; never label new input submitted |
| Draft | Multiline textarea with visible focus | Enter sends, Shift+Enter newline, IME composition does not trigger send |
| Submitting | Pending state tied to **one stable requestId** | POST once; HTTP 202 means admitted, **not answered** |
| Accepted / pending | Turn visible as pending with a small activity label | Poll snapshot without overlapping requests; no fake token stream or thinking text |
| Answered | User input + committed answer | Render server snapshot, not guessed provisional text |
| Failed | One explicit failed turn, safe message | Clear next action; terminal failures require new requestId for a new attempt |
| Ambiguous transport failure | “发送状态未确认” + “检查记录” | Re-read snapshot first; preserve requestId and normalized message for retry; **never silently generate a different requestId** |
| Reconnect / engine restart | Restore current persisted timeline from snapshot | Reconcile by requestId; avoid duplicate bubbles; no replay claims |
| Long content | Readable lines and stable scroll position | Safe plain text first; no HTML injection; preserve scroll unless user is at bottom |

The existing backend has no cancel endpoint or per-token stream. Do not show a working Stop button or token animation in P0-003A. Do not add session navigation until backend supports actual multiple conversations.

## 8. Accessibility and keyboard

- Buttons and icon controls have accessible names; minimum 44 × 44 px interactive targets on touch.
- Visible focus ring (at least 2 px) distinct from hover; do not remove outlines with no replacement.
- Contrast target WCAG AA (4.5:1 normal text, 3:1 large text and meaningful controls).
- One main landmark, meaningful headings, nav landmark, form label; live status announcements are selective, not announced on every snapshot poll.
- Composer Enter / Shift+Enter / IME semantics; send disabled when draft invalid or agent unavailable.
- Reduced-motion, 200% browser zoom, narrow viewport and keyboard-only navigation are acceptance checks.
- Only display provider/model details that the API safely supplies. Never surface API key material, local SQLite paths or raw provider diagnostics.

## 9. Performance, privacy and review gates

- No remote fonts, image CDNs, or design-time tracking dependencies required.
- No polling while offscreen if it serves no user purpose; resume with a new snapshot on visibility return.
- Bound polling and avoid overlapping fetches; differentiate idle vs pending cadence (proposed 3 s idle / 1 s pending, subject to tests).
- Long transcript virtualization only when profiling justifies it; preserve keyboard, scroll and assistive technology behavior.
- Render messages as escaped content; treat model output as untrusted. No raw HTML injection.
- Draft persistence is a privacy decision, not automatic. For uncertain admission, retain requestId/message during the active view and reconcile with the server; do not claim durable local outbox or lossless restart without implementation and tests.
- Do not expose sensitive conversation content in screenshots, fixtures or telemetry. All prototype examples are synthetic.

## 10. Visual review and handoff

Open the [standalone concept preview](design/wivyn-shell-preview.html) locally in a browser. It is a **mock-only HTML file** with local state toggles and simulated text; it neither calls the engine nor represents shipped UI.

Review on desktop **1440 × 900** and mobile **390 × 844**. Evaluate hierarchy, typography, botanical motif, calmness, legibility, settings/offline states, layout transitions, and whether any planned module misleadingly looks implemented.

After explicit owner approval, split P0-003 into:

1. **P0-003A — functional snapshot-based chat** using only existing backend endpoints; focus on correctness, accessibility and real messages.
2. **P0-003B — streaming and rich agent activity** after a separate ADR defining incremental transport, sequence/reconnect semantics and fallback.

Do not merge this design PR merely because the docs check passes: visual owner review is a gate.
