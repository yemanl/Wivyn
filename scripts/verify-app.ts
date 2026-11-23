/**
 * Reusable background GUI inspection CLI (`pnpm verify:app`) powered by `cua-driver`.
 * Launches an isolated `UITest` build of Wivyn in background mode (zero focus steal),
 * optionally clicks through a sequence of accessibility IDs from `docs/FEATURE-MAP.md`,
 * dumps the accessibility tree and/or captures a PNG screenshot, then cleanly quits.
 *
 * Examples:
 *   pnpm verify:app -- --design --snapshot-tree
 *   pnpm verify:app -- --design --click sidebar.mind --screenshot /tmp/mind.png
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { cua, driver } from './cua.js';

const execFileAsync = promisify(execFile);

type CliOptions = {
  design: boolean;
  clicks: string[];
  snapshotTree: boolean;
  screenshotPath: string | null;
  waitMs: number;
};

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    design: false,
    clicks: [],
    snapshotTree: false,
    screenshotPath: null,
    waitMs: 500,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--design') {
      options.design = true;
    } else if (arg === '--snapshot-tree') {
      options.snapshotTree = true;
    } else if (arg === '--click' && argv[i + 1]) {
      options.clicks.push(argv[++i]!);
    } else if (arg === '--screenshot' && argv[i + 1]) {
      options.screenshotPath = argv[++i]!;
    } else if (arg === '--wait-ms' && argv[i + 1]) {
      options.waitMs = Number(argv[++i]) || 500;
    }
  }
  return options;
}

async function resolveUITestAppPath(): Promise<string> {
  if (process.env.WIVYN_GUI_SMOKE_APP && existsSync(process.env.WIVYN_GUI_SMOKE_APP)) {
    return process.env.WIVYN_GUI_SMOKE_APP;
  }
  await execFileAsync(
    'xcodebuild',
    [
      '-project',
      'apps/macos/Wivyn.xcodeproj',
      '-scheme',
      'Wivyn',
      '-configuration',
      'UITest',
      'build',
      '-quiet',
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const { stdout } = await execFileAsync(
    'xcodebuild',
    [
      '-project',
      'apps/macos/Wivyn.xcodeproj',
      '-scheme',
      'Wivyn',
      '-configuration',
      'UITest',
      '-showBuildSettings',
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  let dir = '';
  let name = '';
  for (const line of stdout.split('\n')) {
    const mDir = /^\s*TARGET_BUILD_DIR = (.+)$/.exec(line);
    if (mDir) dir = mDir[1]!.trim();
    const mName = /^\s*FULL_PRODUCT_NAME = (.+)$/.exec(line);
    if (mName) name = mName[1]!.trim();
  }
  if (!dir || !name) throw new Error('Failed to locate built UITest Wivyn.app');
  return join(dir, name);
}

const options = parseArgs(process.argv.slice(2));
const session = `wivyn-verify-${randomUUID().slice(0, 8)}`;
const { readWindow, clickId, quitAppCleanly } = driver(session);
const tempRoot = await mkdtemp(join(tmpdir(), 'wivyn-verify-app-'));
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
try {
  const appPath = await resolveUITestAppPath();
  const launched = await cua<{ pid: number }>('launch_app', {
    name: appPath,
    creates_new_application_instance: true,
    additional_arguments: [
      '-design',
      options.design ? 'YES' : 'NO',
      '-ApplePersistenceIgnoreState',
      'YES',
      '-wivynHome',
      homeDir,
      '-wivynDataDirectory',
      dataDir,
      '-wivynCwd',
      cwdDir,
      '-wivynNode',
      process.execPath,
    ],
    session,
  });
  pid = launched.pid;

  for (let i = 0; i < 40; i++) {
    const res = await cua<{ windows?: { window_id: number }[] }>('list_windows', { pid, session });
    if (res.windows?.[0]?.window_id) {
      windowId = res.windows[0].window_id;
      break;
    }
    await sleep(150);
  }
  if (!windowId) throw new Error(`Timed out waiting for Wivyn window (pid ${pid})`);

  for (const id of options.clicks) {
    await clickId(pid, windowId, id, 8_000);
    await sleep(250);
  }
  if (options.waitMs > 0) await sleep(options.waitMs);

  if (options.screenshotPath) {
    await cua('screenshot', {
      target: { kind: 'window', pid, window_id: windowId },
      output_path: options.screenshotPath,
      session,
    });
    console.log(`Saved screenshot: ${options.screenshotPath}`);
  }

  if (options.snapshotTree || !options.screenshotPath) {
    const state = await readWindow(pid, windowId);
    console.log(state.tree_markdown ?? '(empty accessibility tree)');
  }
} finally {
  if (pid && windowId) await quitAppCleanly(pid, windowId).catch(() => {});
  await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}
