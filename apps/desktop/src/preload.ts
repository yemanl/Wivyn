import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge } from '@wivyn/contracts';
const bridge: DesktopBridge = {
  getHealth: () => ipcRenderer.invoke('wivyn:health'),
  getConversation: () => ipcRenderer.invoke('wivyn:snapshot'),
  submitMessage: input => ipcRenderer.invoke('wivyn:submit', input),
};
contextBridge.exposeInMainWorld('wivyn', bridge);
