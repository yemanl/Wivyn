import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, streamed } from '../../testing/core.js';
import { CompletionHttpError } from './completion.js';

for (const api of ['openai-completions','openai-responses','anthropic-messages','google-generative-ai'] as const) {
  test(`${api} retains HTTP status for auxiliary completions without changing retry classification`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'wivyn-completion-http-'));
    let ctx!: ModuleContext, status = 400, requests = 0, concurrent = false;
    const server = await gateway((body, response) => {
      requests++;
      const code = concurrent ? JSON.stringify(body).includes('request400') ? 400 : 503 : status;
      const send = () => { response.writeHead(code, { 'Content-Type':'application/json' }); response.end(JSON.stringify({ error:{ message:'Synthetic request failure', type:'invalid_request_error' } })); };
      if (concurrent && code === 400) setTimeout(send,30); else send();
    });
    const core = await openCore(root, { env:{}, extra:[defineModule(c => ({ name:'fixture-http-status', start(){ ctx=c; } }))] });
    try {
      await core.models.save({ gateway: { name: 'Synthetic HTTP fixture', api, baseUrl: `http://127.0.0.1:${server.port}/v1`, apiKey: 'isolated-fixture-placeholder', models: [{ id: 'fixture', contextWindow: 32768, maxTokens: 4096, reasoning: false, images: false }] }, defaultModel: 'fixture', compaction: { enabled: true, thresholdPercent: 85 } });
      for (status of [400,413,422,500,408,429,401,403]) {
        const before = requests;
        await assert.rejects(() => ctx.use('models').complete({ system:'Return synthetic test data.', input:'Synthetic HTTP fixture.', maxTokens:100, timeoutMs:1000, signal:new AbortController().signal }), error => {
          assert.ok(error instanceof CompletionHttpError);
          assert.equal(error.status, status);
          assert.equal(error.permanent, [400,413,422].includes(status));
          return true;
        });
        assert.equal(requests, before+1);
      }
      concurrent=true;
      const errors=await Promise.all([400,503].map(async code=>{
        try { await ctx.use('models').complete({system:'Return synthetic test data.',input:`request${code}`,maxTokens:100,timeoutMs:1000,signal:new AbortController().signal}); return null; } catch(error) { return error; }
      }));
      assert.deepEqual(errors.map(error=>error instanceof CompletionHttpError?error.status:null),[400,503]);
    } finally { await core.close(); await server.close(); await rm(root,{recursive:true,force:true}); }
  });
}


test('reasoning auxiliary completions use model.maxTokens when maxTokens is omitted and honor explicit caps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-completion-output-'));
  let ctx!: ModuleContext;
  const caps: number[] = [];
  const server = await gateway((body, response) => {
    const raw = body as { max_completion_tokens?: number; max_tokens?: number };
    caps.push(Number(raw.max_completion_tokens ?? raw.max_tokens));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Synthetic output.'));
  });
  const core = await openCore(root, {
    env: {},
    extra: [
      defineModule(c => ({
        name: 'fixture-output-caps',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    await core.models.save({
      gateway: {
        name: 'Synthetic output fixture',
        api: 'openai-completions',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: 'isolated-fixture-placeholder',
        models: [
          {
            id: 'codex/gpt-6-luna',
            contextWindow: 300_000,
            maxTokens: 65_536,
            reasoning: true,
            thinking: 'high',
            images: false,
          },
        ],
      },
      defaultModel: 'codex/gpt-6-luna',
      compaction: { enabled: true, thresholdPercent: 85 },
    });
    // Omitting maxTokens lets reasoning models use their full configured maxTokens ceiling.
    await ctx.use('models').complete({
      system: 'Return synthetic data.',
      input: 'Synthetic fixture.',
      timeoutMs: 1000,
      signal: new AbortController().signal,
    });
    // Explicit caps still clamp at min(requested, model.maxTokens).
    for (const maxTokens of [6000, 2000, 128_000]) {
      await ctx.use('models').complete({
        system: 'Return synthetic data.',
        input: 'Synthetic fixture.',
        maxTokens,
        timeoutMs: 1000,
        signal: new AbortController().signal,
      });
    }
    assert.deepEqual(caps, [65_536, 6000, 2000, 65_536]);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

for (const mode of ['whitespace', 'timeout', 'abort', 'normal'] as const) {
  test(`auxiliary stream ${mode} preserves the whole-call boundary`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'wivyn-completion-stream-'));
    let ctx!: ModuleContext;
    const { chunk } = await import('../../testing/core.js');
    const { CompletionTimeoutError, CompletionWhitespaceError } = await import('./completion.js');
    const normal = ' '.repeat(700) + 'Synthetic text' + '\n'.repeat(700) + ' final\n';
    let closed!: () => void;
    const disconnected = new Promise<void>(resolve => { closed = resolve; });
    const server = await gateway((_body, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (mode === 'normal') { response.end(streamed(normal)); return; }
      response.write(chunk({ role: 'assistant', content: '{"appraisal":{"felt":"synthetic","},"' }));
      const interval = setInterval(() => response.write(chunk({ content: mode === 'whitespace' ? ' \n'.repeat(100) : 'ordinary text ' })), 5);
      response.on('close', () => { clearInterval(interval); closed(); });
    });
    const core = await openCore(root, { env: server.env(), extra: [defineModule(c => ({ name: 'stream-observer', start() { ctx = c; } }))] });
    const task = new AbortController();
    const timer = mode === 'abort' ? setTimeout(() => task.abort(new Error('synthetic task cancelled')), 60) : undefined;
    try {
      const before = performance.now();
      const call = ctx.use('models').complete({ system: 'Synthetic data.', input: 'Synthetic stream.', maxTokens: 4096, timeoutMs: mode === 'timeout' ? 80 : 2000, signal: task.signal });
      if (mode === 'normal') assert.equal(await call, normal);
      else {
        await assert.rejects(call, mode === 'abort' ? { message: 'synthetic task cancelled' } : mode === 'timeout' ? CompletionTimeoutError : CompletionWhitespaceError);
        assert.equal(task.signal.aborted, mode === 'abort');
        assert.ok(performance.now() - before < 1500);
        await Promise.race([disconnected, new Promise<never>((_, reject) => setTimeout(() => reject(Error('stream not disconnected')), 1500).unref())]);
      }
    } finally { clearTimeout(timer); await core.close(); await server.close(); await rm(root, { recursive: true, force: true }); }
  });
}

test('auxiliary completions send provider-advertised maxTokens above legacy ceilings and honor smaller or oversized request budgets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-completion-large-caps-'));
  let ctx!: ModuleContext;
  const caps: number[] = [];
  const server = await gateway((body, response) => {
    const raw = body as { max_completion_tokens?: number; max_tokens?: number };
    caps.push(Number(raw.max_completion_tokens ?? raw.max_tokens));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('OK'));
  });
  const core = await openCore(root, {
    env: {},
    extra: [
      defineModule(c => ({
        name: 'fixture-large-output-caps',
        start() {
          ctx = c;
        },
      })),
    ],
  });
  try {
    await core.models.save({
      gateway: {
        name: 'Synthetic large-cap fixture',
        api: 'openai-completions',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: 'isolated-fixture-placeholder',
        models: [
          {
            id: 'synthetic/large-output',
            contextWindow: 1_000_000,
            maxTokens: 384_000,
            reasoning: true,
            thinking: 'high',
            images: false,
          },
        ],
      },
      defaultModel: 'synthetic/large-output',
      compaction: { enabled: true, thresholdPercent: 85 },
    });
    await ctx.use('models').complete({
      system: 'Reply briefly.',
      input: 'Ping.',
      timeoutMs: 1000,
      signal: new AbortController().signal,
    });
    for (const maxTokens of [4_096, 500_000]) {
      await ctx.use('models').complete({
        system: 'Reply briefly.',
        input: 'Ping.',
        maxTokens,
        timeoutMs: 1000,
        signal: new AbortController().signal,
      });
    }
    assert.deepEqual(caps, [384_000, 4_096, 384_000]);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
