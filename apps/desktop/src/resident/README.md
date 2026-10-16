# Desktop resident and notification adapters (#66)

[index.ts](index.ts) exports createResidentController and createNotificationAdapter.
Construction is explicit; import has no Electron side effects. All OS calls are
injected. No Engine launch, database, scheduler, daemon or auto-start code exists.
Production Main/preload changes belong to D #67.

## Controller host binding

D provides ResidentHost over its existing Electron app/BrowserWindow/powerMonitor:

| Port | Electron integration |
| --- | --- |
| onClose | Each current BrowserWindow close event, including recreated windows; unsubscribe removes the forwarded listener |
| onBeforeQuit | app before-quit; prevent first quit until shutdownEngine completes |
| onActivate | app activate and second-instance activation after existing single-instance validation |
| onSuspend/onResume | powerMonitor suspend/resume; sends Engine seal/wake hints only |
| onShutdown | powerMonitor shutdown where supported; preventing shutdown is best effort |
| showWindow | Show/focus existing window or recreate BrowserWindow + renderer only; never fork Engine |
| hideWindow | Hide current window; retention requires a working tray |
| createTray | Discoverable Open Wivyn/Quit actions; return disposable handle or null; runtime loss calls unavailable |
| shutdownEngine | Seal wakes/admissions, stop A coordinator, join operations/MCP/Harness, release lock, then resolve |
| quitApp | app.quit after successful Engine shutdown; controller listeners already removed |
| status | Forward truthful availability/degradation to controlled UI through D's private channel |

Subscribe once per controller lifetime. Main owns window replacement/event
forwarding, window-all-closed routing and existing Engine lock/single-instance
policy. Do not retain an unconditional old window-all-closed => app.quit handler
when resident is effective. Close hides the current window; destroyed/crashed
renderers can be recreated by showWindow. Default OFF requests full shutdown.
Explicit ON plus successful tray permits hiding. Missing/throwing/lost tray shows
the window; subsequent close quits, preventing inaccessible background operation.
Stored enabled intent and actual availability are separate; show actual availability.
Repeated apply does not duplicate trays/listeners. Disabling resident shows window.

Phases are running/sleeping/quitting/stopped. Sleep seals Engine dispatch through
the host; resume sends one reconciliation hint; shutdown/full Quit seals lifecycle.
No dates are calculated and no work is executed during sleep. Quit coalesces
callers, waits for shutdownEngine, cleans listeners/tray and calls quitApp. The
close handler does not intercept quitting/stopped windows. before-quit is prevented
while Engine is closing so locks are not released early. Shutdown failure is
visible, does not call quitApp and can be retried by explicit Quit. OS power loss
and shutdown deadlines can interrupt this protocol; no durability/wake guarantee.
Dispose is idempotent and is NOT a substitute for Engine shutdown.

## Notifications

NotificationPorts.create wraps Electron's Notification constructor with fixed
title/body options only. capability combines isSupported() with permission
information actually exposed by the platform; constructor availability is not a
permission grant. Unsupported/denied/failed states are visible through status.
setEnabled defaults false and is independently explicit.

resolve(itemId) asks private Engine/destination flows for a currently authorized
InboxItem; missing/expired/unauthorized destinations return null. navigate only
opens the application/destination. No approve, resume, file-write or read-mutation
port exists. Async click results are ignored after opt-out/dispose; duplicate clicks
resolve once. OS closing a clicked notification does not cancel accepted navigation.
Up to 32 active handles are retained; replacement, failure, close, opt-out and
dispose remove listeners.

notify returning sent means show() was accepted locally. Later OS failure reports
a live degradation, not a durable delivery/read receipt. Engine owns attempt claims;
Main must not automatically retry after restart.

Tests simulate host/OS adapters. They prove callback ordering/resource cleanup,
not actual macOS trays, permission prompts, OS delivery or sleep/shutdown behavior.
See [evidence](../../../../docs/evidence/p1-006c/README.md).


## D concrete host (#67)

`../main.ts` now binds every host port above to the existing app/window factory, Tray, powerMonitor and single worker. Window recreation forwards new close events to the same controller; single-instance activation never forks a worker. Separate validated Main-only lifecycle messages seal/resume the Engine; desired settings and fixed generic notification requests use bounded host-call IDs. Tray bounds are checked for invalid/lost integration and degrade to visible-window/close-to-Quit behavior.

The actual Electron resident journey uses a clearly named E2E-only simulated tray while keeping real Engine/SQLite/task/Inbox/window destruction. Production removes that selector. Controller/notification simulations remain unit tests; native macOS tray, permission, OS delivery and power events are not certified. [Evidence](../../../../docs/evidence/p1-006d/README.md).
