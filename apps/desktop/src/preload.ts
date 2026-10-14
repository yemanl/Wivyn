import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge } from '@wivyn/contracts';
const bridge: DesktopBridge = {
  getHealth: () => ipcRenderer.invoke('wivyn:health'),
  getConversation: id => id === undefined ? ipcRenderer.invoke('wivyn:snapshot') : ipcRenderer.invoke('wivyn:snapshot', id),
  listConversations: () => ipcRenderer.invoke('wivyn:list'),
  selectConversation: id => ipcRenderer.invoke('wivyn:select', id),
  createConversation: id => ipcRenderer.invoke('wivyn:create', id),
  updateConversation: input => ipcRenderer.invoke('wivyn:update', input),
  submitMessage: input => ipcRenderer.invoke('wivyn:submit', input),
};
contextBridge.exposeInMainWorld('wivyn', bridge);
