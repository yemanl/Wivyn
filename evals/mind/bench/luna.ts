import { readFile, mkdtemp, rm, writeFile, stat } from 'node:fs/promises';
import { homedir, tmpdir, cpus, release } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { openCore } from '../../../apps/core/src/testing/core.js';
import { defineModule, type ModuleContext, BACKGROUND_CONTEXT } from '../../../apps/core/src/runtime/module.js';
import type { CompletionRequest } from '../../../apps/core/src/modules/models/index.js';
import { typedFactOps } from '../../../apps/core/src/testing/memory-node.js';
import { estimateTokens } from '../../../apps/core/src/runtime/mind-tokens.js';
import { canonical } from '../../../apps/core/src/runtime/mind-store.js';
import { introspection } from '../../../apps/core/src/modules/pulse/introspection.js';
import { sleepConsolidation } from '../../../apps/core/src/modules/pulse/consolidation.js';
import { sleepReview } from '../../../apps/core/src/modules/pulse/review.js';
import { cleanTranscript, mindCompaction } from '../../../apps/core/src/modules/pulse/compaction.js';
import { forwardMeteredCompletion } from './luna-stream.js';

// WIVYN-192 continuation only. The accepted five-kind ordinary matrix is not repeated.
const output = process.argv[2] ?? '/tmp/wivyn-luna-continuation.json';
const prepareOnly = process.argv.includes('--prepare-only');
const configPath = join(homedir(), '.wivyn-nightly/config.json');
const configStat = await stat(configPath);
const config = JSON.parse(await readFile(configPath, 'utf8'));
const provider = config.providers.find((p: any) => p.enabled && p.models.some((m: any) => m.id === 'codex/gpt-6-luna'));
const model = provider?.models.find((m: any) => m.id === 'codex/gpt-6-luna');
if (!model || provider.api !== 'openai-completions' || !provider.apiKey) throw Error('nightly_luna_unavailable');
const endpoint = new URL(provider.baseUrl);
if (endpoint.hostname !== '127.0.0.1' || endpoint.port !== '3425') throw Error('unexpected_gateway');
const contextWindow = Math.min(model.contextWindow, 200000);
const prior = { requests: 44, inputTokens: 680445, outputTokens: 6024, reasoningTokens: 706 };
const runnerSha256 = createHash('sha256').update(await readFile(new URL(import.meta.url))).digest('hex');
const tokenLimit = 10000000, ceilingMs = 300000;
const estimates = { introspection: { requests: 5, tokens: 100000 }, consolidation: { requests: 5, tokens: 120000 }, review: { requests: 5, tokens: 120000 }, 'long-compaction': { requests: 4, tokens: 300000 } };
const requests: any[] = [], samples: any[] = [], preparation: any[] = [];
let fatal: string | null = null, activeKind = '', activeSample = 0, wire: any = {}, unknownReserved = 0;
let rateLimitedSince: number | null = null;
let resumed: any = null;
const resumeIndex = process.argv.indexOf('--resume');
if (resumeIndex >= 0) {
  const previous = JSON.parse(await readFile(process.argv[resumeIndex + 1]!, 'utf8'));
  const last = previous.requests.at(-1);
  if (previous.fatal !== 'gateway_or_telemetry_failed' || last?.httpStatus !== 200 || !last?.success || last.transportFailure || previous.samples.some((row: any) => !row.valid) || previous.model.id !== model.id || previous.model.evaluationContextWindow !== contextWindow) throw Error('resume_is_not_a_meter_only_interruption');
  requests.push(...previous.requests.map((row: any) => ({ ...row, runnerSha256: row.runnerSha256 ?? previous.runnerSha256, inputTokens: row.inputTokens ?? null, outputTokens: row.outputTokens ?? null, reasoningTokens: row.reasoningTokens ?? null, finishReason: row.finishReason ?? null })));
  samples.push(...previous.samples.map((row: any) => ({ ...row, runnerSha256: row.runnerSha256 ?? previous.runnerSha256, requestIndices: row.requestIndices ?? previous.requests.flatMap((request: any, index: number) => request.kind === row.kind && request.sample === row.sample ? [index] : []) })));
  unknownReserved = previous.totals.unknownReserved;
  resumed = { runnerSha256: previous.runnerSha256, stoppedReason: previous.fatal, requests: previous.requests.length, verifiedSamples: previous.samples.length };
}
const machine = { cpu: cpus()[0]?.model, cores: cpus().length, release: release(), node: process.version };
const totals = () => ({ requests: requests.length, inputTokens: requests.reduce((sum, r) => sum + (r.inputTokens ?? 0), 0), outputTokens: requests.reduce((sum, r) => sum + (r.outputTokens ?? 0), 0), reasoningTokens: requests.some(r => r.reasoningTokens == null) ? null : requests.reduce((sum, r) => sum + r.reasoningTokens, 0), knownReasoningTokens: requests.reduce((sum, r) => sum + (r.reasoningTokens ?? 0), 0), unknownInputOutputRequests: requests.filter(r => r.inputTokens == null || r.outputTokens == null).length, unknownReserved });
async function save() {
  const current = totals();
  await writeFile(output, JSON.stringify({ issue: 'WIVYN-192', baselineHead: '1696f20', runnerSha256, model: { id: model.id, api: provider.api, configuredContextWindow: model.contextWindow, evaluationContextWindow: contextWindow, maxTokens: model.maxTokens, reasoning: model.reasoning }, machine, prior, estimates, tokenLimit, ceilingMs, prepareOnly, resumed, preparation, requests, samples, totals: current, cumulative: { requests: prior.requests + current.requests, knownInputTokens: prior.inputTokens + current.inputTokens, knownOutputTokens: prior.outputTokens + current.outputTokens, knownTotalTokens: prior.inputTokens + prior.outputTokens + current.inputTokens + current.outputTokens, unknownReserved }, fatal }, null, 2) + '\n');
}
const server = createServer(async (req, res) => {
  const observed = wire;
  const controller = new AbortController();
  res.on('close', () => { if (!res.writableEnded) controller.abort(); });
  try {
    if (fatal) { res.writeHead(503); res.end('{}'); return; }
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (JSON.parse(body.toString()).model !== model.id) throw Error('unexpected_requested_model');
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string' && !['host', 'connection', 'content-length', 'accept-encoding'].includes(key)) headers.set(key, value);
    headers.set('authorization', `Bearer ${provider.apiKey}`);
    const upstream = await fetch(new URL(req.url!, endpoint.origin), { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(ceilingMs)]) });
    observed.httpStatus = upstream.status;
    if ([401, 403].includes(upstream.status)) fatal = 'gateway_auth_rejected';
    res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'text/event-stream' });
    await forwardMeteredCompletion(upstream.body, chunk => { if (!res.destroyed) res.write(chunk); }, observed);
    res.end();
  } catch {
    if (!observed.streamDone) observed.transportFailure = true;
    if (!controller.signal.aborted) fatal = 'gateway_transport_failed';
    if (!res.headersSent) res.writeHead(502);
    res.end('{}');
  }
});
let proxyPort = 0;
if (!prepareOnly) { await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); proxyPort = (server.address() as { port: number }).port; }
function meter(ctx: ModuleContext) {
  const original = ctx.use('models').complete.bind(ctx.use('models'));
  ctx.use('models').complete = async (request: CompletionRequest) => {
    while (true) {
      const current = totals(), reserved = Buffer.byteLength(request.system + request.input) + model.maxTokens + 4096;
      if (fatal || prior.inputTokens + prior.outputTokens + current.inputTokens + current.outputTokens + unknownReserved + reserved > tokenLimit) { fatal ??= 'token_budget'; await save(); throw Error('STOP_ALL_REAL_CALLS'); }
      wire = {}; const start = performance.now(); let reply: string | undefined, failure: unknown;
      try { reply = await original({ ...request, timeoutMs: ceilingMs }); } catch (error) { failure = error; }
      await new Promise(resolve => setTimeout(resolve, 25));
      let outputArrays: Record<string, number> = {};
      try { const data = JSON.parse(reply ?? 'null'); outputArrays = Object.fromEntries(['episodes','facts','stances','expectations','concerns','curiosities','reflections','verdicts','dispositions','autobiography','relationshipEvents','beliefs'].filter(key => Array.isArray(data?.[key])).map(key => [key, data[key].length])); } catch {}
      const row = { runnerSha256, kind: activeKind, sample: activeSample, outputArrays, success: reply !== undefined && !failure, errorClass: failure instanceof Error ? failure.name : null, elapsedMs: performance.now() - start, inputEstimate: estimateTokens(request.system + request.input), maxTokens: request.maxTokens, ...wire, inputTokens: wire.inputTokens ?? null, outputTokens: wire.outputTokens ?? null, reasoningTokens: wire.reasoningTokens ?? null, finishReason: wire.finishReason ?? null };
      if (wire.inputTokens == null || wire.outputTokens == null) unknownReserved += reserved;
      requests.push(row); console.log(JSON.stringify({ event: 'request', ...row })); await save();
      if (wire.httpStatus === 429 && !fatal) {
        rateLimitedSince ??= performance.now();
        if (performance.now() - rateLimitedSince >= 600000) { fatal = 'continuous_rate_limit'; await save(); throw Error('STOP_ALL_REAL_CALLS'); }
        const delay = Math.min(30000, 600000 - (performance.now() - rateLimitedSince));
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }
      rateLimitedSince = null;
      if (wire.httpStatus !== 200 || wire.inputTokens == null || wire.outputTokens == null || wire.transportFailure) { fatal ??= 'gateway_or_telemetry_failed'; await save(); throw Error('STOP_ALL_REAL_CALLS'); }
      if (failure) throw failure;
      return reply;
    }
  };
}
const clock = new Date(2026, 10, 20, 12).getTime();
const narrative = (index: number, length: number) => (`Synthetic record ${index}: the queue acknowledges a request only after the write commits. A recovered worker reads the durable record before sending a response. The owner checks interrupted writes, duplicate acknowledgements, schema compatibility, logs and the verification command for this isolated project. `).repeat(30).slice(0, length);
const padding = (length: number) => { const chunk = ' Additional synthetic diagnostic context preserves the same committed queue invariant.'; return chunk.repeat(Math.ceil(length / chunk.length)).slice(0, length); };
type Seed = { content: string; recall: string; statement: string };
const seedsFor = (kind: string): Seed[] => Array.from({ length: kind === 'review' ? 32 : kind === 'consolidation' ? 12 : 0 }, (_, index) => ({ content: narrative(index, kind === 'consolidation' ? 3500 : 2100), recall: `When checking synthetic queue record ${index}`, statement: narrative(index, 700) }));
async function fixture(kind: string, seeds: Seed[], live: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-luna-calibration-')); let ctx!: ModuleContext;
  const core = await openCore(root, { env: {}, now: () => clock, off: ['title'], extra: [defineModule(c => ({ name: 'calibration-observer', start() { ctx = c; } }))] });
  const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
  try {
    const pulse = ctx.use('pulse'); await pulse.whenReady();
    if (live) {
      // Only this temporary registration is tightened to the issue's 200k boundary. No real credential is saved.
      await core.models.save({ gateway: { name: provider.name, api: provider.api, apiKey: 'isolated-meter-placeholder', baseUrl: `http://127.0.0.1:${proxyPort}/v1`, models: [{ id: model.id, contextWindow, maxTokens: model.maxTokens, reasoning: model.reasoning, images: Boolean(model.images) }] }, defaultModel: model.id, slots: { mind: model.id }, compaction: config.compaction });
      meter(ctx);
    }
    if (seeds.length) {
      const seeded = await pulse.commit({ origin: 'owner',kind:'owner_revise', summary: 'Synthetic heavy calibration evidence', ops: seeds.flatMap((seed, index) => {
        const id = `episode-${index}`, old = kind === 'review' && index < 20, at = old ? clock - 4 * 86400000 - index * 3600000 : clock - (kind === 'review' ? index - 20 : index) * 3 * 3600000;
        return typedFactOps(id, { type: 'workstream', record_path: `workstream/seed-${index}`, recordName: `Synthetic record ${index}`, fact: seed.content, created_at: at, evidence: { conversationId: `synthetic-source-${index}`, requestId: `synthetic-turn-${index}`, role: 'owner', quote: seed.content, start: 0, end: seed.content.length } });
      }) }); if (seeded.rejected.length) throw Error('fixture_evidence_rejected');
      if (kind === 'review') {
        const episodes = Array.from({ length: 20 }, (_, index) => ({ id: `episode-${index}`, createdAt: clock - 4 * 86400000 - index * 3600000, rewound: false, turns: [{ conversationId: `synthetic-source-${index}`, requestId: `synthetic-turn-${index}` }] }));
        for (let first = 0; first < 20; first += 8) {
          const candidates = episodes.slice(first, first + 8).map(episode => ({ id: episode.id, statement: seeds[Number(episode.id.slice(8))]!.statement, support: [episode.id], related: [] }));
          const plan = ctx.use('self').reviewPlan({ verdicts: candidates.map(candidate => ({ candidate: candidate.id, decision: 'keep', supportingEpisodes: candidate.support, opposingEpisodes: [] })), dispositions: candidates.map(candidate => ({ candidate: candidate.id, kind: 'habit', statement: candidate.statement, episodes: candidate.support })) }, { now: clock - 3 * 86400000, candidates, episodes });
          const ops = plan.ops.map(op => { if (op.op !== 'dispositions' || !op.after) return op; const after = op.after as Record<string, any>, index = Number(JSON.parse(after.support)[0].slice(8)), id = `trait-${String(index).padStart(2, '0')}`; return { ...op, id: JSON.stringify([id]), after: { ...after, id } }; });
          const accepted = await pulse.commit({ origin: 'owner',kind:'owner_revise', summary: 'Synthetic prior review candidates', ops }); if (accepted.rejected.length) throw Error('fixture_candidates_rejected');
        }
      }
    }
    return { core, ctx, db, pulse, close: async () => { db.close(); await core.close(); await rm(root, { recursive: true, force: true }); } };
  } catch (error) { db.close(); await core.close(); await rm(root, { recursive: true, force: true }); throw error; }
}
async function phasePlan(f: Awaited<ReturnType<typeof fixture>>, kind: string) {
  const phase = kind === 'consolidation' ? sleepConsolidation(f.ctx) : sleepReview(f.ctx, () => f.db);
  return phase.plan({ id: 'synthetic-heavy-night', phase: phase.phase, changesetId: crypto.randomUUID(), since: clock - 36 * 3600000, now: clock, signal: new AbortController().signal, modelNeeded: true });
}
async function prepare(kind: string) {
  const seeds = seedsFor(kind);
  const capture = async () => {
    const f = await fixture(kind, seeds, false); let request: CompletionRequest | undefined;
    try { f.ctx.use('models').complete = async current => { request = current; return kind === 'consolidation' ? '{"reflections":[]}' : '{"verdicts":[]}'; }; await phasePlan(f, kind); if (!request) throw Error('fixture_did_not_call'); return request; } finally { await f.close(); }
  };
  let request = await capture(), bytes = Buffer.byteLength(request.system + request.input);
  const data = JSON.parse(request.input);
  // Fill the surviving whole objects, before seeding the measured core. No episode is edited in place.
  let remaining = 44998 - bytes;
  if (remaining < 0) throw Error('fixture_exceeds_budget');
  if (kind === 'consolidation') {
    for (const episode of data.episodes) { const seed = seeds[Number(episode.id.slice(8))]!; const added = Math.min(remaining, 4000 - seed.recall.length); seed.recall += padding(added); remaining -= added; if (!remaining) break; }
  } else {
    for (const candidate of data.candidates.filter((row: any) => row.id.startsWith('trait-'))) {
      const seed = seeds[Number(candidate.id.slice(6))]!;
      const copies = 1 + data.state.dispositions.filter((row: any) => row.id === candidate.id).length;
      const added = Math.min(Math.floor(remaining / copies), 4000 - seed.statement.length); seed.statement += padding(added); remaining -= added * copies; if (!remaining) break;
    }
  }
  if (remaining > 2) throw Error('fixture_padding_room_exhausted');
  request = await capture(); bytes = Buffer.byteLength(request.system + request.input);
  if (estimateTokens(request.system + request.input) !== 15000) throw Error('fixture_not_at_budget');
  const prepared = { kind, inputEstimate: estimateTokens(request.system + request.input), reserve: 1000, cap: 16000, bytes, episodeRows: JSON.parse(request.input).episodes.length, candidateRows: JSON.parse(request.input).candidates?.length ?? 0 };
  preparation.push(prepared); console.log(JSON.stringify({ event: 'prepared', ...prepared })); await save(); return seeds;
}
try {
  const consolidationSeeds = await prepare('consolidation'), reviewSeeds = await prepare('review');
  if (!prepareOnly) {
    for (const kind of ['introspection', 'consolidation', 'review']) for (let sample = 1; sample <= 5; sample++) {
      if (samples.some(row => row.kind === kind && row.sample === sample && row.valid)) continue;
      if (fatal) throw Error('STOP_ALL_REAL_CALLS'); activeKind = kind; activeSample = sample;
      const f = await fixture(kind, kind === 'consolidation' ? consolidationSeeds : kind === 'review' ? reviewSeeds : [], true);
      const firstRequest = requests.length, start = performance.now();
      try {
        let rejected: readonly any[], ops: readonly any[];
        if (kind === 'introspection') {
          const conversationId = (await f.core.conversations.create({ conversationId: crypto.randomUUID() })).conversationId;
          const events = [
            'I chose write-ahead persistence before acknowledgement because a crash must not lose accepted work. I require an explicit interrupted-write fixture and a duplicate acknowledgement fixture. I prefer a short change with measured recovery evidence.',
            'The synthetic release deadline is Friday at noon. The acceptance checklist requires six windows, complete history recovery, and no provider secret in exported files. I feel energetic but have several concurrent tasks and need a concrete ordering.',
            'I found that a response can be sent before the durable write is visible to another connection. I reproduced this by interrupting the synthetic worker after acknowledgement. The next step is to move the response after COMMIT and preserve the failing regression.',
            'I compared the old and new synthetic journal readers. The old reader skipped a restarted task; the new reader retains its checkpoint. I want independent verification before calling the release complete, and I distrust an assertion that only checks a counter.',
            'I changed my mind about batching all exports in one temporary directory. Two independent instances must have distinct roots and fixed clocks. Their exported bytes should match, and a missing result must fail loudly. Tomorrow I will check that boundary again.',
            'The synthetic queue recovery check now passes, while compression verification remains open. I am relieved about durability and concerned about a slow retry loop. Preserve the unresolved command node scripts/verify-queue.js and the next checkpoint in the handoff.',
          ];
          const runs = events.map((event, index) => { const requestId = `heavy-${sample}-${index}`, owner = `${event} ${narrative(index + 40, 1150)}`, wivyn = `I recorded synthetic event ${index} and its reason. I will verify the interrupted-write path, inspect the exact checkpoint, and retain unresolved recovery work before reporting completion.`; return { at: clock, requestId, entry: index, throughEntry: index, text: owner + wivyn, tokens: estimateTokens(owner + wivyn), owner, wivyn, attachments: false, origin: 'owner' as const }; });
          await introspection(f.db, f.ctx, { commit: f.pulse.commit.bind(f.pulse) } as any).run({ id: 'heavy-introspection', kind: 'introspect', conversationId, signal: new AbortController().signal, checkpoint() {}, runs });
          const record = f.db.prepare('SELECT ops,rejected FROM changesets WHERE request_id=?').get(runs.at(-1)!.requestId)!; ops = JSON.parse(String(record.ops)); rejected = JSON.parse(String(record.rejected));
        } else {
          const draft = await phasePlan(f, kind); rejected = draft.rejected ?? []; ops = draft.ops;
          const committed = await f.pulse.commit({ origin: 'sleep',kind:'sleep_consolidate', summary: 'Synthetic heavy calibration result', ops, rejected }); rejected = committed.rejected;
          ops = JSON.parse(String(f.db.prepare('SELECT ops FROM changesets WHERE id=?').get(committed.changesetId)!.ops));
        }
        const relevant = requests.slice(firstRequest), invalid = rejected.some(row => ['invalid_introspection_object', 'invalid_appraisal', 'expected_array', 'expected_reflections_array', 'invalid_review_object', 'model_output_truncated'].includes(row.reason));
        const accepted = ops.filter(op => !rejected.some(row => canonical(row.op) === canonical(op))).length;
        const row = { runnerSha256, kind, sample, elapsedMs: performance.now() - start, requests: relevant.length, requestIndices: relevant.map((_, index) => firstRequest + index), valid: !invalid && relevant.every(row => row.success && row.finishReason === 'stop'), proposedOps: ops.length, acceptedOps: accepted, memoryNodeOps: ops.filter(op => op.module === 'memory' && op.op === 'nodes').length, rejected: rejected.map(row => ({ module: row.op.module, op: row.op.op, reason: row.reason })), inputEstimate: relevant.at(-1)?.inputEstimate };
        samples.push(row); console.log(JSON.stringify({ event: 'sample', ...row })); await save();
      } finally { await f.close(); }
    }
    activeKind = 'long-compaction'; activeSample = 1;
    const f = await fixture('long-compaction', [], true), firstRequest = requests.length;
    try {
      // Preserve the already prepared 48-pair source exactly; 240,000 repeated word tokens, not one giant message.
      const messages = Array.from({ length: 48 }, (_, index) => [
        { role: 'user', content: `Synthetic turn ${index}: continue /synthetic/queue.ts. Unresolved E_SYNTH_ACK; next node scripts/verify-queue.js. ` + 'a '.repeat(5000), timestamp: index * 2 },
        { role: 'assistant', content: `Synthetic turn ${index}: the durable acknowledgement still follows the committed write; recovery verification remains open.`, timestamp: index * 2 + 1 },
      ]).flat();
      const start = performance.now();
      const result = await mindCompaction(f.db, f.ctx, ceilingMs).beforeCompact!({ reason: 'manual', messages, entries: [], firstKept: 1 as never } as any, { taskId: 'long-summary', conversationId: 1, memo: async () => undefined } as any, { ...BACKGROUND_CONTEXT, abortSignal: AbortSignal.timeout(ceilingMs) } as any);
      const relevant = requests.slice(firstRequest), degraded = !result || !('summary' in result) || result.summary.includes('Checkpoint produced without a model');
      const row = { kind: activeKind, sample: 1, elapsedMs: performance.now() - start, requests: relevant.length, sourceBytes: Buffer.byteLength(cleanTranscript(messages as any)), sourceMessages: messages.length, userAssistantPairs: 48, repeatedWordTokens: 240000, summedLeafAndMergeInputTokens: relevant.reduce((sum, row) => sum + (row.inputTokens ?? 0), 0), degraded, valid: !degraded && relevant.every(row => row.success && row.finishReason === 'stop'), retainedUnresolvedMarker: !!result && 'summary' in result && result.summary.includes('E_SYNTH_ACK') };
      samples.push(row); console.log(JSON.stringify({ event: 'sample', ...row })); await save();
    } finally { await f.close(); }
    if (samples.some(row => !row.valid)) process.exitCode = 1;
  }
} catch (error) {
  fatal ??= error instanceof Error ? error.message : 'calibration_failed'; await save(); console.log(JSON.stringify({ event: 'stopped', reason: fatal })); process.exitCode = 1;
} finally {
  if (!prepareOnly) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  const after = await stat(configPath); if (after.mtimeMs !== configStat.mtimeMs || after.size !== configStat.size) { fatal ??= 'nightly_configuration_changed'; process.exitCode = 1; }
  await save();
}
