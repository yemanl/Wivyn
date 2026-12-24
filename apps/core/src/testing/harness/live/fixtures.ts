import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { TestCore } from '../../core.js';

const execFileAsync = promisify(execFile);

export async function checkCache(project: string) {
  try {
    const { stdout } = await execFileAsync(process.execPath, ['check.mjs'], {
      cwd: project,
      timeout: 5_000,
    });
    return { ok: true, output: stdout.trim() };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string };
    return {
      ok: false,
      output: `${failed.stdout ?? ''}${failed.stderr ?? ''}`.trim(),
    };
  }
}

export async function cacheProject(root: string) {
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'cache.mjs'), "export const result = 'stale';\n");
  await writeFile(
    join(project, 'check.mjs'),
    "import { result } from './cache.mjs';\n" +
      "if (result !== 'recovered') { console.error('expected recovered, got ' + result); process.exit(1); }\n" +
      "console.log('VERIFIED');\n",
  );
  return project;
}

export async function setProject(core: TestCore, conversationId: string, project: string): Promise<void> {
  await core.conversations.update({ action: 'project', conversationId, cwd: project });
}
