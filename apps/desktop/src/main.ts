import { ComposerRequestSchema, validateComposerReply, MAX_COMPOSER_REQUEST_BYTES, MAX_COMPOSER_REPLY_BYTES } from '@wivyn/accord';
import { RunNowCompareRequestSchema, validateRunNowCompareReply, RunNowCustodyRequestSchema, RunNowCustodyReplySchema, RunNowCustodyErrorSchema, MAX_RUN_NOW_CUSTODY_BYTES } from '@wivyn/accord';
import { createRunNowCustody, RunNowPreflightError } from './run-now-requests.js';
import { OccurrenceGetRequestSchema, validateOccurrenceGetReply, MAX_OCCURRENCE_BYTES } from '@wivyn/accord';
import { TaskAdmissionCompareRequestSchema, validateTaskAdmissionCompareReply, TaskCustodyRequestSchema, TaskCustodyReplySchema, TaskCustodyErrorSchema, ProactiveErrorSchema } from '@wivyn/accord';
import { captureTaskConfirmation } from './task-confirmation-admission.js';
import { createTaskCustody } from './task-confirmations.js';
import { RoutineFilteredRequestSchema, validateRoutineFilteredReply, MAX_ROUTINE_FILTER_REQUEST_BYTES } from '@wivyn/accord';
import { InboxFilteredRequestSchema, validateInboxFilteredReply, MAX_INBOX_FILTER_REQUEST_BYTES } from '@wivyn/accord';
import { SkillInstructionsRequestSchema, validateSkillInstructionsReply, MAX_SKILL_REQUEST_BYTES, MAX_SKILL_REPLY_BYTES } from '@wivyn/accord';
import { ConversationPinsRequestSchema, ConversationPinsReplySchema, MAX_PIN_BYTES } from '@wivyn/accord';
import { TurnCancelRequestSchema, validateTurnCancelReply, MAX_TURN_CANCEL_BYTES } from '@wivyn/accord';
import { ModelProbeRequestSchema, validateModelProbeReply, SettingsRequestSchema, validateSettingsReply } from '@wivyn/accord';
import { AskAnswerRequestSchema, validateAskAnswerReply, MAX_ASK_ANSWER_BYTES } from '@wivyn/accord';
import { DesktopHostRequestSchema, DesktopPlatformSchema } from '@wivyn/accord';
import { OpenLinkRequestSchema } from '@wivyn/accord';
import { openLink, type LinkOpener } from './open-link.js';
import { createResidentController, createNotificationAdapter } from './resident/index.js';
import { ProactiveRequestSchema, ProactiveReplySchema, PROACTIVE_REPLY_KINDS, MAX_PROACTIVE_REQUEST_BYTES, MAX_PROACTIVE_REPLY_BYTES } from '@wivyn/accord';
import { ExecutionRequestSchema, ExecutionReplySchema, MAX_EXECUTION_REQUEST_BYTES, MAX_EXECUTION_REPLY_BYTES } from '@wivyn/accord';
import { app, BrowserWindow, ipcMain, protocol, session, utilityProcess, powerMonitor, Tray, Menu, nativeImage, Notification, shell, dialog, screen } from 'electron';
import { DesktopWindowState } from './window-bounds.js';
import type { IpcMainInvokeEvent } from 'electron';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, rename, writeFile, chmod } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CapabilityRequestSchema, CapabilityReplySchema, MAX_CAPABILITY_BYTES, MemoryRequestSchema, MemoryReplySchema, AutomaticMemoryRequestSchema, AutomaticMemoryReplySchema, MAX_MEMORY_REQUEST_BYTES, MAX_MEMORY_REPLY_BYTES, DesktopReplySchema, SubmissionSchema, MAX_BODY_BYTES, ConversationIdSchema, ConversationUpdateSchema, ConversationListSchema, DesktopSelectionSchema, TranscriptPageSchema } from '@wivyn/accord';
import { readPending, writePending } from './pending.js';
import type { DesktopRequest, DesktopReply, Submission } from '@wivyn/accord';

declare const __WIVYN_TEST__: boolean;
const APP_URL = 'wivyn://app/index.html';
const DESKTOP_PARTITION = 'persist:wivyn-desktop';
const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(here, '../../pergola/dist');
const workerPath = resolve(here, __WIVYN_TEST__ && process.argv.includes('--test-execution') ? '../../heartwood/dist/desktop-e2e.js' : '../../heartwood/dist/desktop.js');
const workerEnv = { ...process.env };
// Provider settings are forwarded only to the worker.
for (const name of Object.keys(process.env)) if ((name === 'WIVYN_SKILLS_DIRECTORY' || name.startsWith('WIVYN_WEB_') || name === 'WIVYN_MCP_SERVERS') || name.startsWith('WIVYN_MODEL_') || name.endsWith('API_KEY')) delete process.env[name];
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => { resident?.open(); });
protocol.registerSchemesAsPrivileged([{ scheme: 'wivyn', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
let window: BrowserWindow;
let windowState: DesktopWindowState;
let windowBounds: ReturnType<DesktopWindowState['bind']>;
let worker: Electron.UtilityProcess | undefined;
let exited: Promise<void> = Promise.resolve();
let closing = false;
let runNowCustody: Awaited<ReturnType<typeof createRunNowCustody>>;
let taskCustody: Awaited<ReturnType<typeof createTaskCustody>>;
let resident: ReturnType<typeof createResidentController>;
let notifications: ReturnType<typeof createNotificationAdapter>;
let platform: import('@wivyn/accord').DesktopPlatform = { resident: 'disabled', notification: 'disabled', navigation: null };
const windowCloseListeners = new Set<(event: { preventDefault(): void }) => void>();
function showWindow() {
  if (!window || window.isDestroyed()) { createWindow(); void window.loadURL(APP_URL); }
  windowBounds.fit(); window.show(); window.focus();
}
function createWindow() {
  window = new BrowserWindow({ title: 'Wivyn', ...windowState.fit(screen),
    // macOS: no native title bar. The 14px lights are centred in the renderer's 44px title strip, on the line of its toggle and tabs.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 20, y: 15 } } : {}),
    webPreferences: { preload: resolve(here, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false, partition: DESKTOP_PARTITION } });
  windowBounds = windowState.bind(window, screen);
  window.on('close', event => { for (const listener of windowCloseListeners) listener(event); });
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
let blockedConversation: string | undefined;
let dropAck = __WIVYN_TEST__ && process.argv.includes('--test-lost-ack');
let memoryFault = __WIVYN_TEST__ && (process.argv.includes('--test-memory-lost-ack') ? 'lost' : process.argv.includes('--test-memory-uncertain') ? 'before' : '');
let activityGap = __WIVYN_TEST__ && process.argv.includes('--test-activity-gap');
const activityEvidence = __WIVYN_TEST__ ? { attachments: 0, gapDropped: false, events: [] as import('@wivyn/accord').ActivityEvent[] } : undefined;
if (__WIVYN_TEST__) Object.assign(globalThis, { __wivynActivityEvidence: activityEvidence });
const testNotifications = __WIVYN_TEST__ && process.argv.includes('--test-notifications') ? [] as EventEmitter[] : undefined;
if (__WIVYN_TEST__ && testNotifications) Object.assign(globalThis, { __wivynNotifications: testNotifications });
let taskLostAck = __WIVYN_TEST__ && process.argv.includes('--test-task-lost-ack');
const beforeAdmission = __WIVYN_TEST__ && process.argv.includes('--test-before-admission');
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
  taskCustody = await createTaskCustody(resolve(directory, 'desktop-task-confirmations.json'), {
    async compare(input) {
      const request = TaskAdmissionCompareRequestSchema.parse({ schemaVersion: 12, id: randomUUID(), operation: 'task_admission_compare', input });
      const reply = validateTaskAdmissionCompareReply(await call(request), request);
      if (reply.kind === 'error') throw new Error(reply.code); return reply.value;
    },
    async forward(input) {
      const request = ProactiveRequestSchema.parse({ schemaVersion: 7, id: randomUUID(), operation: 'task_admit', input });
      const reply = ProactiveReplySchema.parse(await call(request));
      if (reply.id !== request.id || Buffer.byteLength(JSON.stringify(reply)) > MAX_PROACTIVE_REPLY_BYTES) throw new Error('runtime_unavailable');
      if (reply.kind === 'error') throw new Error(reply.code);
      if (reply.kind !== 'task_summary' || reply.value.taskId !== input.taskId || reply.value.conversationId !== input.conversationId || reply.value.requestId !== input.requestId) throw new Error('runtime_unavailable');
      if (__WIVYN_TEST__ && taskLostAck) { taskLostAck = false; throw new Error('runtime_unavailable'); }
      return reply.value;
    },
  });
  runNowCustody = await createRunNowCustody(resolve(directory, 'desktop-run-now-requests.json'), {
    async compare(input) {
      const request = RunNowCompareRequestSchema.parse({ schemaVersion: 14, id: randomUUID(), operation: 'run_now_compare', input });
      const reply = validateRunNowCompareReply(await call(request), request);
      if (reply.kind === 'error') throw new Error(reply.code); return reply.value;
    },
    async forward(input) {
      const { conversationId: _source, ...control } = input;
      const request = ProactiveRequestSchema.parse({ schemaVersion: 7, id: randomUUID(), operation: 'routine_run_now', input: control });
      const reply = ProactiveReplySchema.parse(await call(request));
      if (reply.id !== request.id) throw new Error('runtime_unavailable');
      if (reply.kind === 'error') throw new Error(reply.code);
      if (reply.kind !== 'occurrence' || reply.value.routineId !== input.routineId || reply.value.revision !== input.expectedRevision || reply.value.kind !== 'run_now') throw new Error('runtime_unavailable');
      return reply.value;
    },
  });
  worker = utilityProcess.fork(workerPath, [], { env: { ...workerEnv, WIVYN_DATA_DIRECTORY: directory }, stdio: 'ignore', serviceName: 'Wivyn Heartwood' });
  exited = new Promise(resolveExit => worker!.once('exit', () => { worker = undefined; rejectRequests(); resolveExit(); }));
  worker.on('message', data => {
    const hostRequest = DesktopHostRequestSchema.safeParse(data);
    if (hostRequest.success) {
      const request = hostRequest.data;
      void (async () => {
        let ok = false;
        try {
          if (request.kind === 'settings') { await resident.apply(request.input); notifications.setEnabled(request.input.notifications); ok = true; }
          else ok = await notifications.notify(request.input) === 'sent';
        } catch { /* The owner sees platform degradation; no private diagnostics cross this channel. */ }
        worker?.postMessage({ channel: 'desktop-host-reply', id: request.id, ok });
      })();
      return;
    }
    let parsed;
    try {
      if (data?.schemaVersion === 19 && Buffer.byteLength(JSON.stringify(data)) > 65_536) { rejectRequests(); return; }
      if (data?.schemaVersion === 18 && Buffer.byteLength(JSON.stringify(data)) > MAX_COMPOSER_REPLY_BYTES) { rejectRequests(); return; }
      if (data?.schemaVersion === 17 && Buffer.byteLength(JSON.stringify(data)) > 1_000_000) { rejectRequests(); return; }
      if ((data?.schemaVersion === 14 || data?.schemaVersion === 13 || data?.schemaVersion === 12 || data?.schemaVersion === 11 || data?.schemaVersion === 10 || data?.schemaVersion === 9 || data?.schemaVersion === 8 || data?.schemaVersion === 7 || data?.schemaVersion === 6 || data?.schemaVersion === 3 || data?.schemaVersion === 5) && Buffer.byteLength(JSON.stringify(data)) > (data.schemaVersion === 14 ? 4096 : data.schemaVersion === 13 ? MAX_OCCURRENCE_BYTES : data.schemaVersion === 12 ? 131_072 : data.schemaVersion === 11 ? MAX_PROACTIVE_REPLY_BYTES : data.schemaVersion === 10 ? MAX_PROACTIVE_REPLY_BYTES : data.schemaVersion === 9 ? MAX_SKILL_REPLY_BYTES : data.schemaVersion === 8 ? MAX_PIN_BYTES : data.schemaVersion === 7 ? MAX_PROACTIVE_REPLY_BYTES : data.schemaVersion === 6 ? MAX_EXECUTION_REPLY_BYTES : data.schemaVersion === 5 ? MAX_CAPABILITY_BYTES : MAX_MEMORY_REPLY_BYTES)) { rejectRequests(); return; }
      parsed = DesktopReplySchema.safeParse(data);
    } catch { rejectRequests(); return; }
    if (!parsed.success) { rejectRequests(); return; }
    const reply = parsed.data;
    const request = requests.get(reply.id);
    if (!request) return;
    if (__WIVYN_TEST__ && dropAck && reply.kind === 'submit') {
      dropAck = false;
      blockedConversation = reply.value.conversationId; // Test artifact only: keep admission ambiguous until full relaunch.
      return;
    }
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
  notifications = createNotificationAdapter({
    capability: () => testNotifications || Notification.isSupported() ? 'available' : 'unsupported',
    create: options => {
      if (__WIVYN_TEST__ && testNotifications) {
        const notification = Object.assign(new EventEmitter(), { show() {}, close() {} });
        testNotifications.push(notification);
        testNotifications.splice(0, Math.max(0, testNotifications.length - 32));
        return notification;
      }
      return new Notification(options);
    },
    async resolve(itemId) {
      const reply = ProactiveReplySchema.parse(await call({ schemaVersion: 7, id: randomUUID(), operation: 'inbox_get', input: { itemId } }));
      return reply.kind === 'inbox_item' ? reply.value : null;
    },
    navigate(item) { platform.navigation = item.itemId; showWindow(); },
    status(value) { platform.notification = value; },
  });
  resident = createResidentController({
    onClose(listener) { windowCloseListeners.add(listener); return () => { windowCloseListeners.delete(listener); }; },
    onBeforeQuit(listener) { app.on('before-quit', listener); return () => { app.off('before-quit', listener); }; },
    onActivate(listener) { app.on('activate', listener); return () => { app.off('activate', listener); }; },
    onSuspend(listener) { powerMonitor.on('suspend', listener); return () => { powerMonitor.off('suspend', listener); }; },
    onResume(listener) { powerMonitor.on('resume', listener); return () => { powerMonitor.off('resume', listener); }; },
    onShutdown(listener) {
      const callback = (event?: { preventDefault(): void }) => listener(event ?? { preventDefault() {} });
      powerMonitor.on('shutdown', callback); return () => { powerMonitor.off('shutdown', callback); };
    },
    showWindow, hideWindow() { windowBounds.flush(); window.hide(); }, quitApp() { app.quit(); },
    createTray(actions) {
      if (__WIVYN_TEST__ && process.argv.includes('--test-resident-tray')) return { dispose() {} };
      // A nonempty image and a working native menu are required before retaining a hidden window.
      const icon = nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAPklEQVR4nGNQVlZmoARTpJnqBvyHYkKaUNQNcwP+4zCUPgbgYhNlACFbiTIAX+BRFAsYakiNQrxeIAtTbAAAgi6lxJZQ60QAAAAASUVORK5CYII=');
      if (icon.isEmpty()) return null;
      const tray = new Tray(icon.resize({ width: 16, height: 16 }));
      tray.setToolTip('Wivyn');
      tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Wivyn', click: actions.open }, { label: 'Quit Wivyn', click: actions.quit }]));
      tray.on('click', actions.open);
      const bounds = tray.getBounds();
      if (bounds.width <= 0 || bounds.height <= 0) { tray.destroy(); return null; }
      const timer = setInterval(() => { try { if (tray.isDestroyed() || tray.getBounds().width <= 0) actions.unavailable(); } catch { actions.unavailable(); } }, 5000);
      timer.unref();
      return { dispose() { clearInterval(timer); if (!tray.isDestroyed()) tray.destroy(); } };
    },
    status(value) { platform.resident = value.availability; },
    suspendEngine() { worker?.postMessage({ channel: 'desktop-lifecycle', suspended: true }); },
    wakeEngine() { worker?.postMessage({ channel: 'desktop-lifecycle', suspended: false }); },
    async shutdownEngine() {
      windowBounds.flush();
      closing = true; taskCustody.seal(); runNowCustody.seal();
      worker?.postMessage({ channel: 'desktop-lifecycle', suspended: true });
      await Promise.all([...submissionQueues.values(), selectionQueue]); await journalQueue; await taskCustody.drain(); await runNowCustody.drain();
      if (worker) {
        const reply = await call({ schemaVersion: 1, id: randomUUID(), operation: 'close' });
        if (reply.kind !== 'close') throw new Error('runtime_unavailable');
      }
      await exited; notifications.dispose();
    },
  });
  ipcMain.handle('wivyn:desktop_status', (event, ...args: unknown[]) => { trusted(event, args); return DesktopPlatformSchema.parse(platform); });
  for (const operation of ['memory_list', 'memory_get', 'memory_search', 'memory_create', 'memory_update', 'memory_delete'] as const) {
    ipcMain.handle(`wivyn:${operation}`, async (event, ...args: unknown[]) => {
      trusted(event, args, true);
      const id = randomUUID();
      try {
        if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_MEMORY_REQUEST_BYTES) throw new Error();
        const request = MemoryRequestSchema.safeParse({ schemaVersion: 3, id, operation, input: args[0] });
        if (!request.success) return { schemaVersion: 3, id, kind: 'error', code: 'invalid_request' };
        if (__WIVYN_TEST__ && operation === 'memory_create' && memoryFault === 'before') { memoryFault = ''; throw new Error(); }
        const reply = MemoryReplySchema.parse(await call(request.data));
        if (__WIVYN_TEST__ && operation === 'memory_create' && memoryFault === 'lost') { memoryFault = ''; throw new Error(); }
        return reply;
      } catch { return { schemaVersion: 3, id, kind: 'error', code: 'runtime_unavailable' }; }
    });
  }
  for (const operation of ['automatic_status', 'automatic_set'] as const) {
    ipcMain.handle(`wivyn:${operation}`, async (event, ...args: unknown[]) => {
      trusted(event, args, true);
      const id = randomUUID();
      try {
        if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_MEMORY_REQUEST_BYTES) throw new Error();
        const request = AutomaticMemoryRequestSchema.safeParse({ schemaVersion: 4, id, operation, input: args[0] });
        if (!request.success) return { schemaVersion: 4, id, kind: 'error', code: 'invalid_request' };
        return AutomaticMemoryReplySchema.parse(await call(request.data));
      } catch { return { schemaVersion: 4, id, kind: 'error', code: 'runtime_unavailable' }; }
    });
  }
  for (const operation of ['web_status', 'web_revoke', 'web_set', 'mcp_snapshot', 'mcp_server', 'mcp_tool', 'mcp_connect', 'mcp_disconnect', 'task_create', 'task_list', 'task_get', 'task_cancel', 'task_attach'] as const) {
    ipcMain.handle(`wivyn:${operation}`, async (event, ...args: unknown[]) => {
      trusted(event, args, true);
      const id = randomUUID();
      try {
        if (Buffer.byteLength(JSON.stringify(args[0])) > (operation.startsWith('mcp_') ? 8_192 : MAX_EXECUTION_REQUEST_BYTES)) throw new Error();
        const request = ExecutionRequestSchema.safeParse({ schemaVersion: 6, id, operation, input: args[0] });
        if (!request.success) return { schemaVersion: 6, id, kind: 'error', code: 'invalid_request' };
        const reply = ExecutionReplySchema.parse(await call(request.data));
        if (Buffer.byteLength(JSON.stringify(reply)) > (operation.startsWith('mcp_') ? 48_000 : MAX_EXECUTION_REPLY_BYTES)) throw new Error();
        return reply;
      } catch { return { schemaVersion: 6, id, kind: 'error', code: 'runtime_unavailable' }; }
    });
  }
  for (const operation of ['skills_list', 'skill_set', 'activity_attach', 'activity_poll', 'activity_detach'] as const) {
    ipcMain.handle(`wivyn:${operation}`, async (event, ...args: unknown[]) => {
      trusted(event, args, true);
      const id = randomUUID();
      try {
        if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_MEMORY_REQUEST_BYTES) throw new Error();
        const request = CapabilityRequestSchema.safeParse({ schemaVersion: 5, id, operation, input: args[0] });
        if (!request.success) return { schemaVersion: 5, id, kind: 'error', code: 'invalid_request' };
        const reply = CapabilityReplySchema.parse(await call(request.data));
        if (__WIVYN_TEST__ && activityEvidence) {
          if (reply.kind === 'activity_attach') activityEvidence.attachments++;
          if (reply.kind === 'activity_poll') {
            activityEvidence.events.push(...reply.value); activityEvidence.events.splice(0, Math.max(0, activityEvidence.events.length - 64));
            if (activityGap && reply.value.some(event => event.kind === 'update')) {
              activityGap = false; activityEvidence.gapDropped = true;
              reply.value = reply.value.filter((event, index, all) => index !== all.findIndex(item => item.kind === 'update'));
            }
          }
        }
        return reply;
      } catch { return { schemaVersion: 5, id, kind: 'error', code: 'capability_unavailable' }; }
    });
  }
  ipcMain.handle('wivyn:run_now_request', async (event, ...args: unknown[]) => {
    trusted(event, args, true);
    if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_RUN_NOW_CUSTODY_BYTES) throw new Error('invalid_input');
    const request = RunNowCustodyRequestSchema.parse(args[0]);
    try {
      let value: unknown = null;
      switch (request.operation) {
        case 'capture':
          try { value = await runNowCustody.capture(request.input); }
          catch (error) { if (!(error instanceof RunNowPreflightError)) throw error; value = { input: request.input, code: 'run_now_full', admission: 'not_attempted', persisted: false }; }
          break;
        case 'summaries': value = await runNowCustody.summaries(); break;
        case 'read': value = await runNowCustody.read(request.input); break;
        case 'reconcile': value = await runNowCustody.reconcile(request.input); break;
        case 'retry': value = await runNowCustody.retry(request.input); break;
        case 'acknowledge': await runNowCustody.acknowledge(request.input); break;
        case 'release': await runNowCustody.release(request.input); break;
        case 'legacy_ack': await runNowCustody.legacyAck(request.input); break;
      }
      return RunNowCustodyReplySchema.parse({ schemaVersion: 14, id: request.id, kind: request.operation, value });
    } catch (error) {
      const code = RunNowCustodyErrorSchema.safeParse(error instanceof Error ? error.message : '');
      return RunNowCustodyReplySchema.parse({ schemaVersion: 14, id: request.id, kind: 'error', code: code.success ? code.data : 'run_now_unavailable' });
    }
  });
  ipcMain.handle('wivyn:task_confirmation', async (event, ...args: unknown[]) => {
    trusted(event, args, true);
    if (Buffer.byteLength(JSON.stringify(args[0])) > 131_072) throw new Error('invalid_input');
    const request = TaskCustodyRequestSchema.parse(args[0]);
    try {
      let value: unknown = null;
      switch (request.operation) {
        case 'confirm': value = await captureTaskConfirmation(request.input, input => taskCustody.confirm(input)); break;
        case 'summaries': value = await taskCustody.summaries(); break;
        case 'read': value = await taskCustody.read(request.input); break;
        case 'reconcile': value = await taskCustody.reconcile(request.input); break;
        case 'retry': await taskCustody.retry(request.input); break;
        case 'acknowledge': await taskCustody.acknowledge(request.input); break;
        case 'release': await taskCustody.release(request.input); break;
      }
      return TaskCustodyReplySchema.parse({ schemaVersion: 12, id: request.id, kind: request.operation, value });
    } catch (error) {
      const code = TaskCustodyErrorSchema.safeParse(error instanceof Error ? error.message : '');
      return { schemaVersion: 12, id: request.id, kind: 'error', code: code.success ? code.data : 'confirmation_unavailable' };
    }
  });
  for (const operation of Object.keys(PROACTIVE_REPLY_KINDS) as import('@wivyn/accord').ProactiveRequest['operation'][]) {
    ipcMain.handle(`wivyn:${operation}`, async (event, ...args: unknown[]) => {
      const id = randomUUID();
      try {
        trusted(event, args, true);
        if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_PROACTIVE_REQUEST_BYTES) throw new Error('invalid_input');
        const request = ProactiveRequestSchema.parse({ schemaVersion: 7, id, operation, input: args[0] });
        const reply = request.operation === 'routine_run_now'
          ? await (async () => {
            // The immutable source lookup happens inside per-routine custody
            // ordering, so a comparison/release cannot overtake an older forward.
            const resolved = await runNowCustody.legacyCapture({ ...request.input, conversationId: '00000000-0000-4000-8000-000000000000' }, async () => {
              const source = await call(ProactiveRequestSchema.parse({ schemaVersion: 7, id: randomUUID(), operation: 'routine_get', input: { routineId: request.input.routineId } }));
              if (source.kind !== 'routine') throw new Error('runtime_unavailable');
              return source.value.conversationId;
            });
            const acknowledgement = resolved.acknowledgement;
            const proof = await runNowCustody.reconcile(resolved.input);
            if (proof.disposition !== 'accepted' || proof.acknowledgement.occurrenceId !== acknowledgement.occurrenceId) throw new Error('runtime_unavailable');
            // Custody remains until the receiver acknowledges this exact tuple, so a
            // reply lost after commit is still recoverable across restart.
            return ProactiveReplySchema.parse({ schemaVersion: 7, id, kind: 'occurrence', value: acknowledgement });
          })()
          : request.operation === 'task_admit'
          ? ProactiveReplySchema.parse({ schemaVersion: 7, id, kind: 'task_summary', value: await taskCustody.confirm(request.input) })
          : ProactiveReplySchema.parse(await call(request));
        if (reply.id !== id || reply.kind !== 'error' && reply.kind !== PROACTIVE_REPLY_KINDS[operation] || Buffer.byteLength(JSON.stringify(reply)) > MAX_PROACTIVE_REPLY_BYTES) throw new Error('runtime_unavailable');
        return reply;
       } catch (error) {
        const code = ProactiveErrorSchema.safeParse(error instanceof Error ? error.message : '');
        return { schemaVersion: 7, id, kind: 'error', code: code.success ? code.data : 'runtime_unavailable' };
      }
    });
  }
  ipcMain.handle('wivyn:occurrence_get', async (event, ...args: unknown[]) => {
    let request: import('@wivyn/accord').OccurrenceGetRequest;
    try {
      trusted(event, args, true);
      if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_OCCURRENCE_BYTES) throw new Error();
      request = OccurrenceGetRequestSchema.parse(args[0]);
    } catch { throw new Error('invalid_input'); }
    try { return validateOccurrenceGetReply(await call(request), request); }
    catch { return { schemaVersion: 13, id: request.id, kind: 'error', code: 'runtime_unavailable' }; }
  });
  ipcMain.handle('wivyn:routine_page_filtered', async (event, ...args: unknown[]) => {
    let request: import('@wivyn/accord').RoutineFilteredRequest;
    try {
      trusted(event, args, true);
      if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_ROUTINE_FILTER_REQUEST_BYTES) throw new Error();
      request = RoutineFilteredRequestSchema.parse(args[0]);
    } catch { throw new Error('invalid_input'); }
    try { return validateRoutineFilteredReply(await call(request), request); }
    catch { return { schemaVersion: 11, id: request.id, kind: 'error', code: 'runtime_unavailable' }; }
  });
  ipcMain.handle('wivyn:inbox_page_filtered', async (event, ...args: unknown[]) => {
    let request: import('@wivyn/accord').InboxFilteredRequest;
    try {
      trusted(event, args, true);
      if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_INBOX_FILTER_REQUEST_BYTES) throw new Error();
      request = InboxFilteredRequestSchema.parse(args[0]);
    } catch { throw new Error('invalid_input'); }
    try { return validateInboxFilteredReply(await call(request), request); }
    catch { return { schemaVersion: 10, id: request.id, kind: 'error', code: 'runtime_unavailable' }; }
  });
  ipcMain.handle('wivyn:skill_instructions_get', async (event, ...args: unknown[]) => {
    // Preload supplies a complete, correlation-bound v9 envelope.
    let request: import('@wivyn/accord').SkillInstructionsRequest;
    try {
      trusted(event, args, true);
      if (Buffer.byteLength(JSON.stringify(args[0])) > MAX_SKILL_REQUEST_BYTES) throw new Error();
      request = SkillInstructionsRequestSchema.parse(args[0]);
    } catch { throw new Error('invalid_request'); }
    try { return validateSkillInstructionsReply(await call(request), request); }
    catch { return { schemaVersion: 9, id: request.id, kind: 'error', code: 'runtime_unavailable' }; }
  });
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
    if (pendingBroken || (__WIVYN_TEST__ && blockedConversation === conversationId)) throw new Error('runtime_unavailable');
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

      if (__WIVYN_TEST__ && beforeAdmission) throw new Error('runtime_unavailable');
      return privateValue({ schemaVersion: 1, id: randomUUID(), operation: 'submit', input });
    });
  });
  app.on('window-all-closed', () => { if (resident.status().availability !== 'tray') void resident.quit(); });
  // Every signal asks for the same graceful quit, so the Engine releases its data lock: a second Ctrl+C rejoins the
  // shutdown already under way instead of killing it, and closing the terminal (SIGHUP) quits rather than orphaning a window.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => { void resident.quit(); });

  await window.loadURL(APP_URL);
}
void app.whenReady().then(start).catch(async () => { worker?.kill(); await exited; app.exit(1); });
