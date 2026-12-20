/**
 * Reusable background GUI inspection CLI (`pnpm verify:app`) powered by `cua-driver`.
 * Launches an isolated `UITest` build of Wivyn in background mode (zero focus steal),
 * optionally clicks through a sequence of Swift accessibility IDs,
 * dumps the accessibility tree and/or captures a PNG screenshot, then cleanly quits.
 *
 * Examples:
 *   pnpm verify:app -- --design --snapshot-tree
 *   pnpm verify:app -- --design --click sidebar.mind --screenshot /tmp/mind.png
 */
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { cua, driver } from './cua.js';
import { ensureCuaDriverReady, resolveUITestAppPath } from './uitest-app.js';

type CliOptions = {
  design: boolean;
  skipBuild: boolean;
  clicks: string[];
  snapshotTree: boolean;
  screenshotPath: string | null;
  waitMs: number;
};

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    design: false,
    skipBuild: false,
    clicks: [],
    snapshotTree: false,
    screenshotPath: null,
    waitMs: 500,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--design') {
      options.design = true;
    } else if (arg === '--skip-build') {
      options.skipBuild = true;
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

const options = parseArgs(process.argv.slice(2));
await ensureCuaDriverReady();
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
  const appPath = await resolveUITestAppPath({ skipBuild: options.skipBuild });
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
