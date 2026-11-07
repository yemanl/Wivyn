import type { Reply, VineEvent, WivynBridge } from '@wivyn/accord';
import { contextBridge, ipcRenderer } from 'electron';

/**
 * The whole preload surface (ADR-0017): one call and one event stream. It knows no Vine; each Vine's client in Pergola
 * validates what it sends and receives.
 */
const bridge: WivynBridge = {
  async call(vine, method, input = {}) {
    const reply = await ipcRenderer.invoke('wivyn:call', vine, method, input) as Reply;
    if (!reply.ok) throw new Error(reply.code);
    return reply.value;
  },
  on(listener) {
    const forward = (_event: unknown, event: VineEvent) => listener(event);
    ipcRenderer.on('wivyn:event', forward);
    return () => { ipcRenderer.removeListener('wivyn:event', forward); };
  },
};
contextBridge.exposeInMainWorld('wivyn', bridge);
