import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tsImport } from 'tsx/esm/api';

// Exercise the real store and its persistence boundary, without copying its implementation.
test('desktop layout persists only a bounded width and never restores panel or Engine data', async () => {
  let stored = null;
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
    removeItem: () => { stored = null; },
  } });
  try {
    const { useShellStore: store } = await tsImport('../apps/renderer/src/shell-store.ts', import.meta.url);
    store.getState().setPanel('memories');
    store.getState().setSidebarWidth(287.4);
    assert.deepEqual(JSON.parse(stored), { state: { sidebarWidth: 287 }, version: 0 });
    for (const [input, expected] of [[20, 200], [1000, 360], [NaN, 360], [Infinity, 360]]) {
      store.getState().setSidebarWidth(input);
      assert.equal(store.getState().sidebarWidth, expected);
    }
    for (const [value, expected] of [[null, 240], [{ sidebarWidth: '300' }, 240], [{ sidebarWidth: -1 }, 200], [{ sidebarWidth: 9999 }, 360], [{ sidebarWidth: 275, panel: 'proactive', setPanel: null, snapshot: 'private' }, 275]]) {
      store.setState({ panel: null });
      stored = JSON.stringify({ state: value, version: 0 });
      await store.persist.rehydrate();
      assert.equal(store.getState().sidebarWidth, expected);
      assert.equal(store.getState().panel, null);
      assert.equal(typeof store.getState().setPanel, 'function');
      assert.equal('snapshot' in store.getState(), false);
    }
    stored = '{invalid';
    await store.persist.rehydrate();
    assert.equal(store.getState().sidebarWidth, 275);
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('Storage unavailable'); } });
    assert.doesNotThrow(() => store.getState().setSidebarWidth(260));
    assert.doesNotThrow(() => store.getState().setPanel('capabilities'));
    assert.equal(store.getState().sidebarWidth, 260);
    assert.equal(store.getState().panel, 'capabilities');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});
