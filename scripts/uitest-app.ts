/**
 * Shared UITest app builder and `cua-driver` preflight for `scripts/gui-smoke.ts` and `scripts/verify-app.ts`.
 * Uses a dedicated `-derivedDataPath` so the built `UITest` bundle sits at a known path without a second
 * `xcodebuild -showBuildSettings` invocation.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { resolveCuaBinary } from './cua.js';

const execFileAsync = promisify(execFile);

const UITEST_DERIVED_DATA = join(homedir(), 'Library/Developer/Xcode/DerivedData/Wivyn-UITest');
export const DEFAULT_UITEST_APP_PATH = join(UITEST_DERIVED_DATA, 'Build/Products/UITest/Wivyn.app');

/** Fails fast before compiling Xcode when the `cua-driver` daemon is offline. */
export async function ensureCuaDriverReady(): Promise<void> {
  const bin = resolveCuaBinary();
  try {
    await execFileAsync(bin, ['status'], { timeout: 5_000 });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `cua-driver daemon is not running (${detail.split('\n')[0]}). Start it with: cua-driver serve --no-automation-prompts`,
    );
  }
}

/** Builds (or reuses) the isolated `UITest` app bundle. */
export async function resolveUITestAppPath(options: { skipBuild?: boolean } = {}): Promise<string> {
  const override = process.env.WIVYN_GUI_SMOKE_APP;
  if (override && existsSync(override)) return override;
  if (options.skipBuild && existsSync(DEFAULT_UITEST_APP_PATH)) return DEFAULT_UITEST_APP_PATH;

  await execFileAsync(
    'xcodebuild',
    [
      '-project',
      'apps/macos/Wivyn.xcodeproj',
      '-scheme',
      'Wivyn',
      '-configuration',
      'UITest',
      '-derivedDataPath',
      UITEST_DERIVED_DATA,
      'build',
      '-quiet',
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );

  if (!existsSync(DEFAULT_UITEST_APP_PATH)) {
    throw new Error(`Expected built UITest app at ${DEFAULT_UITEST_APP_PATH}`);
  }
  return DEFAULT_UITEST_APP_PATH;
}
