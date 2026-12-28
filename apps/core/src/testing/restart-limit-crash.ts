import { GenerationTask } from '@earendil-works/pi-durable';
import { defineModule } from '../runtime/module.js';
import { gateway, openCore, streamed } from './core.js';
import { createReviewGate, createSettingsOverride } from './harness/controls.js';
import { submission } from './harness/support.js';

const [root, stage] = process.argv.slice(2);
const observer = defineModule(ctx => ({
  name: 'review-crash-observer',
  start() {
    ctx.harness().observeCommits({
      advance({ changes }) {
        for (const change of changes) {
          if (stage === 'review' && change.type === 'task' && change.value.kind === 'wivyn.eval.review' &&
              change.value.state.status === 'running') {
            process.kill(process.pid, 'SIGKILL');
          }
          if (stage === 'yield' && change.type === 'task' && change.value.kind === GenerationTask.definition.name &&
              change.value.state.status === 'running' &&
              (change.value.state.checkpoint as { phase?: string }).phase === 'yield') {
            process.kill(process.pid, 'SIGKILL');
          }
          if (stage === 'done' && change.type === 'submission' && change.value.status === 'done') {
            process.kill(process.pid, 'SIGKILL');
          }
        }
      },
      end() {},
    });
  },
}));
const gate = createReviewGate(() => ({ label: 'crash', mode: 'accept' }));
const server = await gateway((_body, response) => {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(streamed('Candidate before restart limit.'));
});
const core = await openCore(root!, {
  env: server.env(),
  extra: [observer, gate.module, createSettingsOverride({ restartLimit: 1 })],
});
if (stage !== 'done') await core.conversations.submit(submission(await core.root(), 'Review this answer.'));
setTimeout(() => process.exit(2), 10000);
