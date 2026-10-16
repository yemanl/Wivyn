// Synthetic subprocess fixture only; excluded from production entrypoints.
import { Harness, createRegistry } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { providerFromEnvironment } from '../provider.js';
import { createBackgroundTaskService } from './service.js';
import { TaskCreateSchema } from '../../../../packages/contracts/src/tasks.js';

const [directory, baseUrl, serialized] = process.argv.slice(2);
if (!directory || !baseUrl || !serialized) throw new Error('fixture arguments required');
const input = TaskCreateSchema.parse(JSON.parse(serialized));
const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: baseUrl, WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic' });
const harness = await Harness.open(await openNodeSqliteStorage(`${directory}/session.sqlite`), { registry: createRegistry(), models: provider.models, onReport() {} }, context);
const root = await harness.root(context);
const service = createBackgroundTaskService({ harness,
  async registered(tx, id) { return id === input.conversationId && !!await tx.conversation(root.id); },
  async configuration() { return { agent: { model: provider.model!, tools: [], extensions: [] }, permissions: [] }; },
});
await service.reconcile();
await service.create(input);
process.stdout.write('admitted\n');
// Parent SIGKILLs after its synthetic provider receives the actual native request.
setInterval(() => {}, 1_000);
