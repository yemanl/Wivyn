# Product component tree

Status: **draft for owner review (WIVYN-2).** Once confirmed, each node or group of nodes becomes a Linear issue in Frontend v2 (M1/M2), with sub-issues for parent/child and blocking relations for build order.

Every node is one Wivyn component. Each lists the `window.wivyn` methods it calls, the library component to start from (see the [stack](README.md#stack-one-library-per-job)) and the shared components it is built from. Features come from the deleted renderer (`git show 72899d6:docs/design/README.md`, "Implemented feature inventory"); layout and look come from [`wisteria-elements.html`](wisteria-elements.html). Nothing here adds an Engine capability.

## Overview

```text
App
├─ AppShell ─────────────── EngineStatus · DesktopNavigation
│  └─ Sidebar ───────────── NewConversation · InboxLink · ConversationFilter
│                           ConversationList (Pinned / Recent / Archived) · SidebarFoot
├─ ConversationPage ─────── ConversationHeader · FindBar · Transcript · ActivityTrace
│                           ActionConfirmation · Composer
├─ InboxPage ────────────── InboxFeed · InboxDetail
│  ├─ TasksView ─────────── TaskList · TaskDetail · NewTask · TaskConfirmationRecovery
│  └─ RoutinesView ──────── RoutineList · RoutineDetail · ProposalReview · RoutineEditor
│                           RevisionConflict · RunReceipt · RunNowRecovery
├─ ActionDestination
├─ MemoriesPage ─────────── AutomaticMemorySwitch · MemoryList · MemoryDetail · MemoryEditor
└─ SettingsPage ─────────── SkillsSection · WebAccessSection · McpSection · BackgroundSection · AboutSection

Shared: WorkRow · Confirmation · TraceRow · Inspector · ResultReader · FindBar · RecoveryPanel
        AllowanceFields · CapabilityPicker · Pager · StateNotice
```

## Shared components

Built first; every page composes them. One generic, schema-driven shape per job: no per-action-type cards, no message action rows.

| Node | Does | Reference | Uses |
| --- | --- | --- | --- |
| `StateNotice` | Loading, empty, failed, disconnected and unknown-outcome states, with an optional Retry | prompt-kit System message, shadcn Alert, Skeleton | — |
| `WorkRow` | One row for Inbox, tasks, routines, memories and settings: icon, title, quiet line, meta, unread dot; opens in place | shadcn Item, Collapsible | — |
| `Confirmation` | One card for every restricted action: source chip, title, summary, effects (`+ ~ −`), terms, expiry, answers; reversible = click/⌘↵, irreversible = hold | AI Elements Confirmation | `StateNotice` |
| `TraceRow` | One line of agent work: icon, tense-aware title, description, expandable body | AI Elements Chain of Thought / Tool, prompt-kit Text shimmer | — |
| `Inspector` | Bounded, selectable, inert text: skill instructions, memory sources, MCP schemas, saved plans | shadcn Scroll area | `StateNotice` |
| `FindBar` | Literal find with match count, next/previous, IME-safe input; restores query per reader | shadcn Input group | — |
| `ResultReader` | A committed task report at the reading size, with provenance, recorded Action links and Find | AI Elements Message (response), Inline citation | `FindBar`, `Inspector` |
| `RecoveryPanel` | "Saved fact beside retained intent": shows the Engine's fact and the kept request apart, with the explicit next step (retry, acknowledge, release) | shadcn Alert, Button | `StateNotice` |
| `AllowanceFields` | Raw allowance inputs (limits, budgets) with range, help and error text | shadcn Field, Input | — |
| `CapabilityPicker` | Choose the skills and tools a task or routine may use; shows unavailable or replaced saved choices | shadcn Checkbox, Item | `StateNotice` |
| `Pager` | Explicit previous / next for paged Engine lists | shadcn Pagination | — |

## App shell

| Node | Does | Bridge | Reference | Uses |
| --- | --- | --- | --- | --- |
| `AppShell` | Window layout: inset sidebar + main area, 54px top bar; routes between pages | — | shadcn Sidebar (inset), react-resizable-panels | `Sidebar`, pages |
| `EngineStatus` | Engine reachable / provider configured; disconnects make every page read-only | `getHealth` | prompt-kit System message | `StateNotice` |
| `DesktopNavigation` | Opens the target when a tray or OS notification is clicked | `desktopStatus` (`navigation`) | — | — |
| `Sidebar` | Wordmark, actions, conversation groups, foot links | — | shadcn Sidebar | children below |
| `NewConversation` | Creates and selects a conversation; clears the filter | `createConversation`, `selectConversation` | shadcn Sidebar menu button | — |
| `InboxLink` | Opens Inbox; shows the unread count | `proactive.inboxFiltered` | shadcn Sidebar menu badge | — |
| `ConversationFilter` | Literal title filter, clear, "selected chat is outside the filter" note | — | shadcn Input | — |
| `ConversationList` | Pinned, Recent and Archived groups; selection | `listConversations`, `selectConversation` | shadcn Sidebar group | `ConversationRow`, `PinnedGroup` |
| `PinnedGroup` | Pin order by drag or keyboard, cancellation, capacity and unknown-change retry | `pins.read`, `pins.set`, `pins.reorder` | dnd-kit Sortable | `ConversationRow` |
| `ConversationRow` | Title, archived state, pin toggle in a hover menu | `pins.set` | shadcn Sidebar menu item, Dropdown menu | — |
| `SidebarFoot` | Memories and Settings links | — | shadcn Sidebar footer | — |

## Conversation page

| Node | Does | Bridge | Reference | Uses |
| --- | --- | --- | --- | --- |
| `ConversationHeader` | Title, inline rename, archive/restore, pin, Find launcher, Info | `updateConversation`, `pins.set` | shadcn Button, Tooltip | `ConversationInfo` |
| `ConversationInfo` | Conversation ID, local storage and provider-transmission disclosure | — | shadcn Popover | — |
| `Transcript` | Committed history; pending and failed turns; scroll anchoring and Latest; per-chat reading position | `getConversation` (polling) | AI Elements Conversation + Message, prompt-kit Scroll button | `Message`, `FindBar`, `StateNotice` |
| `Message` | One turn, user or Wivyn, plain selectable text at one reading size, told apart by colour | — | AI Elements Message | — |
| `ResultReference` | A task result brought into the chat as context for a follow-up (still needs Send) | `proactive.reference` | AI Elements Inline citation | `WorkRow` |
| `ActivityTrace` | Live work: provisional text, tool observations and errors, reconnect; never a second final answer | `capabilities.attach` / `poll` / `detach`, `execution.attachTask` | AI Elements Chain of Thought, Tool, Task | `TraceRow` |
| `ActionConfirmation` | File Actions for this chat: preview, approve, deny, resume; expired, changed-target and unknown outcomes | `capabilities.actions`, `decide`, `resume` | — | `Confirmation` |
| `Composer` | Draft, 4,000 chars, Enter / Shift+Enter, IME composition guard, send ↔ checking; unknown admission keeps draft and ID for same-ID retry | `submitMessage` | AI Elements Prompt Input, Cult UI send/stop | `StateNotice` |

## Inbox page

The demo's Inbox with filters All / Needs you / Results / Routines, plus Tasks and Routines as sub-views of the same page (they were tabs of the old "Routines & inbox" panel).

| Node | Does | Bridge | Reference | Uses |
| --- | --- | --- | --- | --- |
| `InboxFeed` | Grouped feed (Needs you, Now, Today, Earlier), filters, unread/hidden pages, counts | `proactive.inboxFiltered` | shadcn Toggle group | `WorkRow`, `Pager` |
| `InboxDetail` | Opens a row in place; mark read or hidden; jumps to its task, routine proposal or Action | `proactive.inboxItem`, `decideInbox`, `result` | — | `ResultReader`, `ProposalReview`, `TaskDetail` |
| `TaskList` | Paged tasks, archived toggle, status counters | `proactive.tasks`, `archive` | — | `WorkRow`, `Pager` |
| `TaskDetail` | Exact instructions, status, cancel, close attention (with refusal and reconcile), live activity, result, new attempt | `proactive.task`, `closeAttention`, `result`, `execution.tasks.cancel` | AI Elements Task | `ActivityTrace`, `ResultReader`, `Inspector` |
| `NewTask` | Instructions, capability choices, allowances; frozen review, then admission | `proactive.capabilities`, `proactive.admit` | — | `CapabilityPicker`, `AllowanceFields`, `Confirmation` |
| `TaskConfirmationRecovery` | Retained confirmations after a lost reply: compare, admitted / absent / unavailable, acknowledge, retry, release | `proactive.confirmations.*` | — | `RecoveryPanel`, `Confirmation` |
| `RoutineList` | Paged routines, active-only filter; pause, resume, end, run now | `proactive.routinesFiltered`, `pause`, `resume`, `end` | — | `WorkRow`, `Pager` |
| `RoutineDetail` | Saved plan and its occurrence pages; open a run's task | `proactive.routine`, `occurrences` | — | `Inspector`, `WorkRow` |
| `ProposalReview` | Pending routine proposals: exact preview, confirm, refuse, expiry; expired → prepare a fresh review | `proactive.pendingProposals`, `proposal`, `confirm` | — | `Confirmation` |
| `RoutineEditor` | Title, instructions, once/daily/weekly schedule with zone and weekdays, allowances, capability repair | `proactive.propose`, `capabilities` | shadcn Field, Native select | `AllowanceFields`, `CapabilityPicker` |
| `RevisionConflict` | Newer saved plan found: inspect it, cancel, or prepare retained edits against it | `proactive.routine` | — | `RecoveryPanel`, `Inspector` |
| `RunReceipt` | Run-now acknowledgement: reserved ≠ task succeeded; refresh, unknown, open saved task | `proactive.runNow`, `occurrence`, `runNowRequests.legacyAck` | — | `RecoveryPanel` |
| `RunNowRecovery` | Retained run-now requests: compare, accepted receipt / absent, acknowledge, retry, release | `proactive.runNowRequests.*` | — | `RecoveryPanel` |

## Action destination

| Node | Does | Bridge | Reference | Uses |
| --- | --- | --- | --- | --- |
| `ActionDestination` | Opens the exact Action behind an Inbox item or result link; unavailable / disconnected preview, Refresh, Back | `capabilities.actions`, `decide`, `resume` | — | `Confirmation`, `StateNotice` |

## Memories page

| Node | Does | Bridge | Reference | Uses |
| --- | --- | --- | --- | --- |
| `AutomaticMemorySwitch` | "Remember on its own" | `automaticMemory.status`, `setEnabled` | shadcn Switch | — |
| `MemoryList` | Categories, filter, search, paging, empty; ivory = you wrote it, pale = Wivyn learned it | `memory.list`, `search` | — | `WorkRow`, `Pager` |
| `MemoryDetail` | In-place detail: authority, source evidence, scope, revision | `memory.get` | — | `Inspector` |
| `MemoryEditor` | Create, edit, conflict on stale revision | `memory.create`, `update` | shadcn Field, Textarea | `StateNotice` |
| `ForgetMemory` | Two-step delete | `memory.remove` | — | `Confirmation` |

## Settings page

| Node | Does | Bridge | Reference | Uses |
| --- | --- | --- | --- | --- |
| `SkillsSection` | Installed skills (start disabled), enable/disable, replacement and source warnings, read instructions | `capabilities.skills`, `setSkill`, `readSkill` | shadcn Switch | `WorkRow`, `Inspector` |
| `WebAccessSection` | Web opt-in, revoke, restart-required, privacy disclosure | `execution.webStatus`, `setWeb`, `revokeWeb` | shadcn Switch | `WorkRow` |
| `McpSection` | Servers: trust, connect/disconnect, errors; tools: schema, consent, changed identity, revoke | `execution.mcp.*` | — | `WorkRow`, `Inspector`, `Confirmation` |
| `BackgroundSection` | Resident (tray) and notification opt-ins with the real platform state (unsupported, denied) | `proactive.resident`, `setResident`, `desktopStatus` | shadcn Switch | `WorkRow` |
| `AboutSection` | Engine and provider health, local data disclosure | `getHealth` | — | `StateNotice` |

## Bridge coverage

Every `window.wivyn` method has an owner above, except these, which the old renderer never called:

| Method | Note |
| --- | --- |
| `proactive.inbox`, `proactive.routines` | Unfiltered pages; superseded by `inboxFiltered` / `routinesFiltered`. Leave unused. |
| `execution.tasks.create`, `list`, `get` | Conversation-scoped task path. Old UI created tasks through `proactive.admit`. Leave unused unless the owner wants "start a task from this chat". |
| `execution.revokeWeb` | Old UI turned Web off with `setWeb(false)`. Use `revokeWeb` in `WebAccessSection`. |

## Behaviour that must survive

From [DESIGN-PREVIEW](../DESIGN-PREVIEW.md#preserved-interaction-and-truth) and the old inventory; each belongs to the node named.

- `Composer`: IME / keyCode 229 guard; unknown admission keeps the draft and its ID; pending ≠ answered, failed = nothing saved.
- `Transcript`: polling never jumps the view; follow only near the bottom; reading position survives per chat.
- `ConversationInfo`: real conversation ID; local storage plus possible transmission to the provider; no offline or encryption promise.
- `RunReceipt`, `RunNowRecovery`, `TaskConfirmationRecovery`: reservation, scheduling, task completion and custody cleanup are separate truths with separate copy; a read never adopts or retries anything.
- `Confirmation`: every restricted action goes through it, with the exact original operation; retries reuse the same identity.
- Controls keep stable accessible names for the desktop smoke suite.

## Build order

Blocking flows downward; nodes on one line can be built in parallel.

1. **M1 primitives:** `StateNotice`, `WorkRow`, `TraceRow`, `Inspector`, `FindBar`
2. **M1 shell:** `AppShell`, `EngineStatus`, `Sidebar` → `ConversationList`, `PinnedGroup`, `NewConversation`, `ConversationFilter`
3. **M1 conversation:** `Transcript` + `Message`, `Composer`, `ConversationHeader` + `ConversationInfo`
4. **M1 work:** `Confirmation` → `ActivityTrace`, `ActionConfirmation`
5. **M2 results:** `ResultReader`, `RecoveryPanel`, `Pager` → `InboxFeed`, `InboxDetail`, `ResultReference`, `ActionDestination`, `DesktopNavigation`
6. **M2 tasks:** `AllowanceFields`, `CapabilityPicker` → `TaskList`, `TaskDetail`, `NewTask`, `TaskConfirmationRecovery`
7. **M2 routines:** `RoutineList`, `RoutineDetail`, `ProposalReview`, `RoutineEditor`, `RevisionConflict`, `RunReceipt`, `RunNowRecovery`
8. **M2 memories and settings** (independent of 5–7): Memories page, Settings page

## Open questions for the owner

1. **Navigation.** The old app had three panels ("Routines & inbox", "Skills & actions", Memories). This tree follows the demo: Inbox in the sidebar (Tasks and Routines inside it), Memories and Settings at the foot, Skills / Web / MCP / Background under Settings. OK?
2. **Actions.** The old app listed a chat's file Actions on the "Skills & actions" panel. This tree shows them inline in the conversation as `ActionConfirmation`, next to the work that asked for them. OK?
3. **`execution.tasks.create`.** Leave it unused, or add "start a task from this chat" to the Composer?
