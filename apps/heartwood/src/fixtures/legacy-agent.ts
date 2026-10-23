// Pre-Issue #21 adapter from main 59cff6d; generates real upgrade stores without shipping SQLite.
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { mkdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createRegistry, defineDoc, Harness } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { AdmissionSchema, SubmissionSchema } from '@wivyn/accord';
import type { Submission } from '@wivyn/accord';
import { workspaceTools } from '../workspace-tools.js';
import { providerFromEnvironment } from '../provider.js';
import type { ProviderConfiguration } from '../provider.js';

const context = BACKGROUND_CONTEXT;
const LedgerSchema = z.strictObject({ conversationId: SubmissionSchema.shape.conversationId, requests: z.array(z.strictObject({ requestId: SubmissionSchema.shape.requestId, message: SubmissionSchema.shape.message })) });
const Admissions = defineDoc<{ conversationId: string; requests: { requestId: string; message: string }[] }>({
  kind: 'wivyn.admissions', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({ conversationId: randomUUID(), requests: [] }),
});
const WorkspaceGrant = defineDoc<{ identity: string | null }>({
  kind: 'wivyn.workspace-grant', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({ identity: null }),
});
export class AdmissionError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export class PrivateTransportRequiredError extends Error {
  constructor() { super('Workspace files and history require private Engine IPC. Use Electron; the HTTP development adapter is disabled.'); }
}

export async function openAgent({ dataDirectory = resolve('data'), provider = providerFromEnvironment(), workspace = process.env.WIVYN_ALLOWED_WORKSPACE, transport = 'private' }: {
  dataDirectory?: string; provider?: ProviderConfiguration; workspace?: string; transport?: 'private' | 'http';
} = {}) {
  if (transport === 'http' && workspace !== undefined) throw new PrivateTransportRequiredError();
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const lock = resolve(dataDirectory, 'engine.lock');
  await mkdir(lock, { mode: 0o700 }).catch(() => { throw new Error('Engine data directory is already locked. See README ownership recovery instructions.'); });
  let release = async () => { await rmdir(lock); };
  let opened: Awaited<ReturnType<typeof Harness.open>> | undefined;
  try {
    await writeFile(resolve(lock, 'owner'), `${process.pid}\n`, { mode: 0o600 });
    release = async () => { await unlink(resolve(lock, 'owner')); await rmdir(lock); };
    const grant = await workspaceTools(workspace, dataDirectory);
    const extension = grant?.extension;
    const registry = createRegistry();
    if (extension) registry.install(extension);
    const harness = await Harness.open(await openNodeSqliteStorage(resolve(dataDirectory, 'rings.sqlite')), {
      models: provider.models, registry, onReport: () => {},
    }, context);
    opened = harness;
    let readiness = provider.readiness;
    harness.subscribeClose(() => { readiness = 'unavailable'; });
    const root = await harness.root(context);
    const previousGrant = await harness.snapshot(WorkspaceGrant, root.id, context);
    const requiresPrivateTransport = grant !== undefined || previousGrant?.identity != null;
    if (transport === 'http' && requiresPrivateTransport) throw new PrivateTransportRequiredError();
    await root.commit(async tx => { await tx.doc(Admissions, root.id); }, context);
    if (grant) await root.commit(async tx => {
      const stored = await tx.doc(WorkspaceGrant, root.id);
      if (stored.identity !== null && stored.identity !== grant.identity) throw new Error('Workspace grant changed; use a separate Engine data directory.');
      stored.identity = grant.identity;
    }, context);
    if (provider.model !== undefined) await root.configure({ model: provider.model, tools: extension?.tools ?? [], extensions: extension ? [extension] : [] }, context);
    const ledger = async () => {
      const stored = await harness.snapshot(Admissions, root.id, context);
      if (stored === undefined) throw new Error('Missing admission ledger.');
      return LedgerSchema.parse(stored);
    };
    const admitReserved = async () => {
      for (const request of (await ledger()).requests) {
        await root.submit({ type: 'input', content: request.message, requestId: request.requestId }, context);
      }
      harness.resume();
    };
    if (readiness === 'ready') await admitReserved();
    let closing: Promise<void> | undefined;
    return {
      requiresPrivateTransport,
      readiness: () => readiness,
      async snapshot() {
        const stored = await ledger();
        const records = await root.commit(async tx => Promise.all(stored.requests.map(request => tx.submissionByRequest(root.id, request.requestId))), context);
        const state = await root.viewState(context);
        try {
          const requests = stored.requests.map((request, index) => {
            const record = records[index];
            if (record?.type === 'input' && record.status === 'done') {
              const answer = state.value.entries.find(entry => entry.id === record.answer);
              const text = answer?.model?.flatMap(message => message.role === 'assistant'
                ? message.content.flatMap(block => block.type === 'text' ? [block.text] : []) : []).join('\n');
              if (text === undefined) throw new Error('Committed answer missing.');
              return { ...request, durable: true, outcome: { status: 'answered', answer: text } };
            }
            return { ...request, durable: true, outcome: record?.status === 'unanswered'
              ? { status: 'failed', code: 'provider_failed' } : { status: 'pending' } };
          });
          const pending = requests.some(request => request.outcome.status === 'pending');
          // The v1 snapshot shape this historical code returned, kept as written then (Transcript v2 replaced it).
          return ({ schemaVersion: 1 as const, conversationId: stored.conversationId, requests,
            progress: { durable: false, observedAt: new Date().toISOString(), agent: readiness,
              state: readiness === 'unavailable' ? 'unavailable' : pending ? readiness === 'ready' ? 'working' : 'awaiting_configuration' : 'idle' } });
        } finally { state.dispose(); }
      },
      async submit(input: Submission) {
        if (closing || readiness !== 'ready') throw new AdmissionError(503, readiness === 'unavailable' ? 'runtime_unavailable' : 'agent_not_configured');
        const stored = await ledger();
        if (stored.conversationId !== input.conversationId) throw new AdmissionError(404, 'unknown_conversation');
        await root.commit(async tx => {
          const doc = await tx.doc(Admissions, root.id);
          const existing = doc.requests.find(request => request.requestId === input.requestId);
          if (existing && existing.message !== input.message) throw new AdmissionError(409, 'request_id_conflict');
          if (!existing) doc.requests.push({ requestId: input.requestId, message: input.message });
        }, context);
        await root.submit({ type: 'input', content: input.message, requestId: input.requestId }, context);
        return AdmissionSchema.parse({ schemaVersion: 1, conversationId: input.conversationId, requestId: input.requestId, durable: true });
      },
      async close() {
        closing ??= (async () => { try { await harness.close(context); } finally { await release(); } })();
        await closing;
      },
    };
  } catch (error) {
    try { await opened?.close(context); } finally { await release(); }
    throw error;
  }
}
export type Agent = Awaited<ReturnType<typeof openAgent>>;
