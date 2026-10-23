// Development-only stand-in for the preload bridge, so the UI can be designed in a plain browser.
// Never imported by src/ and never part of `vite build`. Every sample value is parsed by its contract.
import { HealthSchema, type DesktopBridge } from '@wivyn/contracts';

const params = new URLSearchParams(location.search);
const agent = params.get('agent') ?? 'ready';

const implemented: Partial<DesktopBridge> = {
  getHealth: async () => HealthSchema.parse({ schemaVersion: 1, service: 'wivyn-engine', status: 'ok', runtime: 'pi-durable', agent }),
};

// Methods the preview does not back yet reject loudly, so a missing mock is easy to trace.
window.wivyn = new Proxy(implemented, {
  get: (target, key) => {
    if (typeof key === 'symbol' || key === 'then') return undefined;
    if (key in target) return target[key as keyof DesktopBridge];
    return () => { console.warn(`[preview] window.wivyn.${key} is not mocked`); return Promise.reject(new Error('Not available in the design preview')); };
  },
}) as DesktopBridge;
