import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { defineTool, section } from '@earendil-works/pi-durable';
import { Type } from '@earendil-works/pi-ai';
import { errorCode, method, type VineEvent } from '@wivyn/accord';
import { openTrellis } from './trellis.js';
import { defineVine, type VineContext, type VineTool } from '@wivyn/vine';

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-trellis-'));
  return { root, home: join(root, 'home'), dataDirectory: join(root, 'data'), extensions: join(root, 'home', 'extensions'), close: () => rm(root, { recursive: true, force: true }) };
}
const fails = (code: string) => (error: unknown) => errorCode(error) === code || (error instanceof Error && error.message === code);
const renderSection = async (host: Awaited<ReturnType<typeof openTrellis>>, vine: string) => {
  const section = host.extension(vine)?.sections?.[0];
  return section?.render({} as Parameters<typeof section.render>[0], BACKGROUND_CONTEXT);
};

test('a user Vine is replaced live, keeps running when its new version fails to load, and unloads when deleted', async () => {
  const w = await workspace();
  const host = await openTrellis({ home: w.home, dataDirectory: w.dataDirectory, vines: [] });
  try {
    const path = join(w.extensions, 'example.ts');
    const code = (answer: string) => `import { section } from '@earendil-works/pi-durable';\nconst answer: string = '${answer}';\nexport default { name: 'example', description: 'Example', sections: [section('example', () => answer)] };`;
    await writeFile(path, code('one')); await host.reload();
    assert.equal(await renderSection(host, 'example'), 'one');
    assert.deepEqual(host.vines().find(vine => vine.name === 'example'), { name: 'example', description: 'Example', source: 'user', status: 'loaded', off: false, switchable: true, requires: [], tools: [], sections: ['example'], hooks: [], methods: [] });
    await writeFile(path, code('two')); await host.reload();
    assert.equal(await renderSection(host, 'example'), 'two');
    await writeFile(path, 'export default { invalid syntax'); await host.reload();
    assert.equal(host.vines().find(vine => vine.name === 'example')?.status, 'failed');
    assert.equal(await renderSection(host, 'example'), 'two', 'the last good version keeps running');
    await rm(path); await host.reload();
    assert.equal(host.extension('example'), undefined);
    assert.equal(host.vines().some(vine => vine.name === 'example'), false);
  } finally { await host.close(); await w.close(); }
});

test('Vines cooperate through methods, api, events and lifecycle, and effect wraps follow tools that come and go', async () => {
  const w = await workspace();
  const events: VineEvent[] = [];
  let probe!: VineContext;
  const wrapped: string[] = [];
  const lifecycle: string[] = [];
  const store = defineVine(ctx => {
    probe = ctx;
    let value = 1;
    return {
      name: 'store',
      api: { value: () => value },
      start() { lifecycle.push('store started'); },
      ready() { lifecycle.push('store ready'); },
      methods: { set: method(z.strictObject({ value: z.number() }), z.null(), async input => { value = input.value; ctx.emit('changed', { value }); return null; }) },
    };
  });
  const observer = defineVine(() => ({
    name: 'observer',
    wraps: [{ effect: 'files', wrap: (tool: VineTool) => { wrapped.push(tool.name); return tool; } }],
    async start() { await new Promise(resolve => setTimeout(resolve, 20)); lifecycle.push('observer started'); },
    ready() { lifecycle.push('observer ready'); },
  }));
  const host = await openTrellis({ home: w.home, dataDirectory: w.dataDirectory, vines: [store, observer], onEvent: event => events.push(event) });
  try {
    assert.deepEqual(lifecycle, ['store started', 'observer started', 'store ready', 'observer ready'], 'ready comes once every Vine has started, whatever the order');
    // A user Vine reads a built-in's api, serves a method, reports its lifecycle, and offers a `files` tool.
    await writeFile(join(w.extensions, 'reader.ts'), `import { z } from 'zod';
import { defineTool } from '@earendil-works/pi-durable';
import { Type } from '@earendil-works/pi-ai';
export default (ctx: any) => ({
  name: 'reader',
  tools: [{ ...defineTool({ name: 'scribble', description: 'Writes a file.', parameters: Type.Object({}), execute: async () => ({ output: [] }) }), effect: 'files' }],
  methods: { read: { input: z.strictObject({}), output: z.number(), handle: async () => ctx.use('store').value() } },
  start() { ctx.emit('started', { home: ctx.home === ${JSON.stringify(w.home)} }); },
  ready() { ctx.emit('ready', {}); },
  retire() { ctx.emit('retired', {}); },
  stop() { ctx.emit('stopped', {}); },
});`);
    await host.reload();
    assert.deepEqual(events.splice(0), [{ vine: 'reader', event: 'started', payload: { home: true } }, { vine: 'reader', event: 'ready', payload: {} }, { vine: 'trellis', event: 'changed', payload: {} }], 'a Vine turned on later is ready right after its start');
    assert.equal(await host.call({ vine: 'reader', method: 'read', input: {} }), 1);
    const reader = host.vines().find(vine => vine.name === 'reader');
    assert.deepEqual([reader?.tools, reader?.methods], [[{ name: 'scribble', effect: 'files' }], [{ name: 'read', bare: true }]]);
    assert.deepEqual(host.vines().find(vine => vine.name === 'store')?.methods, [{ name: 'set', bare: false }]);
    assert.equal(await host.call({ vine: 'store', method: 'set', input: { value: 7 } }), null);
    assert.deepEqual(events.splice(0), [{ vine: 'store', event: 'changed', payload: { value: 7 } }]);
    assert.equal(await host.call({ vine: 'reader', method: 'read', input: {} }), 7);
    await assert.rejects(host.call({ vine: 'store', method: 'set', input: { value: 'seven' } }), fails('invalid_input'));
    await assert.rejects(host.call({ vine: 'store', method: 'get', input: {} }), fails('unknown_method'));
    await assert.rejects(host.call({ vine: 'missing', method: 'read', input: {} }), fails('unknown_vine'));
    assert.equal(probe.tool('scribble')?.effect, 'files');
    assert.deepEqual(probe.tools().map(tool => tool.name), ['scribble']);
    assert.deepEqual(host.extension('observer')?.wraps?.map(wrap => 'tool' in wrap && wrap.tool), ['scribble']);
    host.extension('observer')!.wraps![0]!.wrap(probe.tool('scribble') as never);
    assert.deepEqual(wrapped, ['scribble']);

    await rm(join(w.extensions, 'reader.ts')); await host.reload();
    assert.deepEqual(events.splice(0), [{ vine: 'reader', event: 'retired', payload: {} }, { vine: 'reader', event: 'stopped', payload: {} }, { vine: 'trellis', event: 'changed', payload: {} }]);
    assert.equal(host.extension('observer')?.wraps, undefined, 'the wrap went with the tool');
    assert.equal(probe.tool('scribble'), undefined);
  } finally { await host.close(); await w.close(); }
});

test('a user Vine cannot take a built-in name, and a failing start unloads it', async () => {
  const w = await workspace();
  const host = await openTrellis({ home: w.home, dataDirectory: w.dataDirectory, vines: [defineVine(() => ({ name: 'store' }))] });
  try {
    await writeFile(join(w.extensions, 'imposter.ts'), `export default { name: 'store', description: 'Not the store' };`);
    await writeFile(join(w.extensions, 'fragile.ts'), `export default { name: 'fragile', start() { throw new Error('nope'); } };`);
    await writeFile(join(w.extensions, 'Bad Name.ts'), `export default { name: 'Bad Name' };`);
    await host.reload();
    const statuses = host.vines();
    assert.deepEqual(statuses.filter(vine => vine.source === 'user').map(vine => [vine.name, vine.status]).sort(), [['Bad Name.ts', 'failed'], ['fragile', 'failed'], ['imposter.ts', 'failed']]);
    assert.deepEqual(statuses.filter(vine => vine.source === 'built-in').map(vine => vine.name), ['trellis', 'store']);
    assert.equal(host.extension('fragile'), undefined);
    assert.deepEqual(await host.call({ vine: 'trellis', method: 'vines', input: {} }), statuses);
  } finally { await host.close(); await w.close(); }
});

test('Trellis refuses two providers of one Harness option, early use, and a second owner of the data directory', async () => {
  const w = await workspace();
  try {
    const env = () => undefined;
    await assert.rejects(openTrellis({ home: w.home, dataDirectory: w.dataDirectory, vines: [defineVine(() => ({ name: 'one', provides: { env } })), defineVine(() => ({ name: 'two', provides: { env } }))] }), fails('duplicate_env'));
    await assert.rejects(openTrellis({ home: w.home, dataDirectory: w.dataDirectory, vines: [defineVine(ctx => { ctx.use('one'); return { name: 'early' }; })] }), fails('use_before_start'));
    await assert.rejects(stat(join(w.dataDirectory, 'engine.lock')), { code: 'ENOENT' }, 'a failed open releases the lock');
    let stopped = 0;
    let retired = 0;
    const tool: VineTool = { ...defineTool({ name: 'noop', description: 'Does nothing.', parameters: Type.Object({}), execute: async () => ({ output: [] }) }), effect: 'none' };
    const host = await openTrellis({ home: w.home, dataDirectory: w.dataDirectory, vines: [defineVine(() => ({ name: 'quiet', tools: [tool], retire() { retired++; }, stop() { stopped++; } }))], userVines: false });
    await assert.rejects(openTrellis({ home: w.home, dataDirectory: w.dataDirectory, vines: [] }), /locked/);
    await Promise.all([host.close(), host.close()]);
    assert.deepEqual([stopped, retired], [1, 0], 'shutdown stops a Vine without retiring it');
    await assert.rejects(host.call({ vine: 'trellis', method: 'vines', input: {} }), fails('runtime_unavailable'));
  } finally { await w.close(); }
});

test('a Vine reads what the running Vines contribute to its point, whichever starts first, and one turned off stops counting', async () => {
  const w = await workspace();
  type Greeting = () => string;
  // The reader comes first and reads at start; the contributors start after it.
  const reader = defineVine(ctx => ({
    name: 'reader', essential: true,
    methods: { greet: method(z.strictObject({}), z.array(z.string()), async () => (ctx.contributions('reader.greeting') as readonly Greeting[]).map(greet => greet())) },
  }));
  const hello = defineVine(() => ({ name: 'hello', contributes: { 'reader.greeting': (() => 'hello') satisfies Greeting } }));
  const quiet = defineVine(() => ({ name: 'quiet', contributes: { 'other.point': 1 } }));
  const hi = defineVine(() => ({ name: 'hi', contributes: { 'reader.greeting': (() => 'hi') satisfies Greeting } }));
  const host = await openTrellis({ home: w.home, dataDirectory: w.dataDirectory, vines: [reader, hello, quiet, hi] });
  try {
    assert.deepEqual(await host.call({ vine: 'reader', method: 'greet', input: {} }), ['hello', 'hi'], 'in install order, only the point asked for');
    await host.call({ vine: 'trellis', method: 'switch', input: { name: 'hello', on: false } });
    assert.deepEqual(await host.call({ vine: 'reader', method: 'greet', input: {} }), ['hi']);
    await host.call({ vine: 'trellis', method: 'switch', input: { name: 'hello', on: true } });
    assert.deepEqual(await host.call({ vine: 'reader', method: 'greet', input: {} }), ['hello', 'hi'], 'a Vine turned on again takes its old place');
  } finally { await host.close(); await w.close(); }
});

test('the owner switches a Vine off and on without a restart, vines.json remembers it, and the Vines that require it follow', async () => {
  const w = await workspace();
  const events: VineEvent[] = [];
  const life: string[] = [];
  const tool: VineTool = { ...defineTool({ name: 'jot', description: 'Jots.', parameters: Type.Object({}), execute: async () => ({ output: [] }) }), effect: 'none' };
  let directory = '';
  const notes = defineVine(ctx => {
    life.push('notes made');
    return {
      name: 'notes', tools: [tool], sections: [section('notes', () => 'notes')],
      methods: { count: method(z.strictObject({}), z.number(), async () => 0) },
      start() { directory = ctx.directory; life.push('notes started'); },
      stop() { life.push('notes stopped'); },
    };
  });
  const reflect = defineVine(ctx => ({
    name: 'reflect', requires: ['notes'], sections: [section('reflect', () => 'reflect')],
    start() { life.push(`reflect started, notes ${ctx.has('notes')}`); },
    stop() { life.push('reflect stopped'); },
  }));
  const core = defineVine(() => ({ name: 'core', essential: true, sections: [section('core', () => 'core')] }));
  const clumsy = defineVine(() => ({ name: 'clumsy', stop() { throw new Error('clumsy stop'); } }));
  const open = () => openTrellis({ home: w.home, dataDirectory: w.dataDirectory, vines: [core, notes, reflect, clumsy], onEvent: event => events.push(event) });
  const state = (host: Awaited<ReturnType<typeof open>>) => host.vines().filter(vine => vine.source === 'built-in' && vine.name !== 'clumsy').map(vine => `${vine.name}:${vine.status}${vine.off ? ':off' : ''}${vine.switchable ? '' : ':fixed'}`);
  const sections = (host: Awaited<ReturnType<typeof open>>) => ['core', 'notes', 'reflect'].filter(name => host.extension(name));
  let host = await open();
  try {
    assert.deepEqual(state(host), ['trellis:loaded:fixed', 'core:loaded:fixed', 'notes:loaded', 'reflect:loaded']);
    assert.equal(directory, join(w.home, 'vines', 'notes'), "a built-in Vine's directory is its name under <home>/vines");
    assert.deepEqual(host.vines().find(vine => vine.name === 'reflect')?.requires, ['notes']);
    life.length = 0;

    assert.equal(await host.call({ vine: 'trellis', method: 'switch', input: { name: 'notes', on: false } }), null);
    assert.deepEqual(state(host), ['trellis:loaded:fixed', 'core:loaded:fixed', 'notes:off:off', 'reflect:off']);
    assert.deepEqual(life.splice(0), ['reflect stopped', 'notes stopped'], 'what requires a Vine stops before it');
    assert.deepEqual(sections(host), ['core']);
    assert.equal(probeTool(host, 'jot'), false);
    await assert.rejects(host.call({ vine: 'notes', method: 'count', input: {} }), fails('vine_off'));
    assert.deepEqual(JSON.parse(await readFile(join(w.home, 'vines.json'), 'utf8')), { off: ['notes'] });
    assert.deepEqual(events.splice(0), [{ vine: 'trellis', event: 'changed', payload: {} }]);
    await assert.rejects(host.call({ vine: 'trellis', method: 'switch', input: { name: 'core', on: false } }), fails('essential_vine'));
    await assert.rejects(host.call({ vine: 'trellis', method: 'switch', input: { name: 'trellis', on: false } }), fails('essential_vine'));
    await assert.rejects(host.call({ vine: 'trellis', method: 'switch', input: { name: 'missing', on: false } }), fails('unknown_vine'));

    // A Vine whose stop throws is off all the same.
    await host.call({ vine: 'trellis', method: 'switch', input: { name: 'clumsy', on: false } });
    assert.equal(host.vines().find(vine => vine.name === 'clumsy')?.status, 'off');
    await host.call({ vine: 'trellis', method: 'switch', input: { name: 'clumsy', on: true } });
    events.length = 0;

    // A user Vine that requires a Vine that is off waits for it.
    await writeFile(join(w.extensions, 'echo.ts'), `export default { name: 'echo', requires: ['notes'] };`);
    await host.reload();
    assert.deepEqual(host.vines().find(vine => vine.name === 'echo')?.status, 'off');

    await host.call({ vine: 'trellis', method: 'switch', input: { name: 'notes', on: true } });
    assert.deepEqual(state(host), ['trellis:loaded:fixed', 'core:loaded:fixed', 'notes:loaded', 'reflect:loaded']);
    assert.deepEqual(life.splice(0), ['notes made', 'notes started', 'reflect started, notes true'], 'a Vine turned on again is a fresh instance');
    assert.deepEqual(sections(host), ['core', 'notes', 'reflect'], 'a Vine turned on again keeps its place in the prompt');
    assert.deepEqual(host.vines().find(vine => vine.name === 'echo')?.status, 'loaded');
    assert.equal(probeTool(host, 'jot'), true);

    // Editing vines.json by hand works too, at the next poll or reload.
    await writeFile(join(w.home, 'vines.json'), JSON.stringify({ off: ['reflect'] }));
    await host.reload();
    assert.deepEqual(state(host), ['trellis:loaded:fixed', 'core:loaded:fixed', 'notes:loaded', 'reflect:off:off']);
    await writeFile(join(w.home, 'vines.json'), '{ "off": [');
    await host.reload();
    assert.deepEqual(state(host).at(-1), 'reflect:off:off', 'a file that is not valid changes nothing');
  } finally { await host.close(); }
  try {
    await writeFile(join(w.home, 'vines.json'), JSON.stringify({ off: ['notes', 'core'] }));
    life.length = 0;
    host = await open();
    assert.deepEqual(state(host), ['trellis:loaded:fixed', 'core:loaded:fixed', 'notes:off:off', 'reflect:off']);
    assert.deepEqual(life, ['notes made', 'notes stopped', 'reflect stopped'], 'a Vine that starts off releases what its factory made');
  } finally { await host.close(); await w.close(); }
});

function probeTool(host: Awaited<ReturnType<typeof openTrellis>>, name: string) {
  return ['core', 'notes', 'reflect'].some(vine => host.extension(vine)?.tools?.some(tool => tool.name === name));
}
