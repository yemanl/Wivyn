# Wivyn Electron host

Main owns the window, the private Heartwood worker and the one channel between them. It never reads the database, never holds provider keys and keeps no feature state.

Run `pnpm dev:desktop` from the repository root. Closing the window, app Quit and SIGINT/SIGTERM/SIGHUP all run one graceful quit: Main asks Heartwood to close (which finishes running calls and releases the data lock), then exits.

## Process and window

- `src/main.ts` forks `apps/heartwood/dist/desktop.js` as an Electron utility process and talks to it over the private parent port.
- Provider settings (`WIVYN_MODEL_*`, `WIVYN_WEB_*`, `*API_KEY`) are forwarded only to the worker and deleted from Main's own environment.
- The renderer is served from `wivyn://app/` with a strict CSP. It runs sandboxed with context isolation and no Node; permissions, downloads, new windows, webviews and navigation are denied.
- WIVYN-47 window geometry: a centred 1440×900 default fitted to the primary work area, saved atomically (mode 0600) in `desktop-window-state.json` and refitted on relaunch and display changes.

## The channel

`src/preload.ts` exposes only `window.wivyn.call(vine, method, input)` and `window.wivyn.on(listener)` ([ADR-0017](../../docs/DECISIONS/0017-trellis.md)). `src/channel.ts` is Main's half: it accepts a call only from the main frame of the one app window at `wivyn://app/index.html`, checks the envelope (three arguments, well-formed names, at most 262,144 input bytes), and forwards it to Heartwood with a correlation UUID, a 30 s timeout and at most 64 in flight. It knows no Vine's schema; Heartwood validates each method's input. A malformed or oversized message from Heartwood fails every waiting call. Heartwood's events go to the window as `wivyn:event`.

Main serves one Vine itself, `desktop`, for what needs Electron: `chooseDirectory` (the system directory picker) and `openLink` (http(s)/mailto in the browser, existing files in a text editor, relative paths against the given project directory). See [contracts](../../docs/CONTRACTS.md#the-channel-adr-0017-wivyn-77).

## Testing

`src/channel.test.ts` covers the envelope checks, the desktop Vine, worker failures, timeouts and close. On macOS, Coding Agents run `pnpm e2e:isolated` (OrbStack Docker + Linux/Xvfb); native E2E is guarded. See [isolated testing](../../docs/E2E.md).
