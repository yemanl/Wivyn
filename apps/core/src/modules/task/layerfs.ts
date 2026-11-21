import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type LayerFSBinaries = {
  cli: string;
  daemon: string;
};

export type WorkspaceChange = {
  path: string;
  change: 'added' | 'modified' | 'removed';
};

async function isExecutable(filePath: string): Promise<boolean> {
  return access(filePath, constants.X_OK).then(() => true, () => false);
}

async function resolveBinary(envKey: string, name: string): Promise<string> {
  const candidates: string[] = [];
  const explicit = process.env[envKey]?.trim();
  if (explicit) candidates.push(explicit);

  // Packaged app bundles `node`, `layerfs`, and `layerfs-daemon` side by side in Contents/Resources/bin/.
  candidates.push(join(dirname(process.execPath), name));
  // Local development & test installs via `pnpm layerfs:build`.
  candidates.push(join(homedir(), '.wivyn', 'bin', name));

  for (const candidate of candidates) {
    if (await isExecutable(candidate)) return candidate;
  }

  throw new Error(
    `LayerFS binary "${name}" was not found (checked ${candidates.join(', ')}). `
    + 'Run `pnpm layerfs:build` to build and install LayerFS 2.0 binaries.',
  );
}

export async function resolveLayerFSBinaries(): Promise<LayerFSBinaries> {
  const [cli, daemon] = await Promise.all([
    resolveBinary('WIVYN_LAYERFS_BIN', 'layerfs'),
    resolveBinary('WIVYN_LAYERFS_DAEMON', 'layerfs-daemon'),
  ]);
  return { cli, daemon };
}

export class LayerFSClient {
  readonly homeDir: string;
  readonly binaries: LayerFSBinaries;

  constructor(homeDir: string, binaries: LayerFSBinaries) {
    this.homeDir = homeDir;
    this.binaries = binaries;
  }

  private async run<T>(args: readonly string[], timeoutMs = 120_000): Promise<T> {
    try {
      const { stdout } = await execFileAsync(this.binaries.cli, [...args], {
        env: { ...process.env, LAYERFS_HOME: this.homeDir },
        maxBuffer: 32 * 1024 * 1024,
        timeout: timeoutMs,
      });
      const text = stdout.trim();
      return (text ? JSON.parse(text) : {}) as T;
    } catch (error) {
      const err = error as { stdout?: string; stderr?: string; message?: string };
      const raw = (err.stdout || err.stderr || '').trim();
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as { error?: string; message?: string };
          if (parsed.message) {
            throw new Error(`layerfs ${args.slice(0, 2).join(' ')} failed (${parsed.error ?? 'Error'}): ${parsed.message}`);
          }
        } catch (parseErr) {
          if (parseErr instanceof Error && parseErr.message.startsWith('layerfs ')) throw parseErr;
        }
      }
      throw new Error(`layerfs ${args.slice(0, 2).join(' ')} failed: ${raw || err.message || String(error)}`);
    }
  }

  async initHome(): Promise<void> {
    await this.run(['home', 'init']);
    await this.run(['machine', 'update', 'native', '--daemon', this.binaries.daemon]);
  }

  async createStore(name: string): Promise<void> {
    await this.run(['store', 'create', name]);
  }

  async initProject(project: string, folder: string, timeoutMs = 300_000): Promise<{ commit: string }> {
    return this.run(['project', 'init', project, folder, '--timeout', String(timeoutMs)], timeoutMs + 10_000);
  }

  async forkBranch(project: string, branch: string, from = 'main'): Promise<{ commit: string }> {
    return this.run(['branch', 'fork', project, branch, from]);
  }

  async createSandbox(project: string, sandbox: string): Promise<void> {
    await this.run(['sandbox', 'create', project, sandbox]);
  }

  async mountWorkspace(sandbox: string, branch: string): Promise<{ workspace: string; path: string }> {
    return this.run(['workspace', 'mount', sandbox, branch]);
  }

  async workspaceStatus(workspace: string): Promise<{ changes: WorkspaceChange[] }> {
    const res = await this.run<{ changes?: WorkspaceChange[] }>(['workspace', 'status', workspace]);
    return { changes: res.changes ?? [] };
  }

  async commitWorkspace(workspace: string, message: string): Promise<{ commit?: string; unchanged?: boolean }> {
    return this.run(['workspace', 'commit', workspace, '-m', message]);
  }

  async unmountWorkspace(workspace: string, discard = true): Promise<void> {
    const args = ['workspace', 'unmount', workspace];
    if (discard) args.push('--discard');
    await this.run(args);
  }

  async removeSandbox(sandbox: string, force = true): Promise<void> {
    const args = ['sandbox', 'remove', sandbox];
    if (force) args.push('--force');
    await this.run(args);
  }
}
