#!/usr/bin/env node
/**
 * Isolated macOS GUI verification harness for Wivyn (`verify-wivyn`).
 *
 * Launches the UITest bundle (`app.wivyn.Wivyn.uitest`) in background mode (zero focus steal)
 * with isolated temp home/data/cwd directories, drives real accessibility IDs via `cua-driver`,
 * captures real WindowServer screenshots + deterministic AX geometry probes, and cleanly quits
 * only the PID it launched while preserving the evidence directory.
 *
 * Usage:
 *   node .wivyn/skills/verify-wivyn/scripts/verify-wivyn.mjs --doctor
 *   node .wivyn/skills/verify-wivyn/scripts/verify-wivyn.mjs --journey core --out /tmp/verify-wivyn-run
 *   node .wivyn/skills/verify-wivyn/scripts/verify-wivyn.mjs --journey custom --click sidebar.mind --click mind.facet.memory
 */
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../../..');

function resolveCuaBinary() {
  const candidates = [
    process.env.CUA_DRIVER_PATH,
    join(homedir(), '.local/bin/cua-driver'),
    '/opt/homebrew/bin/cua-driver',
    '/usr/local/bin/cua-driver',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return 'cua-driver';
}

async function ensureWindowRecorderBinary() {
  const srcPath = join(__dirname, 'record-window.swift');
  const binPath = join(tmpdir(), 'wivyn-record-window');
  const needsBuild = !existsSync(binPath) || statSync(binPath).mtimeMs < statSync(srcPath).mtimeMs;
  if (needsBuild) {
    await execFileAsync('swiftc', ['-O', srcPath, '-o', binPath], { maxBuffer: 8 * 1024 * 1024 });
  }
  return binPath;
}

async function startWindowRecorder(wid, outFile) {
  const binPath = await ensureWindowRecorderBinary();
  return new Promise((resolveStart, rejectStart) => {
    const child = spawn(binPath, [String(wid), outFile], { stdio: ['ignore', 'pipe', 'pipe'] });
    let settled = false;
    let stderr = '';
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolveStart(child);
      }
    }, 3000);
    child.stdout.on('data', chunk => {
      if (!settled && String(chunk).includes('RECORDING_STARTED')) {
        settled = true;
        clearTimeout(timer);
        resolveStart(child);
      }
    });
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('exit', code => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectStart(new Error(`record-window exited early (${code}): ${stderr.trim()}`));
      }
    });
  });
}

async function stopWindowRecorder(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise(resolveStop => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolveStop();
    }, 8000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolveStop();
    });
    try { child.kill('SIGTERM'); } catch {
      clearTimeout(timer);
      resolveStop();
    }
  });
}

const cuaBin = resolveCuaBinary();

async function cua(command, payload) {
  const args = payload ? [command, JSON.stringify(payload)] : [command];
  const { stdout } = await execFileAsync(cuaBin, args, { maxBuffer: 16 * 1024 * 1024 });
  const parsed = JSON.parse(stdout);
  return parsed.structuredContent ?? parsed;
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const opts = {
    doctor: false,
    journey: 'core',
    clicks: [],
    design: true,
    rebuild: false,
    noBuild: false,
    record: false,
    look: null,
    conversation: null,
    videoFixture: null,
    waitMs: 450,
    outDir: join(tmpdir(), `verify-wivyn-${timestamp}`),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--doctor') opts.doctor = true;
    else if (arg === '--journey' && argv[i + 1]) opts.journey = argv[++i];
    else if (arg === '--click' && argv[i + 1]) opts.clicks.push(argv[++i]);
    else if (arg === '--out' && argv[i + 1]) opts.outDir = resolve(argv[++i]);
    else if (arg === '--design') opts.design = true;
    else if (arg === '--no-design') opts.design = false;
    else if (arg === '--rebuild') opts.rebuild = true;
    else if (arg === '--no-build') opts.noBuild = true;
    else if (arg === '--record') opts.record = true;
    else if (arg === '--look' && argv[i + 1]) opts.look = argv[++i];
    else if (arg === '--conversation' && argv[i + 1]) opts.conversation = argv[++i];
    else if (arg === '--video-fixture' && argv[i + 1]) opts.videoFixture = resolve(argv[++i]);
    else if (arg === '--wait-ms' && argv[i + 1]) opts.waitMs = Number(argv[++i]) || 450;
  }
  return opts;
}

async function newestSourceMtimeMs(dir) {
  let newest = 0;
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'DerivedData' || entry.name === 'build') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.name.endsWith('.swift') || entry.name.endsWith('.plist') || entry.name.endsWith('.pbxproj')) {
        const mt = statSync(full).mtimeMs;
        if (mt > newest) newest = mt;
      }
    }
  }
  await walk(dir);
  return newest;
}

async function resolveUITestApp({ rebuild, noBuild }) {
  if (process.env.WIVYN_GUI_SMOKE_APP && existsSync(process.env.WIVYN_GUI_SMOKE_APP)) {
    return { appPath: process.env.WIVYN_GUI_SMOKE_APP, builtNow: false, stale: false };
  }

  const { stdout } = await execFileAsync(
    'xcodebuild',
    [
      '-project', 'apps/macos/Wivyn.xcodeproj',
      '-scheme', 'Wivyn',
      '-configuration', 'UITest',
      '-showBuildSettings',
    ],
    { cwd: REPO_ROOT, maxBuffer: 16 * 1024 * 1024 },
  );

  let dir = '';
  let name = '';
  for (const line of stdout.split('\n')) {
    const mDir = /^\s*TARGET_BUILD_DIR = (.+)$/.exec(line);
    if (mDir) dir = mDir[1].trim();
    const mName = /^\s*FULL_PRODUCT_NAME = (.+)$/.exec(line);
    if (mName) name = mName[1].trim();
  }
  if (!dir || !name) throw new Error('Failed to locate UITest Wivyn.app build settings');
  const appPath = join(dir, name);
  const binPath = join(appPath, 'Contents/MacOS/Wivyn');

  const sourceMtime = await newestSourceMtimeMs(join(REPO_ROOT, 'apps/macos'));
  const binMtime = existsSync(binPath) ? statSync(binPath).mtimeMs : 0;
  const isMissing = !existsSync(binPath);
  const isStale = !isMissing && binMtime < sourceMtime;

  if (rebuild || (!noBuild && (isMissing || isStale))) {
    console.error(`[verify-wivyn] Building UITest bundle (${isMissing ? 'missing' : isStale ? 'stale' : 'forced'})...`);
    await execFileAsync(
      'xcodebuild',
      [
        '-project', 'apps/macos/Wivyn.xcodeproj',
        '-scheme', 'Wivyn',
        '-configuration', 'UITest',
        'build',
        '-quiet',
      ],
      { cwd: REPO_ROOT, maxBuffer: 16 * 1024 * 1024 },
    );
    return { appPath, builtNow: true, stale: false };
  }

  return { appPath, builtNow: false, stale: isStale };
}

function findTokenById(state, id, requireEnabled = false) {
  const snap = state.snapshot_id;
  const md = state.tree_markdown ?? '';
  if (!snap || !md) return null;
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`- \\[(\\d+)\\]([^\\n]*\\bid=${escaped}(?:\\s|\\]|$)[^\\n]*)`);
  const match = pattern.exec(md);
  if (!match) return null;
  if (requireEnabled && /\benabled=false\b|\bdisabled\b/.test(match[2])) return null;
  return `${snap}:${match[1]}`;
}

function parseFrame(f) {
  if (!f) return null;
  if (Array.isArray(f) && f.length >= 4) {
    return { x: Number(f[0]), y: Number(f[1]), w: Number(f[2]), h: Number(f[3]) };
  }
  if (typeof f === 'object') {
    const w = f.width ?? f.w;
    const h = f.height ?? f.h;
    const x = f.x ?? f.left ?? 0;
    const y = f.y ?? f.top ?? 0;
    if (typeof w === 'number' && typeof h === 'number') {
      return { x: Number(x), y: Number(y), w: Number(w), h: Number(h) };
    }
  }
  return null;
}

/**
 * Deterministic AX geometry & health probe over `cua-driver` structured `elements` (preferred)
 * with fallback to `tree_markdown`.
 */
function analyzeAxTree(state, windowBounds) {
  const md = state.tree_markdown ?? '';
  const structured = Array.isArray(state.elements) ? state.elements : null;
  const elements = [];
  const ids = [];

  if (structured) {
    for (const el of structured) {
      const idx = el.element_index ?? el.index ?? -1;
      const role = String(el.role ?? '');
      const id = el.identifier ?? el.ax_identifier ?? el.id ?? null;
      if (id) ids.push(id);
      const disabled = el.enabled === false;
      const rect = parseFrame(el.frame ?? el.bounds ?? el.rect);
      const hasPressAction = Array.isArray(el.actions) && el.actions.some(a => /press|click|confirm|showmenu|pick|increment|decrement/i.test(String(a)));
      const isGlobalMenu = /^AXMenuBar/i.test(role);
      const isStaticText = /^AXStaticText$/i.test(role);
      const isTrafficLight = role === 'AXButton' && !id && !el.label && rect && rect.w <= 18 && rect.h <= 18 && windowBounds && rect.y < windowBounds.y + 32 && rect.x < windowBounds.x + 90;
      const interactive = !isGlobalMenu && !isStaticText && !isTrafficLight && (hasPressAction || /button|checkbox|radio|switch|tab|textfield|textarea|popup|combobox|link|slider|toggle/i.test(role));
      elements.push({ idx, role, id, label: el.label ?? el.title ?? null, disabled, interactive, rect });
    }
    // Also collect any id= from tree_markdown in case structured omits ax_identifier
    for (const raw of md.split('\n')) {
      const idMatch = /\bid=([^\s\]]+)/.exec(raw);
      if (idMatch && !ids.includes(idMatch[1])) ids.push(idMatch[1]);
    }
  } else {
    for (const raw of md.split('\n')) {
      const m = /- \[(\d+)\]\s+(\S+)(.*)$/.exec(raw);
      if (!m) continue;
      const [, idx, role, rest] = m;
      const idMatch = /\bid=([^\s\]]+)/.exec(rest);
      const id = idMatch ? idMatch[1] : null;
      if (id) ids.push(id);
      const disabled = /\benabled=false\b|\bdisabled\b/.test(rest);
      const interactive = /button|checkbox|radio|switch|tab|textfield|textarea|popup|combobox|menuitem|link|slider|toggle/i.test(role);
      elements.push({ idx: Number(idx), role, id, label: null, disabled, interactive, rect: null });
    }
  }

  const interactiveNodes = elements.filter(e => e.interactive && !e.disabled);
  const withRect = interactiveNodes.filter(e => e.rect);
  const zeroSize = withRect.filter(e => e.rect.w <= 0 || e.rect.h <= 0);
  const undersized = withRect.filter(e => e.rect.w > 0 && e.rect.h > 0 && (e.rect.w < 24 || e.rect.h < 24));
  const liveWinRect = elements.find(e => e.role === 'AXWindow' && e.rect)?.rect;
  const effectiveBounds = liveWinRect
    ? { x: liveWinRect.x, y: liveWinRect.y, width: liveWinRect.w, height: liveWinRect.h }
    : windowBounds;
  let clipped = [];
  if (effectiveBounds && typeof effectiveBounds.x === 'number' && typeof effectiveBounds.width === 'number') {
    const wx1 = effectiveBounds.x;
    const wy1 = effectiveBounds.y;
    const wx2 = effectiveBounds.x + effectiveBounds.width;
    const wy2 = effectiveBounds.y + effectiveBounds.height;
    clipped = withRect.filter(e => {
      const r = e.rect;
      if (r.w <= 0 || r.h <= 0) return false;
      return r.x + r.w < wx1 + 1 || r.x > wx2 - 1 || r.y + r.h < wy1 + 1 || r.y > wy2 - 1;
    });
  }

  return {
    totalElements: elements.length,
    identifiedCount: ids.length,
    uniqueIds: [...new Set(ids)],
    interactiveCount: interactiveNodes.length,
    measuredRectCount: withRect.length,
    zeroSizeCount: zeroSize.length,
    zeroSize: zeroSize.slice(0, 40).map(e => ({ idx: e.idx, role: e.role, id: e.id, label: e.label, rect: e.rect })),
    undersizedCount: undersized.length,
    undersized: undersized.slice(0, 40).map(e => ({ idx: e.idx, role: e.role, id: e.id, label: e.label, rect: e.rect })),
    clippedCount: clipped.length,
    clipped: clipped.slice(0, 40).map(e => ({ idx: e.idx, role: e.role, id: e.id, label: e.label, rect: e.rect })),
  };
}

function buildSteps(opts) {
  if (opts.doctor) {
    return [
      {
        name: '00-doctor',
        screenId: 'conversation-window',
        clickId: null,
        expectIds: ['sidebar.wivyn', 'sidebar.ownerDock'],
      },
    ];
  }
  if (opts.journey === 'custom') {
    const steps = [{ name: '01-initial', screenId: 'conversation-window', clickId: null, expectIds: [] }];
    opts.clicks.forEach((id, i) => {
      steps.push({
        name: `${String(i + 2).padStart(2, '0')}-click-${id.replace(/[^a-zA-Z0-9._-]/g, '_')}`,
        screenId: 'custom',
        clickId: id,
        expectIds: [],
      });
    });
    return steps;
  }
  if (opts.journey === 'mind') {
    return [
      { name: '01-conversation-before', screenId: 'conversation-window', clickId: null, expectIds: ['sidebar.wivyn', 'sidebar.ownerDock'] },
      { name: '02-owner-dock-open', screenId: 'conversation-window', clickId: 'sidebar.ownerDock', expectIds: ['sidebar.mind', 'sidebar.settings'] },
      { name: '03-mind-default', screenId: 'mind-page', clickId: 'sidebar.mind', expectIds: ['mind.facet.thread', 'mind.facet.memory', 'mind.facet.prune'] },
      { name: '04-mind-memory', screenId: 'mind-page', clickId: 'mind.facet.memory', expectIds: ['mind.facet.memory'] },
      { name: '05-mind-prune', screenId: 'mind-page', clickId: 'mind.facet.prune', expectIds: ['mind.facet.prune'] },
    ];
  }
  if (opts.journey === 'settings') {
    return [
      { name: '01-conversation-before', screenId: 'conversation-window', clickId: null, expectIds: ['sidebar.wivyn', 'sidebar.ownerDock'] },
      { name: '02-owner-dock-open', screenId: 'conversation-window', clickId: 'sidebar.ownerDock', expectIds: ['sidebar.settings'] },
      { name: '03-settings-default', screenId: 'settings-page', clickId: 'sidebar.settings', expectIds: ['settings.back'] },
      { name: '04-settings-back', screenId: 'conversation-window', clickId: 'settings.back', expectIds: ['sidebar.ownerDock'] },
    ];
  }
  if (opts.journey === 'video') {
    return [
      {
        name: '01-video-paused',
        screenId: 'conversation-window',
        clickId: null,
        waitId: 'prose.video.playPause',
        expectIds: ['prose.video.centerPlay', 'prose.video.playPause', 'prose.video.scrubber', 'prose.video.speed', 'prose.video.mute', 'prose.video.expand'],
        pauseAfterMs: 450,
      },
      {
        name: '02-video-playing',
        screenId: 'conversation-window',
        clickId: 'prose.video.playPause',
        expectIds: ['prose.video.playPause', 'prose.video.scrubber'],
        pauseAfterMs: 700,
      },
      {
        name: '03-video-speed',
        screenId: 'conversation-window',
        clickId: 'prose.video.speed',
        expectIds: ['prose.video.speed'],
        pauseAfterMs: 450,
      },
      {
        name: '04-video-muted',
        screenId: 'conversation-window',
        clickId: 'prose.video.mute',
        expectIds: ['prose.video.mute'],
        pauseAfterMs: 450,
      },
      {
        name: '05-video-lightbox',
        screenId: 'video-lightbox',
        clickId: 'prose.video.expand',
        targetNewWindow: true,
        expectIds: ['videoLightbox.close', 'prose.video.playPause', 'prose.video.scrubber', 'prose.video.collapse'],
        pauseAfterMs: 650,
      },
      {
        name: '06-video-after-lightbox',
        screenId: 'conversation-window',
        clickId: 'videoLightbox.close',
        clickInActiveWindow: true,
        returnToMainWindow: true,
        expectIds: ['prose.video.playPause'],
        pauseAfterMs: 450,
      },
      {
        name: '07-video-pure-autohide',
        screenId: 'conversation-window',
        clickId: null,
        expectIds: ['transcript.wivyn'],
        forbidIds: ['prose.video.playPause', 'prose.video.speed'],
        pauseAfterMs: 2500,
      },
    ];
  }
  // Default: 'core' — covers all 3 screens in .wivyn/feature-map.json via Owner Dock
  return [
    { name: '01-conversation', screenId: 'conversation-window', clickId: null, expectIds: ['sidebar.wivyn', 'sidebar.ownerDock'] },
    { name: '02-owner-dock-mind', screenId: 'conversation-window', clickId: 'sidebar.ownerDock', expectIds: ['sidebar.mind', 'sidebar.settings'] },
    { name: '03-mind', screenId: 'mind-page', clickId: 'sidebar.mind', expectIds: ['mind.facet.thread'] },
    { name: '04-owner-dock-settings', screenId: 'mind-page', clickId: 'sidebar.ownerDock', expectIds: ['sidebar.settings'] },
    { name: '05-settings', screenId: 'settings-page', clickId: 'sidebar.settings', expectIds: ['settings.back'] },
    { name: '06-return-conversation', screenId: 'conversation-window', clickId: 'settings.back', expectIds: ['sidebar.ownerDock'] },
  ];
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const session = `verify-wivyn-${randomUUID().slice(0, 8)}`;
  const startedAt = Date.now();

  await mkdir(opts.outDir, { recursive: true });
  const tempRoot = await mkdtemp(join(tmpdir(), 'verify-wivyn-isolated-'));
  const homeDir = join(tempRoot, 'home');
  const dataDir = join(tempRoot, 'data');
  const cwdDir = join(tempRoot, 'cwd');
  await Promise.all([
    mkdir(homeDir, { recursive: true }),
    mkdir(dataDir, { recursive: true }),
    mkdir(cwdDir, { recursive: true }),
  ]);

  let pid = 0;
  let windowId = 0;
  let activeWindowId = 0;
  let windowBounds = null;
  let activeWindowBounds = null;
  let recorderChild = null;
  let lightboxRecorderChild = null;
  let lightboxVideoPath = null;
  let exitCode = 0;

  const report = {
    session,
    mode: opts.doctor ? 'doctor' : `journey:${opts.journey}`,
    designMode: opts.design,
    recordVideo: opts.record,
    videoPath: null,
    evidenceDir: opts.outDir,
    build: null,
    launch: null,
    steps: [],
    cleanup: null,
    ok: false,
  };

  async function readWindow({ screenshotPath = null, treeFormat = 'markdown', targetWin = activeWindowId || windowId } = {}) {
    const payload = {
      pid,
      window_id: targetWin,
      include_screenshot: Boolean(screenshotPath),
      tree_format: treeFormat,
      max_elements: 600,
      timeout_ms: 4000,
      session,
    };
    if (screenshotPath) {
      payload.screenshot_out_file = screenshotPath;
      // Cap long edge at 1800px so Retina captures stay crisp AND within vision-tool 2000px limits
      payload.max_image_dimension = 1800;
    }
    const state = await cua('get_window_state', payload);
    if (state.degraded && (state.degraded_reason?.includes('ax_window_unresolved') || state.degraded_reason?.includes('screen_locked'))) {
      throw new Error(`cua_background_space_unavailable: ${state.degraded_reason}`);
    }
    return state;
  }

  async function waitForId(id, requireEnabled = false, timeoutMs = 8000, targetWin = activeWindowId || windowId) {
    const deadline = Date.now() + timeoutMs;
    let lastState = {};
    while (Date.now() < deadline) {
      try {
        lastState = await readWindow({ targetWin });
      } catch (err) {
        if (err instanceof Error && err.message.includes('ax_window_unresolved')) {
          await sleep(200);
          continue;
        }
        throw err;
      }
      const token = findTokenById(lastState, id, requireEnabled);
      if (token) return { state: lastState, token };
      await sleep(200);
    }
    throw new Error(`Timed out waiting for id=${id} (enabled=${requireEnabled})`);
  }

  async function clickId(id, targetWin = activeWindowId || windowId) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { token } = await waitForId(id, true, 8000, targetWin);
      try {
        await cua('click', {
          target: { kind: 'window', pid, window_id: targetWin },
          element_token: token,
          session,
        });
        return;
      } catch (err) {
        const msg = String(err?.message ?? err);
        await sleep(220);
        const postState = await readWindow({ targetWin }).catch(() => null);
        if (postState && !findTokenById(postState, id, false)) {
          return;
        }
        if (attempt < 2 && (msg.includes('-25200') || msg.includes('stale') || msg.includes('element_disabled'))) {
          continue;
        }
        throw err;
      }
    }
  }

  try {
    const buildInfo = await resolveUITestApp({ rebuild: opts.rebuild, noBuild: opts.noBuild });
    report.build = buildInfo;

    const extraArgs = [
      '-design', opts.design ? 'YES' : 'NO',
      '-ApplePersistenceIgnoreState', 'YES',
      '-wivynHome', homeDir,
      '-wivynDataDirectory', dataDir,
      '-wivynCwd', cwdDir,
      '-wivynNode', process.execPath,
    ];
    if (opts.look) extraArgs.push('-look', opts.look);
    if (opts.conversation !== null) extraArgs.push('-conversation', String(opts.conversation));
    else if (opts.journey === 'video') extraArgs.push('-conversation', '6');
    if (opts.videoFixture) extraArgs.push('-videoFixture', opts.videoFixture);

    const launched = await cua('launch_app', {
      name: buildInfo.appPath,
      creates_new_application_instance: true,
      additional_arguments: extraArgs,
      session,
    });
    pid = launched.pid;

    for (let i = 0; i < 45; i++) {
      const res = await cua('list_windows', { pid, session });
      if (res.windows?.[0]?.window_id) {
        windowId = res.windows[0].window_id;
        activeWindowId = windowId;
        windowBounds = res.windows[0].bounds ?? res.windows[0].frame ?? null;
        activeWindowBounds = windowBounds;
        break;
      }
      await sleep(150);
    }
    if (!windowId) throw new Error(`Timed out waiting for Wivyn UITest window (pid ${pid})`);

    report.launch = {
      pid,
      windowId,
      windowBounds,
      readyMs: Date.now() - startedAt,
    };

    // Wait for initial UI root to settle
    await waitForId('sidebar.ownerDock', false, 10_000);
    await sleep(opts.waitMs);

    if (opts.record && !opts.doctor) {
      const recFile = join(opts.outDir, 'recording.mp4');
      recorderChild = await startWindowRecorder(windowId, recFile);
      report.videoPath = recFile;
      await sleep(300);
    }

    const steps = buildSteps(opts);
    let prevIds = new Set();

    for (const step of steps) {
      const stepStart = Date.now();
      if (step.waitId) {
        await waitForId(step.waitId, false, 10_000, activeWindowId);
      }
      if (step.clickId) {
        const clickWin = step.clickInActiveWindow ? activeWindowId : windowId;
        await clickId(step.clickId, clickWin);
        if (step.targetNewWindow) {
          for (let i = 0; i < 25; i++) {
            const list = await cua('list_windows', { pid, session });
            const extra = (list.windows ?? []).find(w => w.window_id && w.window_id !== windowId);
            if (extra) {
              activeWindowId = extra.window_id;
              activeWindowBounds = extra.bounds ?? extra.frame ?? null;
              if (opts.record && !lightboxRecorderChild) {
                lightboxVideoPath = join(opts.outDir, 'lightbox-recording.mp4');
                lightboxRecorderChild = await startWindowRecorder(activeWindowId, lightboxVideoPath).catch(() => null);
                if (lightboxRecorderChild) report.lightboxVideoPath = lightboxVideoPath;
              }
              break;
            }
            await sleep(150);
          }
        } else if (step.returnToMainWindow) {
          if (lightboxRecorderChild) {
            await stopWindowRecorder(lightboxRecorderChild);
            lightboxRecorderChild = null;
          }
          activeWindowId = windowId;
          activeWindowBounds = windowBounds;
        }
        await sleep(step.pauseAfterMs ?? opts.waitMs);
      } else if (step.pauseAfterMs) {
        await sleep(step.pauseAfterMs);
      }

      const screenshotPath = opts.doctor ? null : join(opts.outDir, `${step.name}.png`);
      const axPath = join(opts.outDir, `${step.name}.ax.md`);

      const state = await readWindow({ screenshotPath, treeFormat: 'both', targetWin: activeWindowId });
      const probe = analyzeAxTree(state, activeWindowBounds);

      const missingExpectedIds = step.expectIds.filter(id => !probe.uniqueIds.includes(id));
      const unexpectedForbiddenIds = (step.forbidIds ?? []).filter(id => probe.uniqueIds.includes(id));
      const currIds = new Set(probe.uniqueIds);
      const addedIds = [...currIds].filter(id => !prevIds.has(id));
      const removedIds = [...prevIds].filter(id => !currIds.has(id));
      prevIds = currIds;

      await writeFile(axPath, state.tree_markdown ?? '(empty)\n', 'utf8');

      const stepOk =
        !state.degraded &&
        probe.totalElements > 0 &&
        missingExpectedIds.length === 0 &&
        unexpectedForbiddenIds.length === 0 &&
        probe.zeroSizeCount === 0;

      if (!stepOk) exitCode = 1;

      report.steps.push({
        name: step.name,
        screenId: step.screenId,
        clicked: step.clickId,
        ok: stepOk,
        degraded: Boolean(state.degraded),
        degradedReason: state.degraded_reason ?? null,
        missingExpectedIds,
        unexpectedForbiddenIds,
        delta: { addedCount: addedIds.length, removedCount: removedIds.length, addedSample: addedIds.slice(0, 12), removedSample: removedIds.slice(0, 12) },
        probe,
        artifacts: {
          screenshot: opts.doctor ? null : screenshotPath,
          axTree: axPath,
        },
        elapsedMs: Date.now() - stepStart,
      });
    }

    report.ok = exitCode === 0;
  } catch (err) {
    exitCode = 1;
    report.error = err instanceof Error ? err.message : String(err);
    report.ok = false;
  } finally {
    if (lightboxRecorderChild) {
      await stopWindowRecorder(lightboxRecorderChild).catch(() => {});
    }
    if (recorderChild) {
      await stopWindowRecorder(recorderChild).catch(() => {});
    }
    let exitedCleanly = true;
    if (pid && windowId) {
      await cua('hotkey', {
        target: { kind: 'window', pid, window_id: windowId },
        keys: ['cmd', 'q'],
        session,
      }).catch(() => {});
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && alive(pid)) {
        await sleep(150);
      }
      if (alive(pid)) {
        exitedCleanly = false;
        try { process.kill(pid, 'SIGTERM'); } catch {}
        await sleep(300);
      }
    }
    await cua('end_session', { session }).catch(() => {});
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {});

    report.cleanup = {
      pid,
      exitedCleanly,
      stillAlive: alive(pid),
      tempRemoved: !existsSync(tempRoot),
      evidencePreserved: existsSync(opts.outDir),
    };

    const reportPath = join(opts.outDir, 'probe-report.json');
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({ ok: report.ok, reportPath, evidenceDir: opts.outDir, videoPath: report.videoPath, cleanup: report.cleanup, steps: report.steps.map(s => ({ name: s.name, ok: s.ok, totalElements: s.probe.totalElements, zeroSize: s.probe.zeroSizeCount, undersized: s.probe.undersizedCount, clipped: s.probe.clippedCount, missingExpectedIds: s.missingExpectedIds })) }, null, 2));
  }

  process.exit(exitCode);
}

main();
