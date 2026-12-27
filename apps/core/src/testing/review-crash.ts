import { writeSync } from 'node:fs';
import { openCore } from './core.js';
import { createReviewGate } from './harness/controls.js';

type CrashCheckpoint = 'cp1_candidate' | 'cp2_review_wait' | 'cp3_after_commit';

const checkpoint = process.argv[2] as CrashCheckpoint;
const root = process.argv[3]!;
const conversationId = process.argv[4]!;
const requestId = process.argv[5]!;
const continuation = process.argv[6]!;

function killAt(taskId: number): never {
  writeSync(1, `${JSON.stringify({ taskId })}\n`);
  process.kill(process.pid, 'SIGKILL');
  // Unreachable after SIGKILL; satisfies `never`.
  process.exit(99);
}

const gate = createReviewGate(
  ({ text }) =>
    text.includes('Checkpoint candidate') ? { label: checkpoint, mode: 'wait' } : undefined,
  {
    onReviewStart(taskId) {
      if (checkpoint === 'cp1_candidate') {
        killAt(taskId);
      }
    },
    onAfterReviewSleep(taskId) {
      if (checkpoint === 'cp2_review_wait') {
        killAt(taskId);
      }
    },
    onAfterReviewCommit(decision, taskId) {
      if (checkpoint === 'cp3_after_commit' && decision === 'continue') {
        killAt(taskId);
      }
    },
  },
);

const core = await openCore(root, {
  env: process.env,
  extra: [gate.module],
});

await core.conversations.submit({
  schemaVersion: 1,
  conversationId,
  requestId,
  message: 'Start checkpoint run.',
});

if (checkpoint === 'cp3_after_commit') {
  const handle = await gate.waitFor(undefined, { timeoutMs: 25_000 });
  await gate.decide(handle, { kind: 'continue', text: continuation });
}

// Wait briefly for the checkpoint's SIGKILL to fire; fail noisily if it never fires.
await new Promise(resolve => setTimeout(resolve, 15_000));
await core.close();
process.exit(2);
