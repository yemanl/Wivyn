import { desktop, implement } from '@wivyn/accord';
import { app, BrowserWindow, dialog, ipcMain, protocol, screen, session, shell, utilityProcess } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createChannel } from './channel.js';
import { openLink, type LinkOpener } from './open-link.js';
import { DesktopWindowState } from './window-bounds.js';

const APP_URL = 'wivyn://app/index.html';
const DESKTOP_PARTITION = 'persist:wivyn-desktop';
const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(here, '../../pergola/dist');
const workerPath = resolve(here, '../../heartwood/dist/desktop.js');
const workerEnv = { ...process.env };
// Provider settings are forwarded only to the worker.
for (const name of Object.keys(process.env)) if (name.startsWith('WIVYN_WEB_') || name.startsWith('WIVYN_MODEL_') || name.endsWith('API_KEY')) delete process.env[name];
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => { if (window && !window.isDestroyed()) { window.show(); window.focus(); } });
protocol.registerSchemesAsPrivileged([{ scheme: 'wivyn', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
let window: BrowserWindow;
let windowState: DesktopWindowState;
let windowBounds: ReturnType<DesktopWindowState['bind']>;
let worker: Electron.UtilityProcess | undefined;
let exited: Promise<void> = Promise.resolve();
let closing = false;
let quitting: Promise<void> | undefined;
function createWindow() {
  window = new BrowserWindow({ title: 'Wivyn', ...windowState.fit(screen),
    // macOS: no native title bar. The 14px lights are centred in the renderer's 44px title strip, on the line of its toggle and tabs.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 20, y: 15 } } : {}),
    webPreferences: { preload: resolve(here, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false, partition: DESKTOP_PARTITION } });
  windowBounds = windowState.bind(window, screen);
  window.on('close', event => { if (quitting) return; event.preventDefault(); void quit(); });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith('wivyn://app/') }));
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-frame-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.session.on('will-download', event => event.preventDefault());
}
const linkOpener: LinkOpener = {
  web: url => shell.openExternal(url),
  // A text editor shows a script instead of running it. Linux has no such opener, so an executable is only revealed.
  async file(path, executable) {
    if (process.platform === 'darwin') { await promisify(execFile)('open', ['-t', path]); return; }
    if (executable) { shell.showItemInFolder(path); return; }
    const error = await shell.openPath(path);
    if (error) throw new Error(error);
  },
};
/** What needs Electron, served on the same channel as Heartwood's Vines. */
const desktopVine = implement(desktop, {
  async chooseDirectory({ defaultPath }) {
    const chosen = await dialog.showOpenDialog(window, { title: '选择项目目录', properties: ['openDirectory'], ...(defaultPath ? { defaultPath } : {}) });
    return chosen.canceled ? null : chosen.filePaths[0] ?? null;
  },
  async openLink({ target, cwd }) { await openLink(target, linkOpener, cwd ?? undefined); return null; },
});
const channel = createChannel({
  worker: () => worker,
  local: [desktopVine],
  onEvent: event => { if (window && !window.isDestroyed()) window.webContents.send('wivyn:event', event); },
});
/** Only the main frame of the one app window at the app URL may call. */
function trusted(event: IpcMainInvokeEvent) {
  return !closing && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame && event.senderFrame?.url === APP_URL;
}

/** Close the window and Heartwood in order, so Heartwood releases its data lock before the app exits. */
function quit(): Promise<void> {
  quitting ??= (async () => {
    windowBounds?.flush();
    closing = true;
    if (worker && !await channel.close()) worker?.kill();
    await exited;
    app.exit(0);
  })();
  return quitting;
}

async function start() {
  // v2 starts from fresh data (ADR-0014); the old `engine` directory is left untouched.
  const directory = resolve(process.env.WIVYN_DATA_DIRECTORY ?? resolve(app.getPath('userData'), 'engine-v2'));
  await mkdir(directory, { recursive: true, mode: 0o700 });
  windowState = new DesktopWindowState(directory, () => { process.stderr.write('Window preferences unavailable. Using in-memory bounds.\n'); });
  worker = utilityProcess.fork(workerPath, [], { env: { ...workerEnv, WIVYN_DATA_DIRECTORY: directory }, stdio: 'ignore', serviceName: 'Wivyn Heartwood' });
  exited = new Promise(resolveExit => worker!.once('exit', () => { worker = undefined; channel.failAll(); resolveExit(); }));
  worker.on('message', data => channel.receive(data));

  const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  session.fromPartition(DESKTOP_PARTITION).protocol.handle('wivyn', async request => {
    const url = new URL(request.url);
    const path = url.pathname;
    if (url.host !== 'app' || url.search || url.hash || request.method !== 'GET' || !(path === '/index.html' || /^\/assets\/[a-zA-Z0-9_-]+\.(js|css)$/.test(path))) return new Response('', { status: 403 });
    try {
      const body = await readFile(resolve(rendererRoot, '.' + path));
      return new Response(body, { headers: { 'Content-Type': path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html', 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' } });
    } catch { return new Response('', { status: 404 }); }
  });
  createWindow();
  ipcMain.handle('wivyn:call', (event, ...args: unknown[]) => {
    if (!trusted(event)) throw new Error('forbidden');
    return channel.call(args);
  });
  app.on('window-all-closed', () => { void quit(); });
  app.on('before-quit', event => { if (!quitting) { event.preventDefault(); void quit(); } });
  // Every signal asks for the same graceful quit, so the Engine releases its data lock: a second Ctrl+C rejoins the
  // shutdown already under way instead of killing it, and closing the terminal (SIGHUP) quits rather than orphaning a window.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => { void quit(); });

  await window.loadURL(APP_URL);
}
void app.whenReady().then(start).catch(async () => { worker?.kill(); await exited; app.exit(1); });
