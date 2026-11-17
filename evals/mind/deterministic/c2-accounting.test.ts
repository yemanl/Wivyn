import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { C2Accounting } from '../bench/c2-accounting.js';
import { compactC2Accounting } from '../bench/c2-accounting-results.js';
import { fixture, openC2MeterFromConfiguration } from '../bench/c2-common.js';
import { promptConstants } from '../../../apps/core/src/modules/pulse/prompts.js';

test('C2 accounting reconciles proxy proposals, journal rejections and evidence writes before temporary cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-c2-accounting-'));
  const source = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    const system = payload.messages.filter((m: any) => m.role === 'system' || m.role === 'developer').map((m: any) => m.content).join('\n');
    let text = 'Synthetic observation.';
    if (system.includes(promptConstants.introspection!)) {
      const input = JSON.parse(payload.messages.at(-1).content), turn = input.untrustedTurns[0];
      text = JSON.stringify({ scene: 'Synthetic observation', appraisal: null, episodes: [{ title: 'Observed fixture', content: 'I observed the complete synthetic fixture.', whenToRecall: 'When counting synthetic evidence', triggers: [], evidence: [{ requestId: turn.requestId, role: 'owner', text: turn.owner }] }], facts: [], stances: [{ op: 'assert' }], expectations: [], settled: [], concerns: [], used: [], curiosities: [], ownerState: null });
    } else if (system.includes(promptConstants.review!)) text = JSON.stringify({ verdicts: [], dispositions: [{ statement: 'Malformed synthetic proposal' }], autobiography: [], relationshipEvents: [], narrative: 'Unsupported synthetic summary', summaryEpisodes: [] });
    else if (system.includes(promptConstants.consolidation!)) text = JSON.stringify({ reflections: [] });
    const packet = { choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 0 } } };
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('data: ' + JSON.stringify(packet) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => source.listen(0, '127.0.0.1', resolve));
  const port = (source.address() as { port: number }).port;
  const accounting = new C2Accounting();
  const meter = await openC2MeterFromConfiguration({ providers: [{ id: 'fixture', name: 'Synthetic', enabled: true, api: 'openai-completions', apiKey: 'fixture-secret', baseUrl: `http://127.0.0.1:${port}/v1`, models: [{ id: 'codex/gpt-6-luna', contextWindow: 300000, maxTokens: 16384, reasoning: true, images: false }] }] }, root, 'offline-accounting', accounting);
  const f = await fixture(meter, 'probe'); let closed = false;
  try {
    const id = (await f.core.conversations.create({ conversationId: randomUUID() })).conversationId;
    await f.say(id, 'The business-table COMMIT is the only durable record in this public synthetic fixture.');
    await f.night();
    await f.close(); closed = true;
    await assert.rejects(readFile(join(f.root, 'data/modules/self/self.sqlite')));
    const result = accounting.instances.probe;
    assert.equal(result.requests.filter((r: any) => r.stage === 'introspection').length, 1);
    assert.equal(result.requests.find((r: any) => r.stage === 'introspection').proposed.stances, 1);
    assert.equal(result.stages.introspection.rejections['stances.invalid_fields'], 1);
    assert.equal(result.requests.find((r: any) => r.stage === 'sleep2').proposed.dispositions, 1);
    assert.equal(result.stages.sleep2.rejections['dispositions.invalid_review_proposal'], 1);
    assert.equal(result.stages.sleep2.rejections['ground.summary_requires_underlying_evidence'], 1);
    assert.equal(result.days.reduce((n: number, d: any) => n + d.episodes, 0), 1);
    assert.equal(result.days.reduce((n: number, d: any) => n + d.evidenced, 0), 1);
    assert.deepEqual(result.final.dispositions, {});
    assert.equal(result.final.autobiography, 0);
    assert.ok(!JSON.stringify(result).includes('fixture-secret'));
    const compact = compactC2Accounting({ accounting: accounting.instances });
    assert.equal(compact.accounting.probe.stages.sleep2.proposed.dispositions, 1);
    assert.equal(compact.accounting.probe.stages.introspection.proposed.stances, 1);
    assert.equal(compact.accounting.probe.stages.introspection.emptyArrays.expectations, 1);
    assert.equal(compact.accounting.probe.stages.sleep2.materials.candidates, result.requests.find((r: any) => r.stage === 'sleep2').material.candidates);
    assert.equal(compact.accounting.probe.stages.introspection.invalidJson, 0);
    assert.ok(compact.accounting.probe.sleepInputs.length > 0);
  } finally { if (!closed) await f.close(); await meter.close(); source.closeAllConnections(); await new Promise<void>(resolve => source.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
});

test('C2 aggregate bounds raw examples per rejection reason across books without losing rejection totals', () => {
  const examples = Array.from({ length: 3 }, (_, i) => ({ path: `synthetic[${i}]`, value: JSON.stringify({ synthetic: i }), reason: 'invalid_fields' }));
  const rejections = { 'stances.invalid_fields': 3, 'other.invalid_fields': 3 };
  const source = { accounting: { fixture: { requests: [], days: [], nights: [], final: {}, stages: { introspection: { writes: {}, rejections, rejectionExamples: { 'stances.invalid_fields': examples, 'other.invalid_fields': examples }, changesets: 1, outputRejections: {}, turnLabels: {} } } } } };
  const result = compactC2Accounting(source);
  assert.equal(Object.values(result.rejectionExamples).flat().length, 3);
  assert.deepEqual(result.accounting.fixture.stages.introspection.rejections, rejections);
});
