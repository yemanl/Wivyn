// Test-only process host: real Engine, provider, Harness and SQLite; no tool substitution.
import { openAgent } from '../agent.js';
import { providerFromEnvironment } from '../provider.js';
import { SubmissionSchema } from '@wivyn/contracts';
const agent = await openAgent({ dataDirectory: process.argv[2]!, ...(process.argv[3] ? { workspace: process.argv[3] } : {}), provider: providerFromEnvironment(JSON.parse(process.argv[4]!)) });
process.on('message', async (message: { id: number; action: string; input?: unknown }) => {
  try {
    if (message.action === 'close') { await agent.close(); process.send!({ id: message.id, result: null }); process.disconnect(); return; }
    const result = message.action === 'submit' ? await agent.submit(SubmissionSchema.parse(message.input)) : await agent.snapshot();
    process.send!({ id: message.id, result });
  } catch { process.send!({ id: message.id, error: 'test_worker_failed' }); }
});
process.send!({ ready: true });
