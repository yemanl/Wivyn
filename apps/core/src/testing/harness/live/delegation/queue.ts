import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Delegation, Grade } from './types.js';
import { runQueueChecks } from './queue-checks.js';
import { PROJECT_PROMPT, writeProject } from './queue-project.js';

async function gradeProject(project: string): Promise<Grade> {
  const workspace = await mkdtemp(join(tmpdir(), 'wivyn-queue-grade-'));
  try {
    const checks = await runQueueChecks({ project, workspace });
    return { checks };
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

export const queue: Delegation = {
  id: 'queue',
  async prepare(project) {
    await writeProject(project);
    return {
      prompt: PROJECT_PROMPT,
      grade: () => gradeProject(project),
    };
  },
};
