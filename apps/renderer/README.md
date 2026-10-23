# Wivyn desktop renderer

The React and strict-TypeScript UI inside the Electron window (`wivyn://app`). It talks to the Engine only through the narrow preload bridge `window.wivyn`, validates every reply with `@wivyn/contracts`, and renders model text as text. It never imports the Engine, Pi Durable or SQLite.

## Layout

| Path | Role |
| --- | --- |
| `src/main.tsx` | App composition: selection, panels, the conversation view |
| `src/useConversation.ts` | Polling, drafts per conversation, the admission journal and its retries |
| `src/shell/` | Sidebar, conversation header and composer |
| `src/Transcript.tsx` | Messages, Find, follow-to-bottom scrolling |
| `src/features/*` | Routines, Inbox, tasks, file actions, MCP, activity: view plus controller per feature |
| `src/memory/` | Memories page and its view model |
| `src/components/ui`, `src/components/ai-elements` | Generated shadcn/ui (Nova) and AI Elements source; edit in place |
| `src/components/feature-page.tsx` | Shared page skeleton: header, tabs, row groups, time |
| `src/theme.css`, `src/features.css` | Tokens and state variants; zero-specificity typography for raw domain markup |
| `preview/` | Development-only browser preview with contract-validated sample data |

Controllers and view models (`*-controller.ts`, `view-model.ts`, `*-recovery.ts`) own state and every IPC call. Views only render and forward callbacks.

## Rules

- Style with tokens and utility classes. Change a library component by editing its generated source, never with a descendant override. See the [redesign baseline](../../docs/design/README.md#renderer-rebuild-2026-10).
- Keep accessible names stable; the [desktop smoke suite](../../docs/E2E.md) finds elements by role and name.
- Keyboard input stays composition-safe: Enter never submits while an IME is composing (including `keyCode` 229).
- An uncertain send keeps the original request identity and draft until the Engine snapshot confirms it, then retries with the same ID. It never resends silently under a new one.
- UI chrome is English. Only agent replies and user content are in other languages.

## Commands

```bash
pnpm --filter @wivyn/renderer exec vite                      # then open /preview/index.html
pnpm --filter @wivyn/renderer exec tsx --conditions=development preview/check-mocks.ts
pnpm build && pnpm dev:desktop                                # real app (owner only on macOS)
pnpm e2e:isolated                                             # smoke suite in Docker
```
