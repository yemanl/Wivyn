# Desktop UI/UX redesign baseline

Status: **owner-selected reference (2026-10-21); foundation, T-8 shell, T-9 conversation and T-10 confirmations and T-11 work rows implemented and validated. T-12 feature surfaces implemented and validated; T-13 pin sorting and canonical styles implemented and validated; T-14 mounted-feature coverage implemented and validated; final independent acceptance remains a merge gate.** It supersedes the temporary MonoCode-inspired shell described in [DESIGN-PREVIEW](../DESIGN-PREVIEW.md).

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

`apps/ui` (Frontend v2) enforces this table through [`apps/ui/stack.json`](../../apps/ui/stack.json); see [ADR-0011](../DECISIONS/0011-frontend-v2.md).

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

## Renderer rebuild (2026-10)

The owner judged the T-7…T-14 result still unattractive. The cause was not the library choice; three implementation choices hid the libraries:

1. Tailwind Preflight was omitted. The shadcn components assume it, so borders and buttons rendered wrongly. **Preflight is now on.**
2. shadcn's radix styles use state variants such as `data-open:`, `data-checked:` and `data-active:`. shadcn defines them in its own stylesheet; they were missing here, so Tailwind matched attribute *presence*. Every sidebar row looked selected (`data-active="false"` still matched), and switches lost their checked colour. **`theme.css` now defines these variants** with Radix `data-state` semantics.
3. Eight hand-written stylesheets restyled library components through descendant selectors, for example `.conversation-sidebar button { border … }`. **They are deleted.**

Rules from here on:

- Library components render as shipped. Change their look only through theme tokens and utility classes on the instance, or by editing the generated source in `components/ui` or `components/ai-elements` itself. Never use a descendant selector that targets `[data-slot]`, `button` or another component from outside.
- `src/features.css` holds the only shared rules: baseline typography for raw domain markup inside `.feature-page` (headings, copy, `dl`, native fieldsets and checkboxes, `pre`), and the long-reading surfaces. Every rule is `:where()`, so it has zero specificity, sits in `@layer components`, and any utility overrides it.
- Shared skeleton: `components/feature-page.tsx` (`PageHeader`, `BackButton`, `PageTabs`/`PageTab`, `RowGroup`, `Toolbar`, `Time`). Rows are `WorkRow`s inside one hairline `RowGroup` card with dividers, not separate boxes.
- Explanatory copy is 12–13px `subtle-foreground`; IDs and digests are monospace 11px. Copy stays visible because the E2E suite reads it.
- Visible times use `Time` (English, 24-hour). The exact saved instant stays in `dateTime` and the tooltip.
- The owner accepted the library's default user message block (right-aligned, `bg-secondary`) on 2026-10-23. Of the banned list above, this replaces only "chat bubbles"; agent replies remain unboxed text.

Design preview: `apps/renderer/preview/` replaces the preload bridge with contract-validated sample data, so the renderer can be designed in a plain browser. Run it with `pnpm --filter @wivyn/renderer exec vite`, then open `/preview/index.html`. It is never part of `vite build`. `pnpm --filter @wivyn/renderer exec tsx --conditions=development preview/check-mocks.ts` parses the sample data with the real contracts.


## Desktop shell application (T-8)

The first shell slice composes Nova Sidebar with the library Resizable split,
retaining the actual conversation management and three existing workspace entry
points rather than copying the demo navigation. Only frame geometry, tokens and
icons change. Existing Settings remains in Routines & inbox; no fictitious model
selector, counts or controls are introduced. The native titlebar is unchanged.
The implementation and validation record
distinguishes the authored shell from completed Electron proof and later cards.


## Conversation application (T-9)

The existing conversation uses library Conversation/Message structure with a
shared reading size and color-only role distinction. Current native tool/status
information becomes library trace/status rows; the composer uses Prompt Input
without adding unsupported controls. The existing Find, reading, draft and
admission controllers keep ownership. The acceptance and provenance record
tracks actual validation separately from authored code and later approval cards.


## Owner-confirmation application (T-10)

One AI Elements/Nova card presents the existing file, routine, task and memory
confirmation flows. Actual source attribution, exact review facts and controls
remain; source chips, inset effect lists and answer footers use canonical tokens.
Risk/expired states use rose without adding demo holds or timers. The
implementation and validation record
records actual frozen checks and source-bound Electron captures separately from
final independent acceptance.


## Background-work rows (T-11)

CLI-generated Nova Item composition supplies one native-li row across Inbox,
routines/occurrences, task summaries and existing Activity. Original hierarchy,
content, controls and explicit decisions remain. T-9 traces and T-10 confirmations
retain their library presentation inside the shared composition. See the
matched native captures and acceptance record.


## Feature surfaces (T-12)

Memories, Skills/capabilities, current inspectors, MCP and existing Settings share
Nova rows and controls while original controllers, native control semantics,
copy and exact operations retain authority. Shared theme rules replace two page
stylesheets; memory authority uses ivory/pale-wisteria text without changing
provenance. See the actual validation and native image record.


## Pin sorting and canonical styles (T-13)

Separate Nova actions compose dnd-kit pointer/keyboard sensors over existing
conversation selection rows. Confirmed Engine order alone ranks manual pins;
filtering preserves hidden slots and cancel/IME/source changes preserve authority.
Native li semantics are distinct from the grip source and row drop target.
Legacy style.css is deleted into canonical/domain owners, with obsolete overrides
merged. See the actual native validation/image record.
T-14 below closes the implemented-feature inventory and remaining design gaps.


## Implemented feature inventory (T-14 / Issue #138)

This inventory follows mounted production composition at merged T-13, then the
T-14 presentation changes. “Pattern only” means the demo illustrated an appearance,
not this implemented feature or authority. Nothing in the demo adds a route.
The source links identify actual screens and shared components; their existing
controllers still own each state and operation. All rows use the canonical dark
palette, native titlebar, 54px frame header and shared reading typography.

| Implemented feature / states | Production screen or component | Demo coverage | Delivered design |
| --- | --- | --- | --- |
| New/select/rename/archive/restore conversation, Info and local-history/provider disclosure | [shell/root](../../apps/renderer/src/main.tsx), [DesktopShell](../../apps/renderer/src/DesktopShell.tsx) | Conversation frame pattern only | Nova inset Sidebar/Resizable; existing management form now uses Nova Button/Input. Original Info remains native disclosure. |
| Literal title filter, empty/outside-filter selection, bounded input and clear | [root filter](../../apps/renderer/src/main.tsx) | Not covered | Nova Input and secondary Button in existing sidebar flow; truthful counts and hidden selection explanation remain. |
| Pin/unpin, capacity/unknown change, explicit retry, persisted manual/filtered order, drag/keyboard cancellation | [PinControls](../../apps/renderer/src/ConversationPinControls.tsx), [SavedConversations](../../apps/renderer/src/SavedConversations.tsx) | Not covered | Nova controls and separate dnd-kit grips; read/set/reorder authority from T-13 remains. |
| Committed conversation history, pending/failed/no-history, draft/send/read-only unknown admission, provider/disconnection/archive status | [root/composer](../../apps/renderer/src/main.tsx), [Transcript](../../apps/renderer/src/Transcript.tsx) | Conversation pattern; recovery not covered | T-9 Conversation/Message/Prompt Input with unchanged ordinary admission; existing Button recovery, wrapped status and equal 15px/1.75 reading. |
| Transcript Find, literal matches/occurrences, keyboard/IME, scroll/Latest and per-chat reading | [Transcript](../../apps/renderer/src/Transcript.tsx) | Not covered | Nova secondary controls and multiline Textarea in the existing search region; bounded geometry, highlights and reading owner remain. |
| Native live activity, provisional versus committed text, tool observations/errors, reconnect | [Activity adapter](../../apps/renderer/src/Activity.tsx), [ActivityView](../../apps/renderer/src/features/activity/ActivityView.tsx) | Trace pattern only | AI Elements ChainOfThoughtStep, prompt-kit SystemMessage and Nova WorkRow; never another final answer. |
| Workspace grant/Skills list, enable/disable/replacement, local instruction inspection and current-source warnings | [Capabilities](../../apps/renderer/src/Capabilities.tsx), [SkillInstructions](../../apps/renderer/src/SkillInstructions.tsx) | Not covered | T-12 Nova Item/control/inspector language; native exact-identity checkboxes and inert text. |
| General file Action preview/approve/deny/resume, expiry/changed-target/unknown outcomes | [ActionReview](../../apps/renderer/src/features/actions/ActionReview.tsx) | Confirmation pattern only | T-10 AI Elements Confirmation/Nova Alert; separate consent/publication facts and original actions. |
| Saved Inbox/result reference → exact Action origin, unavailable/disconnected preview, Refresh and Back | [ActionDestination](../../apps/renderer/src/features/actions/ActionDestination.tsx) | Not covered | Shared feature-page inspector and Nova controls surrounding the unchanged owner-confirmation card. |
| Web opt-in/revocation and provider/privacy disclosures | [ExecutionManager](../../apps/renderer/src/Execution.tsx) | Not covered | T-12 section/secondary Button, existing copy and current Engine status only. |
| MCP server trust/start/stop, tool/schema inspection, explicit consent/change/revocation and connection errors | [McpManager](../../apps/renderer/src/features/mcp/McpManager.tsx) | Not covered | T-12 Nova Item/controls and inert bounded inspector; no server/tool invented by demo. |
| Manual and automatic memories, filter/paging/empty, create/edit/conflict/delete, authority/source provenance | [MemoryManager](../../apps/renderer/src/memory/MemoryManager.tsx) | Memory row pattern only | T-12 Item/Input/Textarea/NativeSelect/Switch; ivory user and pale-wisteria automatic reading, T-10 deletion confirmation. |
| Memory source read/loading/unavailable/disconnected evidence | [SourceInspector](../../apps/renderer/src/memory/SourceInspector.tsx) | Not covered | T-12 wrapped selectable 15px/1.75 inspector with original guards/labels and retry. |
| Proactive Inbox/Routines/Tasks/Settings navigation and immutable original-operation retry | [ProactivePanel](../../apps/renderer/src/ProactivePanel.tsx) | Not covered | Nova secondary buttons remain in the existing navigation landmark/order; outlined current page, no tab-widget behavior or new route. |
| Inbox unread/hidden pages, current-page counts, explicit read/hidden decisions, selected item outside filter and saved navigation | [Inbox](../../apps/renderer/src/features/inbox/Inbox.tsx) | Inbox row pattern only | T-11 WorkRow with Nova controls; native independent checkboxes, explicit paging and pale unread dot. |
| Shared manual task instructions/current capability choices/unavailable saved choices, raw allowance validation, edit/cancel/new attempt | [TaskWorkspace](../../apps/renderer/src/TaskWorkspace.tsx), [ManualTaskConfiguration](../../apps/renderer/src/features/tasks/ManualTaskConfiguration.tsx) | Not covered | Nova Textarea/Input/Button in native labelled fieldsets; flat canonical group surfaces, explicit range/help/error text and native checkbox focus. Both entrypoints share it. |
| Frozen task allowance/identity review and exact confirmation | [TaskWorkspace](../../apps/renderer/src/TaskWorkspace.tsx), [OwnerConfirmation](../../apps/renderer/src/components/OwnerConfirmation.tsx) | Confirmation pattern only | T-10 card with unchanged immutable origin/tool/allowance review and separate final admission. |
| Retained task confirmation discovery, exact review, verified admitted/absent/unavailable, acknowledge/retry/release | [TaskConfirmationRecovery](../../apps/renderer/src/features/tasks/TaskConfirmationRecovery.tsx) | Not covered | Nova discovery/inspection controls plus existing T-10 card; custody and admitted-versus-cleanup truth remain separate. |
| Task paged/archive history, current counters/status, cancel, exact cross-chat detail, attention closure/refusal/reconciliation, new attempt | [TaskHistory/TaskDetails](../../apps/renderer/src/features/tasks/TaskHistory.tsx), [TaskWorkspace](../../apps/renderer/src/TaskWorkspace.tsx) | Not covered | WorkRow and shared feature forms/secondary controls; exact instructions are inert/selectable, original lifecycle and focus owners remain. |
| Committed report, provenance/recorded Action links, result follow-up to selected ordinary chat, staging refusal | [TaskResultView](../../apps/renderer/src/features/tasks/TaskHistory.tsx), [ResultAnswer](../../apps/renderer/src/features/tasks/ResultAnswer.tsx) | Not covered | Shared WorkRow/result surroundings, Nova controls and bounded 15px/1.75 answer; follow-up still needs separate Send. |
| Result Find and restored query/occurrence/reading across same-report return, disconnected local reading | [ResultAnswer](../../apps/renderer/src/features/tasks/ResultAnswer.tsx) | Not covered | Nova multiline Textarea/secondary buttons in existing search landmark; compact 44px search field and bounded result viewport retain their owners. |
| Pending exact routine previews, confirm/refusal/expiry, lifecycle and occurrence pages, direct saved routine and run-task Back | [RoutineCenter](../../apps/renderer/src/features/routines/RoutineCenter.tsx), [ProactivePanel](../../apps/renderer/src/ProactivePanel.tsx) | Not covered | T-11 Item rows/T-10 Confirmation with Nova controls; native active-only filter and original scheduling-versus-task truth. |
| Routine title/instructions, once/daily/weekly/zone/weekday editing, raw allowance and independent review | [RoutineEditor](../../apps/renderer/src/features/routines/RoutineEditor.tsx) | Not covered | Nova Input/Textarea/NativeSelect/Button within original native form/fieldsets and checkbox labels; no picker or new scheduling semantics. |
| Missing/replaced/revoked routine capability repair, explicit none, stale/empty discovery | [RoutineCapabilities](../../apps/renderer/src/features/routines/RoutineCapabilities.tsx) | Not covered | Native UUID/label-bound checkbox rows and Nova Refresh in shared fieldsets; disabled controls and owned-focus recovery remain. |
| Conflict: inspect exact newer saved plan, cancel, explicitly prepare complete retained edits against its revision | [RevisionRecovery](../../apps/renderer/src/features/routines/RevisionRecovery.tsx) | Not covered | Bordered opaque feature inspector separates saved facts from retained editor; Nova Inspect/Prepare/Cancel without read-as-adoption. |
| Expired first-time review → prepare editable fresh review, unknown original proposal retry | [ProactivePanel](../../apps/renderer/src/ProactivePanel.tsx), [RoutineEditor](../../apps/renderer/src/features/routines/RoutineEditor.tsx) | Not covered | Reuses existing exact preview, canonical editor and secondary controls; separate fresh Review/Confirm remain. |
| Requested Run now acknowledgement, exact refresh/unknown/disconnected status and saved-task Open | [RunReceipt](../../apps/renderer/src/features/routines/RunReceipt.tsx) | Not covered | Flat shared recovery surface/Nova controls with full source/time/revision; reservation is never styled as task success. |
| Retained Run now discovery/capture time, exact comparison, accepted receipt/acknowledge versus absent retry/release, persistence uncertainty | [RunNowRecovery](../../apps/renderer/src/features/routines/RunNowRecovery.tsx) | Not covered | Shared recovery surface and Nova controls; existing one-use focus/reading and immutable operation owners remain. |
| Resident/notification opt-ins, actual Main platform status and unsupported/denied states | [ResidentControls](../../apps/renderer/src/features/inbox/Inbox.tsx) | Settings row pattern only | T-12 Nova Item and original native independent checkboxes. Actual OS tray/notification implementation stays outside Renderer; no demo-only Settings route. |

### Patterns for the demo gaps

- **Local tools around reading.** Find/filter/metadata compose the existing Nova
  input and button primitives around the same labelled search/form/Info owners.
  Search stays multiline and compact; no Command palette or navigation replacement.
- **Explicit configuration before consent.** Task and routine editors keep native
  fieldsets, checkbox identity, raw controlled text and error associations. Nova
  fields and canonical flat groups supply appearance; the established review and
  confirmation boundary remains visible and separate.
- **Saved fact beside retained intent.** Revision inspection, task attention and
  custody recovery use opaque bounded inspectors, full wrapped provenance and
  secondary Nova controls. No automatic adoption/retry, fabricated progress or
  success from a read. Existing WorkRow and Confirmation remain reusable owners.
- **One operation, distinct truths.** Run now local capture, Engine reservation,
  scheduling state, task completion and custody cleanup retain separate copy and
  controls in the shared recovery surface. Rose remains risk/unknown; wisteria is
  focus/live work, with no edge stripes, pills, glow or extra badges/counts.
- **Native semantics stay native.** Checkboxes, fieldsets, details, labelled
  scrollable readers and current-page navigation remain their existing elements.
  Button/Input/Textarea render the original native controls with original refs
  and handlers. NativeSelect adds its standard library wrapper only. Generated
  components are reused unchanged; no dependency or custom behavior is introduced.

`TaskCenter.tsx` is an exported unmounted controlled view, superseded in production
by TaskWorkspace; it is not an extra shipped route or a new screenshot claim.
[Presentation](../../apps/renderer/src/Presentation.tsx) supplies the existing
MotionConfig and one dark Toaster; it creates no automatic toast or extra route.
Nonvisual controllers, transport, reducers and window-only report sessions are
mapped through their owning screen above and retain their state authority.
Native titlebar, OS tray/menu and notification dialogs remain platform surfaces,
not invented Renderer designs or certification claims. All newly designed routes
are built in the product; updating the illustrative HTML demo is unnecessary.

The T-14 implementation and actual evidence record
tracks screenshot coverage and exact executed gates separately from this map.


T-14 actual source-bound isolated verification passes 16/16 affected and COMPLETE
252/252 Electron with thirty-six new native captures over eighteen surface views.
The canonical evidence distinguishes product/test identity, final docs-only
inheritance, generated-source reuse and remaining physical-platform limits.
