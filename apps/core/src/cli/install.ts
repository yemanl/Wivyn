import { randomUUID } from 'node:crypto';
import { chmod, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export type CliWrapperOptions = {
  readonly nodePath: string;
  readonly cliScriptPath: string;
};

/**
 * Generates an executable POSIX shell wrapper locking both the absolute Node binary and the
 * repository's built `apps/core/dist/cli.js` path so `wivyn` works from any working directory.
 */
export function generateCliWrapper(options: CliWrapperOptions): string {
  const nodeQuoted = shellSingleQuote(resolve(options.nodePath));
  const scriptQuoted = shellSingleQuote(resolve(options.cliScriptPath));
  return [
    '#!/bin/sh',
    'set -eu',
    `NODE_BIN=${nodeQuoted}`,
    `CLI_SCRIPT=${scriptQuoted}`,
    'if [ ! -f "$CLI_SCRIPT" ]; then',
    '  echo "wivyn: built CLI entrypoint not found at $CLI_SCRIPT (run pnpm build)." >&2',
    '  exit 1',
    'fi',
    'exec "$NODE_BIN" "$CLI_SCRIPT" "$@"',
    '',
  ].join('\n');
}

export async function installCliWrapper(options: {
  readonly nodePath: string;
  readonly cliScriptPath: string;
  readonly installDir: string;
  readonly pathEnv?: string | undefined;
}): Promise<{
  readonly binPath: string;
  readonly nodePath: string;
  readonly cliScriptPath: string;
  readonly inPath: boolean;
}> {
  const nodePath = resolve(options.nodePath);
  const cliScriptPath = resolve(options.cliScriptPath);
  const installDir = resolve(options.installDir);
  const scriptInfo = await stat(cliScriptPath).catch(() => null);
  if (!scriptInfo?.isFile()) {
    throw new Error(`Built CLI entrypoint not found at ${cliScriptPath}. Run \`pnpm build\` first.`);
  }

  await mkdir(installDir, { recursive: true, mode: 0o755 });
  const binPath = join(installDir, 'wivyn');
  const tempPath = `${binPath}.tmp.${randomUUID()}`;
  const content = generateCliWrapper({ nodePath, cliScriptPath });
  try {
    await writeFile(tempPath, content, { mode: 0o755 });
    await chmod(tempPath, 0o755);
    await rename(tempPath, binPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }

  const pathEntries = (options.pathEnv ?? process.env.PATH ?? '')
    .split(':')
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => resolve(part));
  const inPath = pathEntries.includes(installDir);

  return { binPath, nodePath, cliScriptPath, inPath };
}
