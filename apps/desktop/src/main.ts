import { ComposerRequestSchema, validateComposerReply, MAX_COMPOSER_REQUEST_BYTES, MAX_COMPOSER_REPLY_BYTES } from '@wivyn/accord';
import { ConversationPinsRequestSchema, ConversationPinsReplySchema, MAX_PIN_BYTES } from '@wivyn/accord';
import { TurnCancelRequestSchema, validateTurnCancelReply, MAX_TURN_CANCEL_BYTES } from '@wivyn/accord';
import { ModelProbeRequestSchema, validateModelProbeReply, SettingsRequestSchema, validateSettingsReply } from '@wivyn/accord';
import { AskAnswerRequestSchema, validateAskAnswerReply, MAX_ASK_ANSWER_BYTES } from '@wivyn/accord';
import { OpenLinkRequestSchema } from '@wivyn/accord';
import { CapabilityRequestSchema, CapabilityReplySchema, MAX_CAPABILITY_BYTES, DesktopReplySchema, SubmissionSchema, MAX_BODY_BYTES, ConversationIdSchema, ConversationUpdateSchema, ConversationListSchema, DesktopSelectionSchema, TranscriptPageSchema } from '@wivyn/accord';
import type { DesktopRequest, DesktopReply, Submission } from '@wivyn/accord';
import { app, BrowserWindow, ipcMain, protocol, session, utilityProcess, shell, dialog, screen } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, rename, writeFile, chmod } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openLink, type LinkOpener } from './open-link.js';
import { readPending, writePending } from './pending.js';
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
let pending: Submission[] = [];
let pendingPath: string;
let selectionPath: string;
let selectedConversationId: string | null = null;
let pendingBroken = false;
let selectionWarning: 'selection_unavailable' | null = null;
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
const requests = new Map<string, { resolve(reply: DesktopReply): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
function rejectRequests() {
  for (const request of requests.values()) { clearTimeout(request.timer); request.reject(new Error('runtime_unavailable')); }
  requests.clear();
}
function call(request: DesktopRequest): Promise<DesktopReply> {
  if (!worker || closing && request.operation !== 'close' || requests.size >= 64) return Promise.reject(new Error('runtime_unavailable'));
  return new Promise((resolveReply, reject) => {
    const timer = setTimeout(() => { requests.delete(request.id); reject(new Error('runtime_unavailable')); }, request.operation === 'close' || request.schemaVersion === 19 ? 15_000 : 5_000);
    requests.set(request.id, { resolve: resolveReply, reject, timer });
    worker!.postMessage(request);
  });
}
/** `arity`: true for exactly one argument, or the exact argument count. */
function trusted(event: IpcMainInvokeEvent, args: unknown[], arity: boolean | number = false) {
  if (closing || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== APP_URL || args.length !== (arity === true ? 1 : arity === false ? 0 : arity)) throw new Error('invalid_submission');
}
async function persistPending(next: Submission[]) {
  try { await writePending(pendingPath, next); pending = next; }
  // A failed rename may have committed; reread disk on relaunch before mutating again.
  catch { pendingBroken = true; throw new Error('runtime_unavailable'); }
}
let journalQueue: Promise<unknown> = Promise.resolve();
function mutateJournal<T>(operation: () => Promise<T>): Promise<T> {
  const task = journalQueue.then(() => {
    if (pendingBroken) throw new Error('runtime_unavailable');
    return operation();
  });
  journalQueue = task.catch(() => {});
  return task;
}
const submissionQueues = new Map<string, Promise<unknown>>();
function orderSubmission<T>(id: string, operation: () => Promise<T>): Promise<T> {
  const task = (submissionQueues.get(id) ?? Promise.resolve()).then(operation);
  const settled = task.catch(() => {});
  submissionQueues.set(id, settled);
  void settled.then(() => { if (submissionQueues.get(id) === settled) submissionQueues.delete(id); });
  return task;
}
async function privateValue(request: DesktopRequest) {
  const reply = await call(request);
  if (reply.kind === 'error') throw new Error(reply.code);
  if (reply.kind === 'close') throw new Error('runtime_unavailable');
  if (reply.kind !== request.operation) throw new Error('runtime_unavailable');
  if (!('value' in reply)) throw new Error('runtime_unavailable');
  return reply.value;
}
let selectionQueue: Promise<unknown> = Promise.resolve();

/** Close the window and Heartwood in order, so Heartwood releases its data lock before the app exits. */
function quit(): Promise<void> {
  quitting ??= (async () => {
    windowBounds?.flush();
    closing = true;
    await Promise.all([...submissionQueues.values(), selectionQueue]); await journalQueue;
    if (worker) {
      const reply = await call({ schemaVersion: 1, id: randomUUID(), operation: 'close' }).catch(() => undefined);
      if (reply?.kind !== 'close') worker?.kill();
    }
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
  pendingPath = resolve(directory, 'desktop-pending.json');
  selectionPath = resolve(directory, 'desktop-selection.json');
  try {
    const data = await readFile(selectionPath);
    if (data.byteLength > 256) throw new Error('Invalid selection');
    selectedConversationId = DesktopSelectionSchema.parse(JSON.parse(data.toString())).conversationId;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') selectionWarning = 'selection_unavailable'; }
  try { pending = await readPending(pendingPath); }
  catch { pendingBroken = true; }
  worker = utilityProcess.fork(workerPath, [], { env: { ...workerEnv, WIVYN_DATA_DIRECTORY: directory }, stdio: 'ignore', serviceName: 'Wivyn Heartwood' });
  exited = new Promise(resolveExit => worker!.once('exit', () => { worker = undefined; rejectRequests(); resolveExit(); }));
  worker.on('message', data => {
    let parsed;
    try {
      const limit = data?.schemaVersion === 19 ? 65_536 : data?.schemaVersion === 18 ? MAX_COMPOSER_REPLY_BYTES : data?.schemaVersion === 17 ? 1_000_000 : data?.schemaVersion === 8 ? MAX_PIN_BYTES : data?.schemaVersion === 5 ? MAX_CAPABILITY_BYTES : undefined;
      if (limit !== undefined && Buffer.byteLength(JSON.stringify(data)) > limit) { rejectRequests(); return; }
      parsed = DesktopReplySchema.safeParse(data);
    } catch { rejectRequests(); return; }
    if (!parsed.success) { rejectRequests(); return; }
    const reply = parsed.data;
    const request = requests.get(reply.id);
    if (!request) return;
    clearTimeout(request.timer); requests.delete(reply.id); request.resolve(reply);
  });

  const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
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
  for (const operation of ['activity_attach', 'activity_poll', 'activity_detach'] as const) {
    ipcMain.handle(`wivyn:${operation}`, async (event, ...args: unknown[]) => {
      trusted(event, args, true);
      const id = randomUUID();
      try {
        if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_BODY_BYTES) throw new Error();
        const request = CapabilityRequestSchema.safeParse({ schemaVersion: 5, id, operation, input: args[0] });
        if (!request.success) return { schemaVersion: 5, id, kind: 'error', code: 'invalid_request' };
        return CapabilityReplySchema.parse(await call(request.data));
      } catch { return { schemaVersion: 5, id, kind: 'error', code: 'capability_unavailable' }; }
    });
  }
  for (const operation of ['pins_read', 'pins_set', 'pins_reorder'] as const) {
    ipcMain.handle(`wivyn:${operation}`, async (event, ...args: unknown[]) => {
      trusted(event, args, true);
      const id = randomUUID();
      try {
        if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_PIN_BYTES) return { schemaVersion: 8, id, kind: 'error', code: 'invalid_request' };
        const request = ConversationPinsRequestSchema.safeParse({ schemaVersion: 8, id, operation, input: args[0] });
        if (!request.success) return { schemaVersion: 8, id, kind: 'error', code: 'invalid_request' };
        const reply = ConversationPinsReplySchema.parse(await call(request.data));
        if (reply.id !== id || reply.kind !== 'error' && reply.kind !== operation || Buffer.byteLength(JSON.stringify(reply)) > MAX_PIN_BYTES) throw new Error();
        return reply;
      } catch { return { schemaVersion: 8, id, kind: 'error', code: 'runtime_unavailable' }; }
    });
  }
  ipcMain.handle('wivyn:health', async (event, ...args: unknown[]) => { trusted(event, args); return privateValue({ schemaVersion: 1, id: randomUUID(), operation: 'health' }); });
  ipcMain.handle('wivyn:list', async (event, ...args: unknown[]) => {
    trusted(event, args);
    if (pendingBroken) throw new Error('runtime_unavailable');
    const list = ConversationListSchema.parse(await privateValue({ schemaVersion: 2, id: randomUUID(), operation: 'list' }));
    return { ...list, selectedConversationId, selectionWarning };
  });
  ipcMain.handle('wivyn:select', async (event, ...args: unknown[]) => {
    trusted(event, args, true);
    const conversationId = ConversationIdSchema.parse(args[0]);
    const task = selectionQueue.then(async () => {
      if (pendingBroken) throw new Error('runtime_unavailable');
      const list = ConversationListSchema.parse(await privateValue({ schemaVersion: 2, id: randomUUID(), operation: 'list' }));
      if (!list.conversations.some(item => item.conversationId === conversationId)) throw new Error('unknown_conversation');
      if (selectionWarning) { selectedConversationId = conversationId; return; }
      if (selectedConversationId === conversationId) return;
      await writeFile(selectionPath + '.tmp', JSON.stringify({ schemaVersion: 1, conversationId }), { mode: 0o600 });
      await chmod(selectionPath + '.tmp', 0o600);
      await rename(selectionPath + '.tmp', selectionPath);
      selectedConversationId = conversationId;
    });
    selectionQueue = task.catch(() => {});
    return task;
  });
  ipcMain.handle('wivyn:create', async (event, ...args: unknown[]) => {
    trusted(event, args, true);
    const conversationId = ConversationIdSchema.parse(args[0]);
    if (pendingBroken) throw new Error('runtime_unavailable');
    return privateValue({ schemaVersion: 2, id: randomUUID(), operation: 'create', conversationId });
  });
  ipcMain.handle('wivyn:choose_project', async (event, ...args: unknown[]) => {
    trusted(event, args, true);
    const conversationId = ConversationIdSchema.parse(args[0]);
    if (pendingBroken) throw new Error('runtime_unavailable');
    const list = ConversationListSchema.parse(await privateValue({ schemaVersion: 2, id: randomUUID(), operation: 'list' }));
    const conversation = list.conversations.find(item => item.conversationId === conversationId);
    if (!conversation) throw new Error('unknown_conversation');
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner) throw new Error('runtime_unavailable');
    const chosen = await dialog.showOpenDialog(owner, { title: '选择项目目录', properties: ['openDirectory'], ...(conversation.project ? { defaultPath: conversation.project.cwd } : {}) });
    if (chosen.canceled || !chosen.filePaths[0]) return null;
    return privateValue({ schemaVersion: 2, id: randomUUID(), operation: 'update', input: { action: 'project', conversationId, cwd: chosen.filePaths[0] } });
  });
  ipcMain.handle('wivyn:update', async (event, ...args: unknown[]) => {
    trusted(event, args, true);
    if (pendingBroken) throw new Error('runtime_unavailable');
    const input = ConversationUpdateSchema.parse(args[0]);
    if (input.action === 'project' && input.cwd !== null) throw new Error('invalid_request');
    return privateValue({ schemaVersion: 2, id: randomUUID(), operation: 'update', input });
  });
  ipcMain.handle('wivyn:snapshot', async (event, ...args: unknown[]) => {
    trusted(event, args, 2);
    const conversationId = ConversationIdSchema.parse(args[0]);
    const page = TranscriptPageSchema.parse(args[1]);
    if (pendingBroken) throw new Error('runtime_unavailable');
    const reply = await call({ schemaVersion: 2, id: randomUUID(), operation: 'snapshot', conversationId, page });
    if (reply.kind === 'error') throw new Error(reply.code);
    if (reply.kind !== 'snapshot') throw new Error('runtime_unavailable');
    if (reply.value.conversationId !== conversationId) throw new Error('unknown_conversation');
    return mutateJournal(async () => {
      const original = pending.find(item => item.conversationId === reply.value.conversationId);
      if (original && reply.value.turns.some(turn => turn.requestId === original.requestId && turn.message === original.message)) {
        const next = pending.filter(item => item !== original);
        await persistPending(next);
      }
      return { snapshot: reply.value, pending: pending.find(item => item.conversationId === reply.value.conversationId) ?? null };
    });
  });
  ipcMain.handle('wivyn:turn_cancel', async (event, ...args: unknown[]) => {
    // Preload supplies a complete, correlation-bound v15 envelope. No journal: a lost cancel just
    // leaves the turn running and the owner can stop it again.
    let request: import('@wivyn/accord').TurnCancelRequest;
    try {
      trusted(event, args, true);
      if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_TURN_CANCEL_BYTES) throw new Error();
      request = TurnCancelRequestSchema.parse(args[0]);
    } catch { throw new Error('invalid_request'); }
    try { return validateTurnCancelReply(await call(request), request); }
    catch { return { schemaVersion: 15, id: request.id, kind: 'error', code: 'runtime_unavailable' as const }; }
  });
  ipcMain.handle('wivyn:ask_answer', async (event, ...args: unknown[]) => {
    // No journal: Heartwood saves the answer idempotently, so a lost reply is resent with the same answer.
    let request: import('@wivyn/accord').AskAnswerRequest;
    try {
      trusted(event, args, true);
      if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_ASK_ANSWER_BYTES) throw new Error();
      request = AskAnswerRequestSchema.parse(args[0]);
    } catch { throw new Error('invalid_request'); }
    try { return validateAskAnswerReply(await call(request), request); }
    catch { return { schemaVersion: 16, id: request.id, kind: 'error', code: 'runtime_unavailable' as const }; }
  });
  ipcMain.handle('wivyn:composer', async (event, ...args: unknown[]) => {
    trusted(event, args, true);
    if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_COMPOSER_REQUEST_BYTES) throw new Error('invalid_request');
    const request = ComposerRequestSchema.parse(args[0]);
    return validateComposerReply(await call(request), request);
  });
  ipcMain.handle('wivyn:model-probe', async (event, ...args: unknown[]) => {
    trusted(event, args, true);
    if (Buffer.byteLength(JSON.stringify(args[0])) > 16_384) throw new Error('invalid_request');
    const request = ModelProbeRequestSchema.parse(args[0]);
    return validateModelProbeReply(await call(request), request);
  });
  ipcMain.handle('wivyn:settings', async (event, ...args: unknown[]) => {
    trusted(event, args, true);
    if (Buffer.byteLength(JSON.stringify(args[0])) > 16_384) throw new Error('invalid_request');
    const request = SettingsRequestSchema.parse(args[0]);
    return validateSettingsReply(await call(request), request);
  });
  ipcMain.handle('wivyn:open_link', async (event, ...args: unknown[]) => {
    trusted(event, args, true);
    const request = OpenLinkRequestSchema.safeParse(args[0]);
    if (!request.success) return { ok: false, code: 'invalid_link' };
    const list = ConversationListSchema.parse(await privateValue({ schemaVersion: 2, id: randomUUID(), operation: 'list' }));
    const cwd = list.conversations.find(item => item.conversationId === selectedConversationId)?.project?.cwd;
    return openLink(request.data.target, linkOpener, cwd);
  });
  ipcMain.handle('wivyn:submit', async (event, ...args: unknown[]) => {
    trusted(event, args, true);
    if (pendingBroken) throw new Error('runtime_unavailable');
    let input: Submission;
    try {
      if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_BODY_BYTES) throw new Error();
      input = SubmissionSchema.parse(args[0]);
    } catch { throw new Error('invalid_submission'); }
    return orderSubmission(input.conversationId, async () => {
      const original = pending.find(item => item.conversationId === input.conversationId);
      if (original && JSON.stringify(original) !== JSON.stringify(input)) throw new Error('request_id_conflict');
      const status = await call({ schemaVersion: 1, id: randomUUID(), operation: 'health' });
      if (status.kind !== 'health') throw new Error('runtime_unavailable');
      if (status.value.agent !== 'ready') throw new Error('agent_not_configured');
      const current = await call({ schemaVersion: 2, id: randomUUID(), operation: 'snapshot', conversationId: input.conversationId, page: { limit: 0 } });
      if (current.kind === 'error') throw new Error(current.code);
      if (current.kind !== 'snapshot') throw new Error('runtime_unavailable');
      if (current.value.conversationId !== input.conversationId) throw new Error('unknown_conversation');
      const existing = current.value.turns.find(turn => turn.requestId === input.requestId);
      if (existing && existing.message !== input.message) throw new Error('request_id_conflict');
      const saved = await mutateJournal(async () => {
        const original = pending.find(item => item.conversationId === input.conversationId);
        if (original && JSON.stringify(original) !== JSON.stringify(input)) throw new Error('request_id_conflict');
        if (original) return true;
        if (pending.length >= 64) return false;
        await persistPending(pending.concat(input));
        return true;
      });
      if (!saved) return { schemaVersion: 1, code: 'pending_journal_full', admission: 'not_attempted', persisted: false };
      return privateValue({ schemaVersion: 1, id: randomUUID(), operation: 'submit', input });
    });
  });
  app.on('window-all-closed', () => { void quit(); });
  app.on('before-quit', event => { if (!quitting) { event.preventDefault(); void quit(); } });
  // Every signal asks for the same graceful quit, so the Engine releases its data lock: a second Ctrl+C rejoins the
  // shutdown already under way instead of killing it, and closing the terminal (SIGHUP) quits rather than orphaning a window.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => { void quit(); });

  await window.loadURL(APP_URL);
}
void app.whenReady().then(start).catch(async () => { worker?.kill(); await exited; app.exit(1); });
