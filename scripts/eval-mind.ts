import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCore } from '../apps/core/src/testing/core.js';
import { parseEvalModelEnv } from '../apps/core/src/testing/eval.js';
import { liveSmoke } from '../evals/mind/live/smoke.js';

const configured = parseEvalModelEnv(process.env);
const env = {
  WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: configured.baseUrl.href,
  WIVYN_MODEL_API: configured.api, WIVYN_MODEL_ID: configured.id, WIVYN_MODEL_API_KEY: configured.key,
};
for (const key of Object.keys(process.env)) {
  if (key.startsWith('WIVYN_MODEL_') || ['WIVYN_CHANNEL', 'WIVYN_DATA_DIRECTORY', 'WIVYN_WEB_API_KEY', 'WIVYN_OFF'].includes(key)) delete process.env[key];
}
const root = await mkdtemp(join(tmpdir(), 'wivyn-mind-live-'));
process.env.WIVYN_HOME = join(root, 'home');
try {
  const core = await openCore(root, { env });
  try {
    const results = await liveSmoke(core);
    console.log(JSON.stringify({ tier: 'live', scope: 'transport smoke only; scored C1 metrics use eval:mind:live:c1', results }, null, 2));
    if (results.some(result => result.statuses.some(status => status !== 'answered'))) process.exitCode = 1;
  } finally { await core.close(); }
} finally { await rm(root, { recursive: true, force: true }); }
