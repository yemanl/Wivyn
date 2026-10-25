import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { DesktopWindowState, fitWindowBounds, type WindowBounds } from './window-bounds.js';

const large = { x: 0, y: 30, width: 1920, height: 1050 };
const small = { x: 0, y: 0, width: 1280, height: 900 };
function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wivyn-window-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function host(area = small) {
  let bounds = { x: 50, y: 60, width: 900, height: 700 };
  const mode = { maximized: false, fullscreen: false, minimized: false, destroyed: false };
  let minimum = { width: 0, height: 0 };
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => mode.destroyed, isMaximized: () => mode.maximized, isFullScreen: () => mode.fullscreen, isMinimized: () => mode.minimized,
    getNormalBounds: () => ({ ...bounds }), setBounds: (value: WindowBounds) => { bounds = value; },
    setMinimumSize: (width: number, height: number) => { minimum = { width, height }; },
  });
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => [{ workArea: area }], getPrimaryDisplay: () => ({ workArea: area }) });
  return { window, screen, mode, set: window.setBounds, get: window.getNormalBounds, minimum: () => minimum };
}

test('defaults center 1440x900 with margins where possible and clamp small work areas', () => {
  assert.deepEqual(fitWindowBounds(undefined, [large], large), { x: 240, y: 105, width: 1440, height: 900 });
  assert.deepEqual(fitWindowBounds(undefined, [small], small), { x: 24, y: 24, width: 1232, height: 852 });
});

test('minimum expansion precedes position clamping on removed and current displays', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.deepEqual(fitWindowBounds({ x: 1920, y: 0, width: 800, height: 600 }, [area], area), { x: 1020, y: 0, width: 900, height: 600 });
  assert.deepEqual(fitWindowBounds({ x: 1120, y: 580, width: 800, height: 500 }, [area], area), { x: 1020, y: 480, width: 900, height: 600 });
  const tiny = { x: -800, y: 20, width: 800, height: 500 };
  assert.deepEqual(fitWindowBounds(undefined, [tiny], tiny), tiny);
  assert.deepEqual(fitWindowBounds({ x: 0, y: 900, width: 100, height: 100 }, [tiny], tiny), tiny);
});

test('negative displays preserve exact bounds; partial, oversized and removed displays fit their work area', () => {
  const left = { x: -1600, y: -200, width: 1600, height: 1000 };
  const saved = { x: -1500, y: -100, width: 1000, height: 700 };
  assert.deepEqual(fitWindowBounds(saved, [large, left], large), saved);
  assert.deepEqual(fitWindowBounds({ ...saved, x: -1800 }, [large, left], large), { ...saved, x: -1600 });
  assert.deepEqual(fitWindowBounds(saved, [small], small), { x: 0, y: 0, width: 1000, height: 700 });
  assert.deepEqual(fitWindowBounds({ x: 9000, y: 9000, width: 4000, height: 3000 }, [small], small), small);
});

test('real filesystem roundtrip atomically replaces private versioned preferences', t => {
  const dir = directory(t);
  const state = new DesktopWindowState(dir);
  state.save(small); state.save(large);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'desktop-window-state.json'), 'utf8')), { schemaVersion: 1, bounds: large });
  assert.equal(statSync(join(dir, 'desktop-window-state.json')).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir), ['desktop-window-state.json']);
  assert.deepEqual(new DesktopWindowState(dir).fit(host(large).screen), large);
});

test('corrupt, future-version and invalid geometry preferences default without throwing; write failure stays nonfatal', t => {
  const dir = directory(t);
  let warnings = 0;
  for (const bytes of ['{', JSON.stringify({ schemaVersion: 2, bounds: large }), JSON.stringify({ schemaVersion: 1, bounds: { ...large, width: -1 } }), JSON.stringify({ schemaVersion: 1, bounds: { ...large, x: 1.5 } })]) {
    writeFileSync(join(dir, 'desktop-window-state.json'), bytes);
    assert.deepEqual(new DesktopWindowState(dir, () => warnings++).fit(host().screen), fitWindowBounds(undefined, [small], small));
  }
  const broken = new DesktopWindowState(join(dir, 'missing'), () => warnings++);
  assert.doesNotThrow(() => broken.save(large));
  assert.equal(warnings, 5);
});

test('close and quit flush pending bounds, max/fullscreen never replace normal, recreation reloads and listeners detach', t => {
  const dir = directory(t);
  const state = new DesktopWindowState(dir);
  const h = host();
  const binding = state.bind(h.window, h.screen);
  h.window.emit('move');
  h.mode.maximized = true;
  h.set(small); h.window.emit('resize'); binding.flush();
  const saved = { x: 50, y: 60, width: 900, height: 700 };
  assert.deepEqual(new DesktopWindowState(dir).fit(h.screen), saved);
  h.mode.maximized = false; h.mode.fullscreen = true;
  h.window.emit('resize'); h.window.emit('close');
  assert.deepEqual(new DesktopWindowState(dir).fit(h.screen), saved);
  h.mode.fullscreen = false; h.set({ ...saved, x: 70 }); h.window.emit('move'); h.window.emit('close');
  assert.deepEqual(new DesktopWindowState(dir).fit(h.screen), { ...saved, x: 70 });
  h.mode.destroyed = true; h.window.emit('closed');
  assert.equal(h.screen.listenerCount('display-removed'), 0);
  assert.deepEqual(state.fit(h.screen), { ...saved, x: 70 });
});

test('move debounce persists while open and resident hide flush survives immediate recreation', async t => {
  const dir = directory(t);
  const state = new DesktopWindowState(dir);
  const h = host();
  const binding = state.bind(h.window, h.screen);
  h.set({ x: 80, y: 90, width: 900, height: 700 }); h.window.emit('move');
  await delay(250);
  assert.deepEqual(new DesktopWindowState(dir).fit(h.screen), h.get());
  h.set({ x: 100, y: 110, width: 900, height: 700 }); h.window.emit('resize');
  binding.flush();
  h.mode.destroyed = true; h.window.emit('closed');
  assert.deepEqual(state.fit(h.screen), h.get());
  const replacement = host();
  replacement.set(state.fit(replacement.screen));
  state.bind(replacement.window, replacement.screen);
  assert.deepEqual(replacement.get(), h.get());
  replacement.window.emit('closed');
});

test('simulated OS display events correct normal bounds and defer maximized correction until restore', t => {
  const state = new DesktopWindowState(directory(t));
  const h = host(large);
  state.bind(h.window, h.screen);
  h.set({ x: 1400, y: 500, width: 500, height: 500 }); h.window.emit('move');
  h.screen.getAllDisplays = () => [{ workArea: small }]; h.screen.getPrimaryDisplay = () => ({ workArea: small });
  h.screen.emit('display-removed');
  assert.deepEqual(h.get(), { x: 380, y: 300, width: 900, height: 600 });
  h.mode.maximized = true;
  h.screen.getAllDisplays = () => [{ workArea: { ...small, width: 600 } }]; h.screen.getPrimaryDisplay = () => ({ workArea: { ...small, width: 600 } });
  h.screen.emit('display-metrics-changed');
  assert.equal(h.get().x, 380);
  h.mode.maximized = false; h.window.emit('unmaximize');
  assert.equal(h.get().x, 0);
  assert.deepEqual(h.minimum(), { width: 600, height: 600 });
  h.screen.getAllDisplays = () => [{ workArea: { ...small, width: 500, height: 400 } }];
  h.screen.getPrimaryDisplay = () => ({ workArea: { ...small, width: 500, height: 400 } });
  h.screen.emit('display-metrics-changed');
  assert.deepEqual(h.minimum(), { width: 500, height: 400 });
  assert.deepEqual(h.get(), { x: 0, y: 0, width: 500, height: 400 });
  h.window.emit('closed');
});
