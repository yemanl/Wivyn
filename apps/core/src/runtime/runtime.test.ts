import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { defineTool } from '@earendil-works/pi-durable';
import { Type } from '@earendil-works/pi-ai';
import { errorCode, method, type ModuleEvent } from '@wivyn/protocol';
import { openRuntime } from './runtime.js';
import { defineModule, type ModuleContext, type ModuleTool } from './module.js';

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-runtime-'));
  return { root, home: join(root, 'home'), dataDirectory: join(root, 'data'), close: () => rm(root, { recursive: true, force: true }) };
}
const fails = (code: string) => (error: unknown) => errorCode(error) === code || (error instanceof Error && error.message === code);
const scribble: ModuleTool = { ...defineTool({ name: 'scribble', description: 'Writes a file.', parameters: Type.Object({}), execute: async () => ({ output: [] }) }), effect: 'files' };

test('modules cooperate through methods, api, events and lifecycle, and effect wraps cover every module\'s tools', async () => {
  const w = await workspace();
  const events: ModuleEvent[] = [];
  let probe!: ModuleContext;
  const wrapped: string[] = [];
  const lifecycle: string[] = [];
  const store = defineModule(ctx => {
    probe = ctx;
    let value = 1;
    return {
      name: 'store',
      api: { value: () => value },
      start() { lifecycle.push('store started'); },
      ready() { lifecycle.push('store ready'); },
      stop() { lifecycle.push('store stopped'); },
      methods: { set: method(z.strictObject({ value: z.number() }), z.null(), async input => { value = input.value; ctx.emit('changed', { value }); return null; }) },
    };
  });
  // The observer comes before the tool it wraps: wraps resolve once every module is known.
  const observer = defineModule(() => ({
    name: 'observer',
    wraps: [{ effect: 'files', wrap: (tool: ModuleTool) => { wrapped.push(tool.name); return tool; } }],
    async start() { await new Promise(resolve => setTimeout(resolve, 20)); lifecycle.push('observer started'); },
    ready() { lifecycle.push('observer ready'); },
  }));
  const reader = defineModule(ctx => ({
    name: 'reader',
    tools: [scribble],
    methods: { read: method(z.strictObject({}), z.number(), async () => (ctx.use('store') as { value(): number }).value()) },
  }));
  const host = await openRuntime({ home: w.home, dataDirectory: w.dataDirectory, modules: [store, observer, reader], onEvent: event => events.push(event) });
  try {
    assert.deepEqual(lifecycle, ['store started', 'observer started', 'store ready', 'observer ready'], 'ready comes once every module has started');
    assert.equal(probe.directory, join(w.dataDirectory, 'modules', 'store'), "a module's directory is its name under <dataDirectory>/modules");
    assert.equal(await host.call({ module: 'reader', method: 'read', input: {} }), 1);
    assert.equal(await host.call({ module: 'store', method: 'set', input: { value: 7 } }), null);
    assert.deepEqual(events.splice(0), [{ module: 'store', event: 'changed', payload: { value: 7 } }]);
    assert.equal(await host.call({ module: 'reader', method: 'read', input: {} }), 7);
    await assert.rejects(host.call({ module: 'store', method: 'set', input: { value: 'seven' } }), fails('invalid_input'));
    await assert.rejects(host.call({ module: 'store', method: 'get', input: {} }), fails('unknown_method'));
    await assert.rejects(host.call({ module: 'missing', method: 'read', input: {} }), fails('unknown_module'));
    assert.equal(probe.tool('scribble')?.effect, 'files');
    assert.deepEqual(probe.tools().map(tool => tool.name), ['scribble']);
    assert.deepEqual(host.extension('observer')?.wraps?.map(wrap => 'tool' in wrap && wrap.tool), ['scribble']);
    host.extension('observer')!.wraps![0]!.wrap(probe.tool('scribble') as never);
    assert.deepEqual(wrapped, ['scribble']);
  } finally { await host.close(); await w.close(); }
  assert.equal(lifecycle.at(-1), 'store stopped');
});

test('the core refuses two providers of one Harness option, early use, and a second owner of the data directory', async () => {
  const w = await workspace();
  try {
    const env = () => undefined;
    await assert.rejects(openRuntime({ home: w.home, dataDirectory: w.dataDirectory, modules: [defineModule(() => ({ name: 'one', provides: { env } })), defineModule(() => ({ name: 'two', provides: { env } }))] }), fails('duplicate_env'));
    await assert.rejects(openRuntime({ home: w.home, dataDirectory: w.dataDirectory, modules: [defineModule(ctx => { ctx.use('one'); return { name: 'early' }; })] }), fails('use_before_start'));
    await assert.rejects(openRuntime({ home: w.home, dataDirectory: w.dataDirectory, modules: [defineModule(() => ({ name: 'same' })), defineModule(() => ({ name: 'same' }))] }), fails('duplicate_module'));
    await assert.rejects(stat(join(w.dataDirectory, 'engine.lock')), { code: 'ENOENT' }, 'a failed open releases the lock');
    let stopped = 0;
    const host = await openRuntime({ home: w.home, dataDirectory: w.dataDirectory, modules: [defineModule(() => ({ name: 'quiet', stop() { stopped++; } }))] });
    await assert.rejects(openRuntime({ home: w.home, dataDirectory: w.dataDirectory, modules: [] }), /locked/);
    await Promise.all([host.close(), host.close()]);
    assert.equal(stopped, 1, 'close stops each module once');
    await assert.rejects(host.call({ module: 'quiet', method: 'any', input: {} }), fails('runtime_unavailable'));
  } finally { await w.close(); }
});

test('a module reads what the others contribute to its point in install order, and a module left out adds nothing', async () => {
  const w = await workspace();
  type Greeting = () => string;
  const reader = defineModule(ctx => ({
    name: 'reader',
    methods: { greet: method(z.strictObject({}), z.array(z.string()), async () => (ctx.contributions('reader.greeting') as readonly Greeting[]).map(greet => greet())) },
  }));
  let released = false;
  const hello = defineModule(() => ({ name: 'hello', contributes: { 'reader.greeting': (() => 'hello') satisfies Greeting }, stop() { released = true; } }));
  const quiet = defineModule(() => ({ name: 'quiet', contributes: { 'other.point': 1 } }));
  const hi = defineModule(() => ({ name: 'hi', contributes: { 'reader.greeting': (() => 'hi') satisfies Greeting } }));
  let host = await openRuntime({ home: w.home, dataDirectory: w.dataDirectory, modules: [reader, hello, quiet, hi] });
  try {
    assert.deepEqual(await host.call({ module: 'reader', method: 'greet', input: {} }), ['hello', 'hi'], 'in install order, only the point asked for');
  } finally { await host.close(); }
  released = false;
  host = await openRuntime({ home: w.home, dataDirectory: w.dataDirectory, modules: [reader, hello, quiet, hi], off: ['hello'] });
  try {
    assert.deepEqual(await host.call({ module: 'reader', method: 'greet', input: {} }), ['hi']);
    assert.equal(released, true, 'a module left out releases what its factory made');
    await assert.rejects(host.call({ module: 'hello', method: 'any', input: {} }), fails('unknown_module'));
  } finally { await host.close(); await w.close(); }
});
