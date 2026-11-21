/**
 * Builds pinned LayerFS 2.0 (`layerfs` CLI + `layerfs-daemon`) from source and installs them into `~/.wivyn/bin/`.
 * Used by local development/tests and as the input binaries for `pnpm app:stable` / `pnpm app:nightly`.
 */
import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const REPO_URL = 'https://github.com/Ephemeral-AI-Lab/layerfs.git';
const BRANCH = 'layerfs_v2_0_0';
const PINNED_COMMIT = 'ed91189';

function parseOutputDir(argv: readonly string[]): string {
  const idx = argv.indexOf('--out');
  if (idx !== -1 && argv[idx + 1]) return resolve(argv[idx + 1]!);
  return join(homedir(), '.wivyn', 'bin');
}

const outDir = parseOutputDir(process.argv.slice(2));
const scratch = await mkdtemp(join(tmpdir(), 'wivyn-layerfs-build-'));
const srcDir = join(scratch, 'layerfs');

try {
  console.log(`Cloning ${REPO_URL} (${BRANCH} @ ${PINNED_COMMIT})...`);
  await execFileAsync('git', ['clone', '--depth', '1', '--single-branch', '-b', BRANCH, REPO_URL, srcDir], {
    maxBuffer: 16 * 1024 * 1024,
  });

  const { stdout: head } = await execFileAsync('git', ['-C', srcDir, 'rev-parse', '--short', 'HEAD']);
  console.log(`Building layerfs-cli and layerfs-daemon (${head.trim()})...`);
  await execFileAsync('cargo', ['build', '--release', '-p', 'layerfs-cli', '-p', 'layerfs-daemon'], {
    cwd: srcDir,
    maxBuffer: 32 * 1024 * 1024,
  });

  await mkdir(outDir, { recursive: true, mode: 0o755 });
  for (const name of ['layerfs', 'layerfs-daemon'] as const) {
    const dest = join(outDir, name);
    await copyFile(join(srcDir, 'target', 'release', name), dest);
    await chmod(dest, 0o755);
  }
  console.log(`Installed layerfs and layerfs-daemon into ${outDir}`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
