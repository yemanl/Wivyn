# Wivyn Electron host

Main owns the window, the private Heartwood worker and the IPC boundary. It never reads the database and never holds provider keys.

Run `pnpm dev:desktop` from the repository root. Closing the window, app Quit and SIGINT/SIGTERM/SIGHUP all run one graceful quit: Main drains its queues, asks Heartwood to close (which releases the data lock), then exits.

## Process and window

- `src/main.ts` forks `apps/heartwood/dist/desktop.js` as an Electron utility process and talks to it over the private parent port. Requests carry correlation UUIDs, have 5 s timeouts (15 s for model probes and close) and at most 64 in flight. A reply that fails its Accord schema or byte bound rejects every outstanding request.
- Provider settings (`WIVYN_MODEL_*`, `WIVYN_WEB_*`, `*API_KEY`) are forwarded only to the worker and deleted from Main's own environment.
- The renderer is served from `wivyn://app/` with a strict CSP. It runs sandboxed with context isolation and no Node; permissions, downloads, new windows, webviews and navigation are denied.
- WIVYN-47 window geometry: a centred 1440×900 default fitted to the primary work area, saved atomically (mode 0600) in `desktop-window-state.json` and refitted on relaunch and display changes.

## Bridge

`src/preload.ts` exposes the typed `DesktopBridge` from `@wivyn/accord` as `window.wivyn`. Every handler in Main checks that the sender is the main frame of the one app window at `wivyn://app/index.html` and that the argument count is exact, then validates the payload with Accord before forwarding. Preload validates replies again.

| Bridge | Purpose |
| --- | --- |
| `getHealth`, `listConversations`, `selectConversation`, `createConversation`, `updateConversation`, `getConversation`, `submitMessage` | Conversations (v1/v2) |
| `chooseConversationProject` | Main-owned directory picker; the renderer can clear a project but never supply a path |
| `cancelTurn`, `answerAsk` | v15 turn cancel and v16 ask answers |
| `composer`, `settings` | v18 composer model, v17 settings and v19 model probes |
| `pins` | v8 conversation pins |
| `capabilities.attach/poll/detach` | v5 live activity stream |
| `openLink` | Opens http(s)/mailto in the browser and existing files in a text editor; relative paths resolve against the selected conversation's project |

## Main-owned files

- `desktop-pending.json` (version 2): a submission is saved here before it is forwarded and cleared only when the same request appears in a snapshot. Up to 64 unresolved conversations; corrupt or invalid journals fail closed for that launch without being rewritten.
- `desktop-selection.json`: the selected conversation UUID. Unreadable preferences warn and stay untouched.

Both are written atomically with mode 0600 in the Heartwood data directory (`app.getPath('userData')/engine-v2`, or `WIVYN_DATA_DIRECTORY`).

## Testing

On macOS, Coding Agents run `pnpm e2e:isolated` (OrbStack Docker + Linux/Xvfb); native E2E is guarded. See [isolated testing](../../docs/E2E.md).
