/**
 * Self-contained macOS packager & staged installer (`pnpm app:stable`, `pnpm app:nightly`).
 * Embeds SHA-256-verified Node 22.22.3 + production ESM Core closure inside `.app/Contents/Resources/`,
 * stamps numeric CFBundleVersion + channel metadata, signs inside-out, verifies closure & signature,
 * and stages atomic installation into `/Applications` (or `--output <dir>` without installing).
 */
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  auditBundleClosure,
  copyLayerFSBinariesIntoBundle,
  copyNodeBinaryIntoBundle,
  detectSigningIdentity,
  installStagedApp,
  pruneDeployedCore,
  signBundleInsideOut,
  stampBundleInfoPlist,
  verifyLayerFSBinaries,
  verifyNodeBinary,
  type PackageChannel,
} from '../apps/core/src/runtime/packager.js';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '..');

function parseArgs(argv: readonly string[]): {
  channel: PackageChannel;
  installDir: string | null;
  outputDir: string | null;
} {
  let channel: PackageChannel = 'nightly';
  let installDir: string | null = '/Applications';
  let outputDir: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--channel' && argv[i + 1]) {
      const val = argv[++i];
      if (val !== 'stable' && val !== 'nightly') throw new Error(`Invalid --channel: ${val}`);
      channel = val;
    } else if (arg === '--install-dir' && argv[i + 1]) {
      installDir = resolve(argv[++i]!);
    } else if (arg === '--output' && argv[i + 1]) {
      outputDir = resolve(argv[++i]!);
      installDir = null;
    } else if (arg === '--no-install') {
      installDir = null;
    }
  }
  return { channel, installDir, outputDir };
}

function resolveSourceNodeCandidate(): string {
  if (process.env.WIVYN_PACKAGE_NODE?.trim()) return process.env.WIVYN_PACKAGE_NODE.trim();
  const pinnedFnm = join(homedir(), '.local/share/fnm/node-versions/v22.22.3/installation/bin/node');
  return pinnedFnm;
}

const { channel, installDir, outputDir } = parseArgs(process.argv.slice(2));
const configuration = channel === 'stable' ? 'Release' : 'Nightly';
const appBundleName = channel === 'stable' ? 'Wivyn.app' : 'Wivyn Nightly.app';

const verifiedNode = await verifyNodeBinary(resolveSourceNodeCandidate());
console.log(`Verified Node ${verifiedNode.version} arm64 (${verifiedNode.sha256.slice(0, 12)}…)`);
const verifiedLayerFS = await verifyLayerFSBinaries();
console.log(`Verified LayerFS binaries (${verifiedLayerFS.cli}, ${verifiedLayerFS.daemon})`);

// 1. Build workspace & Xcode target.
await execFileAsync('pnpm', ['build'], { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 });
await execFileAsync('xcodebuild', [
  '-project', 'apps/macos/Wivyn.xcodeproj',
  '-scheme', 'Wivyn',
  '-configuration', configuration,
  'build',
  '-quiet',
], { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 });

const { stdout: settingsOut } = await execFileAsync('xcodebuild', [
  '-project', 'apps/macos/Wivyn.xcodeproj',
  '-scheme', 'Wivyn',
  '-configuration', configuration,
  '-showBuildSettings',
], { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 });

let targetBuildDir = '';
let fullProductName = '';
for (const line of settingsOut.split('\n')) {
  const mDir = /^\s*TARGET_BUILD_DIR = (.+)$/.exec(line);
  if (mDir) targetBuildDir = mDir[1]!.trim();
  const mName = /^\s*FULL_PRODUCT_NAME = (.+)$/.exec(line);
  if (mName) fullProductName = mName[1]!.trim();
}
if (!targetBuildDir || !fullProductName) {
  throw new Error(`Failed to locate built ${configuration} product`);
}
const builtAppPath = join(targetBuildDir, fullProductName);

// 2. Assemble self-contained bundle in temporary staging workspace.
const scratchRoot = await mkdtemp(join(tmpdir(), `wivyn-pkg-${channel}-`));
const stagedAppPath = join(scratchRoot, appBundleName);

try {
  await cp(builtAppPath, stagedAppPath, { recursive: true, verbatimSymlinks: true });
  await copyNodeBinaryIntoBundle(verifiedNode.path, stagedAppPath);
  await copyLayerFSBinariesIntoBundle(verifiedLayerFS, stagedAppPath);

  const coreDest = join(stagedAppPath, 'Contents', 'Resources', 'core');
  await execFileAsync('pnpm', [
    '--filter', '@wivyn/core',
    'deploy', '--prod', '--legacy',
    coreDest,
  ], { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 });

  await pruneDeployedCore(coreDest);
  await auditBundleClosure(stagedAppPath);

  const [{ stdout: countOut }, { stdout: shaOut }] = await Promise.all([
    execFileAsync('git', ['rev-list', '--count', 'HEAD'], { cwd: repoRoot }),
    execFileAsync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: repoRoot }),
  ]);
  const numericBuildVersion = countOut.trim() || '1';
  const gitSha = shaOut.trim() || 'local';
  // The root package.json carries the release version, so a version bump does not miss the bundle.
  const { version: marketingVersion } = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8')) as { version: string };
  const ymd = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const displayVersion = channel === 'stable'
    ? marketingVersion
    : `${marketingVersion}-nightly.${ymd}.${gitSha}`;

  await stampBundleInfoPlist(stagedAppPath, {
    marketingVersion,
    numericBuildVersion,
    channel,
    gitSha,
    displayVersion,
  });

  const signing = await detectSigningIdentity();
  if (signing.adHoc) {
    console.warn('Warning: signing ad-hoc ("-"). macOS TCC directory and notification permissions may not persist across reinstalls.');
  } else {
    console.log(`Signing ${appBundleName} inside-out (${signing.adHoc ? 'ad-hoc' : 'Apple Development certificate'})…`);
  }
  await signBundleInsideOut(stagedAppPath, signing.identity);

  if (outputDir) {
    await mkdir(outputDir, { recursive: true });
    const outPath = join(outputDir, appBundleName);
    await rm(outPath, { recursive: true, force: true });
    await cp(stagedAppPath, outPath, { recursive: true, verbatimSymlinks: true });
    console.log(`Packaged ${appBundleName} (${displayVersion}) -> ${outPath}`);
  } else if (installDir) {
    const { installedPath } = await installStagedApp({
      stagedAppPath,
      channel,
      installDirectory: installDir,
      legacyDataDirectory: join(repoRoot, 'data'),
    });
    console.log(`Installed ${appBundleName} (${displayVersion}) -> ${installedPath}`);
  } else {
    console.log(`Verified staged ${appBundleName} (${displayVersion})`);
  }
} finally {
  await rm(scratchRoot, { recursive: true, force: true });
}
