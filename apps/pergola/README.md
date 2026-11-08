# Wivyn desktop renderer

WIVYN-43 shows durable per-turn observed Git project deltas, including shell and Vine mutations. Non-Git conversations retain known-write intent across cancellation and recovery. File rows open historical diffs with explicit scope and skipped coverage. See [contract](../../docs/CONTRACTS.md#per-turn-file-changes-wivyn-43).

The model form displays the effective source and supports draft-only model discovery and connection tests. Manual entry stays available. Edits and unmount discard pending discovery and connection-test results. Completed saves still update the Settings snapshot after switching tabs. See [configuration](../../docs/FILE-CONFIGURATION.md).

New project conversations and the Composer project chip choose directories through Main's native picker. A conversation's tab tooltip shows the saved project path and current Git branch. Live unpinned conversations group by project path with its basename as label; unbound conversations appear under 日常. Removing a project through Composer restores the default home cwd. Project selection and removal stay disabled while a turn or unresolved send is outstanding. Archives are viewed and restored from Settings. See [conversation projects](../../docs/CONTRACTS.md#conversation-projects-wivyn-26-and-wivyn-41).

Settings replaces both navigation and content with vertical 模型, Vines, Graft, 归档, and 关于 sections. 返回 Wivyn restores the previous working page. A stable hidden host retains form drafts and in-flight saves, while hidden model probes are invalidated. Successful saves clear the Key field. Vines displays actual extension/plugin status; Graft lists current files and reads instructions on demand. Archives retain their original project and pin identity when restored. No trust, grant, revoke or fingerprint controls mount in v2. See [configuration](../../docs/FILE-CONFIGURATION.md).

The React UI inside the Electron window (`wivyn://app`), rewritten from scratch in the Linear project [Frontend v2](https://linear.app/yeman/project/frontend-v2-ab0690c314a4). Why and how: [ADR-0011](../../docs/DECISIONS/0011-frontend-v2.md).

It reaches the Vines only through the preload's `window.wivyn.call`/`on`. `src/lib/bridge.ts` turns a Vine's Accord contract into a typed client with `vineClient(contract)`, so every input is checked before it is sent and every reply before it is used, and reads its events with `listen(contract, event, listener)`, which passes on only payloads that match the event's schema. Each Vine's folder makes its own client in `client.ts`; `lib/bridge.ts` keeps only the clients the shell itself uses (`activity`, `conversations`, `desktop`, `models` and `pins`), so a new Vine never adds a line there. It never imports Electron, the Engine, Pi Durable or SQLite.

On the first successful conversation-list read, a window with no registered saved selection selects the newest active conversation through `conversations.select`, which Heartwood saves. Saved selections, including archived entries, remain selected. Empty or archived-only lists keep the empty state. Later polls do not repeat this startup choice, and explicit conversation actions cancel it while the first read is pending.

## Layout

| Path | Role |
| --- | --- |
| `src/main.tsx` | Mounts the app inside the providers |
| `src/app/` | App composition and app-wide providers (Motion, Tooltip, Sonner) |
| `src/app-shell/` | AppShell: title strip with sidebar toggle and conversation tabs, inset sidebar, Engine status, page switching (UI state and open tabs in Zustand) |
| `src/transcript/` | Saved and streaming messages, reasoning and tool items as Trace rows, the live activity rows, and per-conversation reading positions |
| `src/composer/` | Per-conversation drafts and their images (pasted, dropped or chosen, fitted to 2000 px and the model's size limit with a canvas, sent only to a model that sees images), project chip, persisted model selection, native context usage, safe send with IME guard and same-ID retry after a lost reply, and the menu over the input: what the Vines offer for `@` where a word starts or `/` at the start of the message, never opened by an input method still composing; arrow keys move, Enter or Tab chooses, Escape closes |
| `src/vines/` | Each Vine's part in the window, one folder per Vine with its client in `client.ts`, collected in `registry.ts`: tool views by tool name (`ask`: the "Wivyn 问你" card for `ask_owner`) Settings sections (`models` 模型, `appearance` 外观, `trellis` Vines, `mcp` MCP, `graft` Graft, `conversations` 归档, `about` 关于) pages in the sidebar (`hiraeth` 记忆: the memory files, edited in place, and search) and composer parts, pinned above the input (`todo`: Wivyn's task list; its `todo_write` calls are one row each) or in its footer (`plan`: the 先规划 switch; its `plan_ready` call is the plan card, whose 执行 turns planning off and sends 按计划执行 through the workspace's `send`). Suggestions fill the composer's menu: `tendril` offers the project's files for `@`, inserting `@path`; `graft` its Skills for `/`, inserting `/<name>`; `plan` (`/plan`), `rewind` (`/rewind`, which opens 回到这里之前 on the last message) and `conversations` (`/new`) share 命令. `task` shows each subagent as a card that reads its child conversation. Message actions sit under each of the owner's messages (`rewind`: 回到这里之前, a card with the preview and the choice of files, a new conversation or both). Panels open beside the conversation from the title bar, one at a time (`review`: 审阅, the project's changes staged and not, each opening to its trace diff, with stage, unstage, discard, a drafted or written commit message, commit and push; `processes`: 终端, the background processes and the chosen one's output as it grows, each stoppable). A tool view is a card of its own (`Call`) or a trace row in the Vine's words (`row`): `processes` reads each `process_*` call as 已在后台运行 `pnpm dev` · 运行中, opening to what it read and 在终端中查看, which opens the panel through the workspace's `openPanel` |
| `src/settings/` | The Settings page, which shows the registered sections, and the rows and dots they share |
| `src/trace/` | TraceRow, the one line for every step of work; tool calls with a body per content kind (terminal, diff, file, search, text, json), long bodies clamped to 24 lines, and the folded reasoning line |
| `src/markdown/` | Markdown (Streamdown), its links and clickable file paths (opened by Main through `openLink`), and the shared shiki highlighter and CodeView |
| `src/dango/` | 小藤团子, the mascot that leads each of Wivyn's turns (eight moods, two sizes), the bud progress glyph, and the one shared animation clock ([BRAND](../../docs/BRAND.md#小藤团子-and-the-runtime-wivyn-48-owner-approved-2026-10-25)) |
| `src/backdrop/` | 月下紫藤 by day: the photo-ASCII wisteria covering the conversation area, painted onto canvas once per settled size, with its slow purple light and a still pool of light; the glyph data loads on demand |
| `src/lib/bridge.ts` | The `window.wivyn` accessor, the only place that touches the bridge global; `vineClient` and `listen` for any Vine's contract, and the shell's own clients |
| `src/lib/use-bridge-read.ts` | Reads Engine data through the bridge; loading, ready and failed states |
| `src/components/ui/` | shadcn/ui and registry components, copied in and edited to the brand |
| `src/theme.css` | The one theme file: brand tokens as shadcn theme variables |
| `stack.json` | The allowed packages, one library per job |
| `preview/` | Development-only browser preview with contract-validated sample data: the shell's stand-ins in `mock-bridge.ts`, each other Vine's in `vines/<name>.ts` |

New code goes under a folder named for the product component it builds, following the [product component tree](../../docs/design/component-tree.md).

The transcript reads saved messages through `getConversation`. It distinguishes an unresolved local submission from a saved request waiting for an answer. Everything Wivyn produces comes from the snapshot: Wivyn's answers render as Markdown, a live answer streams in place and its saved version replaces it at the same seq; reasoning and tool items, live ones included, are Trace rows. While Wivyn works the snapshot is read every 250 ms, otherwise every 2 s. The activity stream contributes only queued, retrying and reconnecting rows, without duplicating answers or tool steps.

One Conversation scroll context controls bottom following and **回到最新**. In-memory bookmarks preserve the reading position across conversation and page switches. Refresh failures retain the last accepted messages. There is no conversation Find.

## Rules

- **One library per job.** Every package must belong to a job in `stack.json`; `scripts/renderer-stack.test.mjs` fails otherwise, and also when a version is not an exact pin or the production graph holds two versions of one package. A new package or job needs the owner's approval and a row in the [design stack table](../../docs/design/README.md#stack-one-library-per-job).
- **Import on demand, then own it.** Add a component only when a screen needs it, through the shadcn CLI, so its source lands in `src/components/ui/`. Make it fit the brand by editing that source and the tokens. Never restyle a component from outside with a descendant selector or an override stylesheet.
- **Record where it came from.** Each imported component gets a row in [Component sources](#component-sources).
- **Lean and readable.** Small files, plain names, no speculative abstraction. Comments say why, and name invariants such as IME safety or retry identity.
- **Tests only where they protect something real:** an IPC boundary, retry identity, a safety rule or a core journey. No tests that restate markup or copy ([ADR-0010](../../docs/DECISIONS/0010-lean-verification.md)).
- UI text is Simplified Chinese, except technical terms (MCP, Skill, Agent, model names); light theme and desktop sizes only.

## Adding a component

```bash
cd apps/pergola
pnpm dlx shadcn@4.21.4 add button            # base component (Nova)
pnpm dlx shadcn@4.21.4 add @ai-elements/message   # registry component
```

Then check what it pulled in against `stack.json`, edit the source to the brand, add its row below, and run `pnpm test`.

## Component sources

| Component | Source | Changed for Wivyn |
| --- | --- | --- |
| Sidebar, Button, Separator, Skeleton, Tooltip | shadcn/ui radix-nova (`shadcn add sidebar`) | Sidebar: no mobile sheet, no `md:` breakpoints (desktop only), no cookie (the caller owns the open state), Chinese labels; sits under a 44px title strip; Linear-style peek while hidden (hover the trigger or the left edge) |
| Collapsible | shadcn/ui radix-nova (`shadcn add collapsible`) | none |
| Popover | shadcn/ui radix-nova (`shadcn add popover`) | 20px corners, white surface, the pop shadow; holds the context grid (WIVYN-48) |
| Dropdown menu | shadcn/ui radix-nova (`shadcn add dropdown-menu`) | none |
| Conversation | AI Elements `conversation`, imported through shadcn with a minimal local registry | Shared `use-stick-to-bottom` context, accessible reading region, Chinese scroll button, brand tokens; download and export removed |
| Message | AI Elements `message`, imported through shadcn with a minimal local registry | Only the owner's message is a bubble (right); Wivyn's words are plain selectable Markdown led by the dango (WIVYN-48); shared 15px reading size, no action row |
| Input group, Input, Textarea | shadcn/ui radix-nova (`shadcn add input-group`) | Input group greys out only when its input is disabled, not when a button in it is |
| Prompt input | AI Elements `prompt-input`, copied by hand from the registry source and trimmed | Only form, textarea, footer and submit; the IME guard also checks keyCode 229; no attachments, model select, command menu or stop (WIVYN-17); 24px card with a soft shadow, the bud as its busy mark (WIVYN-48) |
| Alert | shadcn/ui radix-nova (`shadcn add alert`) | none |
| Confirmation | AI Elements `confirmation`, copied by hand from the registry source and trimmed | Follows Wivyn's confirmation status instead of the AI SDK tool state (no `ai` dependency); `group` role instead of `alert`; accepted/rejected parts replaced by the card's status line |
| Switch | shadcn/ui radix-nova (`shadcn add switch`) | none |
| Select, Checkbox | shadcn/ui radix-nova (`shadcn add select checkbox`) | Checkbox: `"use client"` removed |
| Trace row | AI Elements Trace pattern, hand-written on the existing Collapsible | Content-kind bodies instead of tool-specific ones; live titles shimmer (prompt-kit Text shimmer); a bud while a step works, ✓ or × once done; two or more tool calls in a row fold into one card that stays open while any works (WIVYN-48) |
| Markdown | `streamdown`, `pele` | Always streaming mode, so a saved answer keeps the live one's elements; code highlighting through our own shiki plugin (CSS-variables theme, JavaScript engine, no WASM); `mermaid` blocks rendered as themed inline SVG by `MermaidBlock` (`pele`, links and images off, inline styles moved to CSSOM for CSP); only the code copy control; Chinese labels; links and file-path code spans open through Main, never in the window; harden is left out so relative paths survive (raw HTML is still sanitised); headings render as quiet 13px section labels at every level (WIVYN-48, WIVYN-55) |

## Commands

```bash
pnpm --filter @wivyn/pergola exec vite      # then open /preview/index.html (?agent=not_configured etc.)
pnpm dev:desktop                             # builds, then opens the real Electron window (owner only on macOS)
```

The preview accepts `?transcript=ask` (Wivyn waits on an ask card; answering finishes the turn), `?engine=down`, `?agent=not_configured`, `?conversations=0`, and `?pins=lose`. Unmocked bridge methods reject.

`/preview/specimen.html` is the v2 component specimen (WIVYN-37): the whole window, then every component and its states — Message, Markdown and code, streaming text, Trace rows of each content kind, reasoning, the Composer additions, the ask card and the sidebar grouped by project. Transcript items and conversations are parsed by their Accord schemas; project directory and branch use the conversation metadata contract; models and context usage remain draft shapes; the ask card uses Accord's `Ask`.

Every sent message streams a Markdown answer for four seconds, then reads back saved; stopping keeps what streamed as a partial. Send scenarios use `?send=lose` (the first reply is lost before the message is saved, so the composer offers 原样重试) or `?send=offline` (refused, as without a model). `?send=stall` keeps every sent message generating for eight seconds with a committed partial: the composer's send button crossfades into 停止, stopping settles the turn as cancelled and keeps the partial, and waiting settles it answered.

Transcript scenarios use `?transcript=work` (a finished turn with every content kind and a long log, then a command whose output grows for six reads), `long`, `history` (more than one page, to try 显示更早的内容), `delayed`, `updates`, `states`, `refresh-error`, `error`, or `empty`. Activity scenarios use `?activity=live`, `reconnect`, or `windowed` and can be combined with a transcript scenario. All content is synthetic. These fixtures exercise reading positions, live growth, saved pending and failed answers, and reconnects without calling a provider. The preview serves every built-in Vine with `implement(contract, handlers)` in the page, so its inputs and replies are validated exactly as on the desktop. `preview/mock-bridge.ts` answers the shell's own Vines (activity, conversations, desktop, models, pins); every other Vine answers from its own `preview/vines/<name>.ts`, which default-exports its stand-in and is found by name, and what the stand-ins share (the query, the conversations, the selected one, events and the transcript scenarios) is in `preview/state.ts`.
