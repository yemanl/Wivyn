import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, copyFile, cp, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { defaultChannelPaths, migrateLegacyCheckoutData } from './channels.js';
import { lockDataDirectory, lockDirectory, lockHomeDirectory } from './lock.js';

const execFileAsync = promisify(execFile);

export const PINNED_NODE_VERSION = 'v22.22.3';
export const OFFICIAL_NODE_22_22_3_ARM64_SHA256 = '5d9d3872911e2340a43b707962e68143de8a4e8d54628845c0c4f2de1fb7cd5c';

export type PackageChannel = 'stable' | 'nightly';

const MACHO_MAGIC_64_LE = 0xfeedfacf;
const MACHO_FAT_BE = 0xcafebabe;
const CPU_TYPE_ARM64 = 0x0100000c;

async function isMachOBinary(filePath: string): Promise<{ isMachO: boolean; isArm64: boolean }> {
  const handle = await open(filePath, 'r').catch(() => null);
  if (!handle) return { isMachO: false, isArm64: false };
  try {
    const header = Buffer.alloc(32);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead < 8) return { isMachO: false, isArm64: false };
    const magicLE = header.readUInt32LE(0);
    if (magicLE === MACHO_MAGIC_64_LE) {
      const cpuType = header.readUInt32LE(4);
      return { isMachO: true, isArm64: cpuType === CPU_TYPE_ARM64 };
    }
    const magicBE = header.readUInt32BE(0);
    if (magicBE === MACHO_FAT_BE && bytesRead >= 16) {
      const nfat = header.readUInt32BE(4);
      const count = Math.min(nfat, 8);
      const fatBuf = Buffer.alloc(8 + count * 20);
      await handle.read(fatBuf, 0, fatBuf.length, 0);
      for (let i = 0; i < count; i++) {
        const cpu = fatBuf.readUInt32BE(8 + i * 20);
        if (cpu === CPU_TYPE_ARM64) return { isMachO: true, isArm64: true };
      }
      return { isMachO: true, isArm64: false };
    }
    return { isMachO: false, isArm64: false };
  } finally {
    await handle.close();
  }
}

async function sha256File(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  return createHash('sha256').update(bytes).digest('hex');
}

export async function verifyNodeBinary(
  nodePath: string,
  expectedSha256: string = process.env.WIVYN_NODE_SHA256 ?? OFFICIAL_NODE_22_22_3_ARM64_SHA256,
): Promise<{ path: string; sha256: string; version: string }> {
  const resolved = resolve(nodePath);
  const info = await stat(resolved).catch(() => null);
  if (!info?.isFile()) throw new Error(`node_binary_missing:${resolved}`);

  const macho = await isMachOBinary(resolved);
  if (!macho.isMachO || !macho.isArm64) {
    throw new Error(`node_binary_not_arm64_macho:${resolved}`);
  }

  const digest = await sha256File(resolved);
  if (expectedSha256 !== 'skip' && digest.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw new Error(`node_binary_sha256_mismatch:expected=${expectedSha256},actual=${digest}`);
  }

  const { stdout } = await execFileAsync(resolved, ['--version'], { timeout: 5000 });
  const version = stdout.trim();
  if (version !== PINNED_NODE_VERSION) {
    throw new Error(`node_binary_version_mismatch:expected=${PINNED_NODE_VERSION},actual=${version}`);
  }
  return { path: resolved, sha256: digest, version };
}

export async function pruneDeployedCore(coreDir: string): Promise<void> {
  await rm(join(coreDir, 'src'), { recursive: true, force: true });
  await rm(join(coreDir, 'tsconfig.json'), { force: true });
  await rm(join(coreDir, 'tsconfig.build.json'), { force: true });

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const targetExists = await stat(fullPath).then(() => true, () => false);
        if (!targetExists) {
          await unlink(fullPath);
        }
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name === 'src' && fullPath.includes(`${sep}@wivyn${sep}`)) {
          await rm(fullPath, { recursive: true, force: true });
          continue;
        }
        await walk(fullPath);
      } else if (
        entry.name.endsWith('.test.js')
        || entry.name.endsWith('.test.d.ts')
        || entry.name.endsWith('.js.map')
        || entry.name.endsWith('.d.ts.map')
      ) {
        await unlink(fullPath);
      }
    }
  }

  await walk(coreDir);
}

export async function auditBundleClosure(appBundlePath: string): Promise<void> {
  const contentsRoot = await realpath(join(appBundlePath, 'Contents'));

  async function checkTree(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const targetReal = await realpath(fullPath).catch(() => null);
        if (!targetReal) throw new Error(`broken_bundle_symlink:${fullPath}`);
        if (targetReal !== contentsRoot && !targetReal.startsWith(contentsRoot + sep)) {
          throw new Error(`external_bundle_symlink:${fullPath}->${targetReal}`);
        }
        continue;
      }
      if (entry.isDirectory()) {
        await checkTree(fullPath);
      }
    }
  }

  await checkTree(contentsRoot);

  const requiredFiles = [
    'Resources/bin/node',
    'Resources/bin/layerfs',
    'Resources/bin/layerfs-daemon',
    'Resources/core/package.json',
    'Resources/core/dist/main.js',
    'Resources/core/node_modules/@wivyn/protocol/package.json',
    'Resources/core/node_modules/@wivyn/protocol/dist/index.js',
    'Resources/core/node_modules/@earendil-works/pi-ai/dist/providers/anthropic.models.js',
    'Resources/core/node_modules/@earendil-works/pi-ai/dist/api/anthropic-messages.js',
    'Resources/core/node_modules/@earendil-works/pi-ai/dist/api/openai-responses.js',
    'Resources/core/node_modules/@earendil-works/pi-ai/dist/api/google-generative-ai.lazy.js',
    'Resources/core/node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js',
  ];
  for (const rel of requiredFiles) {
    const target = join(contentsRoot, rel);
    const exists = await stat(target).then(s => s.isFile(), () => false);
    if (!exists) throw new Error(`missing_bundle_resource:${rel}`);
  }
}

export async function detectSigningIdentity(explicit?: string): Promise<{ identity: string; adHoc: boolean }> {
  const trimmed = explicit?.trim() || process.env.WIVYN_SIGN_IDENTITY?.trim();
  if (trimmed) {
    return { identity: trimmed, adHoc: trimmed === '-' };
  }
  try {
    const { stdout } = await execFileAsync('security', ['find-identity', '-v', '-p', 'codesigning'], { timeout: 5000 });
    const match = /"((?:Apple Development|Mac Developer):[^"]+)"/.exec(stdout);
    if (match?.[1]) {
      return { identity: match[1], adHoc: false };
    }
  } catch {
    /* fall back to ad-hoc below */
  }
  return { identity: '-', adHoc: true };
}

async function collectNestedMachOBinaries(dir: string, out: string[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await collectNestedMachOBinaries(fullPath, out);
    } else if (entry.isFile()) {
      const { isMachO } = await isMachOBinary(fullPath);
      if (isMachO) out.push(fullPath);
    }
  }
}

export async function signBundleInsideOut(appBundlePath: string, identity: string): Promise<void> {
  const nested: string[] = [];
  await collectNestedMachOBinaries(join(appBundlePath, 'Contents', 'Resources'), nested);
  await collectNestedMachOBinaries(join(appBundlePath, 'Contents', 'Frameworks'), nested);
  for (const binaryPath of nested) {
    await execFileAsync('codesign', ['--force', '--sign', identity, binaryPath], { timeout: 30_000 });
  }
  await execFileAsync('codesign', ['--force', '--sign', identity, appBundlePath], { timeout: 30_000 });
  await execFileAsync('codesign', ['--verify', '--deep', '--strict', appBundlePath], { timeout: 30_000 });
}

export async function stampBundleInfoPlist(
  appBundlePath: string,
  metadata: {
    marketingVersion: string;
    numericBuildVersion: string;
    channel: PackageChannel;
    gitSha: string;
    displayVersion: string;
  },
): Promise<void> {
  if (!/^\d+(?:\.\d+){0,2}$/.test(metadata.numericBuildVersion)) {
    throw new Error(`invalid_numeric_cfbundleversion:${metadata.numericBuildVersion}`);
  }
  const plist = join(appBundlePath, 'Contents', 'Info.plist');
  const setOrAdd = async (key: string, type: 'string' | 'bool', value: string) => {
    const setRes = await execFileAsync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} "${value}"`, plist]).then(() => true, () => false);
    if (!setRes) {
      await execFileAsync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} ${type} "${value}"`, plist]);
    }
  };
  await setOrAdd('CFBundleShortVersionString', 'string', metadata.marketingVersion);
  await setOrAdd('CFBundleVersion', 'string', metadata.numericBuildVersion);
  await setOrAdd('WivynChannel', 'string', metadata.channel);
  await setOrAdd('WivynGitSHA', 'string', metadata.gitSha);
  await setOrAdd('WivynDisplayVersion', 'string', metadata.displayVersion);
  await setOrAdd('WivynBundledCore', 'bool', 'true');
}

export async function isTargetAppRunning(bundleIdentifier: string, installedAppPath: string): Promise<boolean> {
  const lsapp = await execFileAsync('lsappinfo', ['find', `bundleid=${bundleIdentifier}`], { timeout: 3000 })
    .then(r => r.stdout.trim(), () => '');
  if (lsapp.includes('ASN:')) return true;

  const execDir = `${resolve(installedAppPath)}/Contents/MacOS/`;
  const pgrep = await execFileAsync('pgrep', ['-f', execDir], { timeout: 3000 })
    .then(r => r.stdout.trim(), () => '');
  return pgrep.length > 0;
}

/**
 * Installs a verified staged `.app` into `installDirectory` (`/Applications` by default) atomically on the destination
 * filesystem while holding the target channel's `install.lock`, `engine.lock` and `home.lock`.
 * Never touches or stops any other channel (installing `nightly` never affects a running `stable`).
 */
export async function installStagedApp(options: {
  stagedAppPath: string;
  channel: PackageChannel;
  installDirectory?: string;
  userHome?: string;
  legacyDataDirectory?: string;
  checkRunning?: (bundleIdentifier: string, destinationAppPath: string) => Promise<boolean>;
  beforeSwap?: () => Promise<void> | void;
}): Promise<{ installedPath: string }> {
  const installDir = resolve(options.installDirectory ?? '/Applications');
  const userHome = options.userHome ?? homedir();
  const channelPaths = defaultChannelPaths(options.channel, { userHome });
  const appName = options.channel === 'stable' ? 'Wivyn.app' : 'Wivyn Nightly.app';
  const bundleIdentifier = options.channel === 'stable' ? 'app.wivyn.Wivyn' : 'app.wivyn.Wivyn.nightly';
  const destinationPath = join(installDir, appName);

  await mkdir(installDir, { recursive: true });
  await mkdir(channelPaths.dataDirectory, { recursive: true, mode: 0o700 });
  await mkdir(channelPaths.home, { recursive: true, mode: 0o700 });

  const releaseInstall = await lockDirectory(channelPaths.dataDirectory, 'install.lock', `${options.channel} installer`);
  let releaseData: (() => Promise<void>) | undefined;
  let releaseHome: (() => Promise<void>) | undefined;
  try {
    const runningCheck = options.checkRunning ?? isTargetAppRunning;
    if (await runningCheck(bundleIdentifier, destinationPath)) {
      throw new Error(`target_app_running:${appName} (${bundleIdentifier}). Quit ${appName} before installing.`);
    }
    releaseData = await lockDataDirectory(channelPaths.dataDirectory);
    releaseHome = await lockHomeDirectory(channelPaths.home);
    if (await runningCheck(bundleIdentifier, destinationPath)) {
      throw new Error(`target_app_running:${appName} (${bundleIdentifier}). Quit ${appName} before installing.`);
    }

    if (options.channel === 'stable' && options.legacyDataDirectory) {
      // Release `engine.lock` briefly so `migrateLegacyCheckoutData` can take its own verified locks cleanly, then re-lock.
      await releaseData();
      releaseData = undefined;
      await migrateLegacyCheckoutData({
        legacyDataDirectory: options.legacyDataDirectory,
        stableDataDirectory: channelPaths.dataDirectory,
      });
      releaseData = await lockDataDirectory(channelPaths.dataDirectory);
    }

    const runId = randomUUID();
    const sameFsStage = join(installDir, `.${basename(appName)}.staging-${runId}`);
    const sameFsBackup = join(installDir, `.${basename(appName)}.backup-${runId}`);

    try {
      await cp(options.stagedAppPath, sameFsStage, { recursive: true, verbatimSymlinks: true });
      await execFileAsync('codesign', ['--verify', '--deep', '--strict', sameFsStage], { timeout: 30_000 });

      const hadExisting = await lstat(destinationPath).then(() => true, () => false);
      if (hadExisting) {
        await rename(destinationPath, sameFsBackup);
      }
      try {
        await options.beforeSwap?.();
        await rename(sameFsStage, destinationPath);
      } catch (swapError) {
        if (hadExisting) {
          await rename(sameFsBackup, destinationPath).catch(() => {});
        }
        throw swapError;
      }
      if (hadExisting) {
        await rm(sameFsBackup, { recursive: true, force: true }).catch(() => {});
      }
      return { installedPath: destinationPath };
    } finally {
      await rm(sameFsStage, { recursive: true, force: true }).catch(() => {});
      await rm(sameFsBackup, { recursive: true, force: true }).catch(() => {});
    }
  } finally {
    await releaseHome?.();
    await releaseData?.();
    await releaseInstall();
  }
}

export async function copyNodeBinaryIntoBundle(verifiedNodePath: string, appBundlePath: string): Promise<string> {
  const binDir = join(appBundlePath, 'Contents', 'Resources', 'bin');
  await mkdir(binDir, { recursive: true });
  const dest = join(binDir, 'node');
  await copyFile(verifiedNodePath, dest);
  await chmod(dest, 0o755);
  return dest;
}

export async function verifyLayerFSBinaries(
  sourceBinDir: string = join(homedir(), '.wivyn', 'bin'),
): Promise<{ cli: string; daemon: string }> {
  const cli = resolve(process.env.WIVYN_LAYERFS_BIN?.trim() || join(sourceBinDir, 'layerfs'));
  const daemon = resolve(process.env.WIVYN_LAYERFS_DAEMON?.trim() || join(sourceBinDir, 'layerfs-daemon'));
  for (const [label, filePath] of [['layerfs', cli], ['layerfs-daemon', daemon]] as const) {
    const info = await stat(filePath).catch(() => null);
    if (!info?.isFile()) {
      throw new Error(`layerfs_binary_missing:${label}:${filePath} (run \`pnpm layerfs:build\`)`);
    }
    const macho = await isMachOBinary(filePath);
    if (!macho.isMachO || !macho.isArm64) {
      throw new Error(`layerfs_binary_not_arm64_macho:${label}:${filePath}`);
    }
  }
  return { cli, daemon };
}

export async function copyLayerFSBinariesIntoBundle(
  binaries: { cli: string; daemon: string },
  appBundlePath: string,
): Promise<{ cli: string; daemon: string }> {
  const binDir = join(appBundlePath, 'Contents', 'Resources', 'bin');
  await mkdir(binDir, { recursive: true });
  const cliDest = join(binDir, 'layerfs');
  const daemonDest = join(binDir, 'layerfs-daemon');
  await copyFile(binaries.cli, cliDest);
  await copyFile(binaries.daemon, daemonDest);
  await chmod(cliDest, 0o755);
  await chmod(daemonDest, 0o755);
  return { cli: cliDest, daemon: daemonDest };
}
