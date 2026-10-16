import { ResidentSettingsSchema, type ResidentSettings } from '@wivyn/contracts';

type Event = { preventDefault(): void };
export type ResidentStatus = {
  enabled: boolean; phase: 'running' | 'sleeping' | 'quitting' | 'stopped';
  availability: 'disabled' | 'tray' | 'unavailable'; error: 'tray_unavailable' | 'shutdown_failed' | null;
};
export type ResidentHost = {
  onClose(listener: (event: Event) => void): () => void;
  onBeforeQuit(listener: (event: Event) => void): () => void;
  onActivate(listener: () => void): () => void;
  onSuspend(listener: () => void): () => void;
  onResume(listener: () => void): () => void;
  onShutdown(listener: (event: Event) => void): () => void;
  /** Recreate only the BrowserWindow/Renderer; this port must never fork an Engine. */
  showWindow(): void;
  hideWindow(): void;
  quitApp(): void;
  createTray(actions: { open(): void; quit(): void; unavailable(): void }): { dispose(): void } | null;
  status(value: ResidentStatus): void;
  /** Seal admissions/wakes, stop coordinator, join workers/MCP/Harness, release lock, in that order. */
  shutdownEngine(): Promise<void>;
  suspendEngine(): void;
  wakeEngine(): void;
};
/** No Electron import, process launch, timer or listeners until explicitly constructed. */
export function createResidentController(host: ResidentHost) {
  let settings: ResidentSettings = { enabled: false, notifications: false };
  let phase: ResidentStatus['phase'] = 'running';
  let tray: ReturnType<ResidentHost['createTray']> = null;
  let error: ResidentStatus['error'] = null;
  let disposed = false;
  let shutdown: Promise<void> | null = null;
  const status = (): ResidentStatus => ({ enabled: settings.enabled, phase, availability: !settings.enabled ? 'disabled' : tray ? 'tray' : 'unavailable', error });
  const publish = () => host.status(status());
  const open = () => { if (!disposed && (phase === 'running' || phase === 'sleeping')) host.showWindow(); };
  const dropTray = () => { const previous = tray; tray = null; previous?.dispose(); };
  const dispose = () => { if (disposed) return; disposed = true; for (const off of listeners) off(); dropTray(); };
  const quit = (): Promise<void> => {
    if (shutdown) return shutdown;
    phase = 'quitting'; error = null; publish();
    shutdown = Promise.resolve().then(() => host.shutdownEngine()).then(() => {
      phase = 'stopped'; publish(); dispose(); host.quitApp();
    }).catch(() => { error = 'shutdown_failed'; publish(); shutdown = null; throw new Error('shutdown_failed'); });
    return shutdown;
  };
  const requestQuit = () => { void quit().catch(() => { host.showWindow(); }); };
  const listeners = [
    host.onClose(event => {
      if (phase === 'quitting' || phase === 'stopped' || disposed) return;
      event.preventDefault();
      if (settings.enabled && tray) host.hideWindow(); else requestQuit();
    }),
    host.onBeforeQuit(event => {
      if (phase === 'stopped' || disposed) return;
      event.preventDefault(); requestQuit();
    }),
    host.onActivate(open),
    host.onSuspend(() => { if (phase !== 'running' || disposed) return; phase = 'sleeping'; host.suspendEngine(); publish(); }),
    host.onResume(() => { if (phase !== 'sleeping' || disposed) return; phase = 'running'; host.wakeEngine(); publish(); }),
    host.onShutdown(event => { if (phase === 'stopped' || disposed) return; event.preventDefault(); requestQuit(); }),
  ];
  publish();
  return {
    async apply(input: ResidentSettings) {
      const parsed = ResidentSettingsSchema.safeParse(input);
      if (!parsed.success) throw new Error('invalid_input');
      if (disposed || phase === 'quitting' || phase === 'stopped') throw new Error('runtime_unavailable');
      settings = parsed.data; error = null;
      if (!settings.enabled) { dropTray(); host.showWindow(); }
      else if (!tray) {
        try { tray = host.createTray({ open, quit: requestQuit, unavailable() {
          dropTray(); error = 'tray_unavailable'; host.showWindow(); publish();
        } }); } catch { tray = null; }
        if (!tray) { error = 'tray_unavailable'; host.showWindow(); }
      }
      publish();
    },
    quit, open, dispose, status,
  };
}
