import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createResidentController, type ResidentHost, type ResidentStatus } from './controller.js';

function fixture(trayAvailable = true, failShutdownOnce = false) {
  const events = new Map<string, (event: { preventDefault(): void }) => void>();
  const statuses: ResidentStatus[] = [];
  let shown = 0, hidden = 0, quit = 0, stopped = 0, trays = 0, removed = 0, suspended = 0, wakes = 0;
  let actions: Parameters<ResidentHost['createTray']>[0] | null = null;
  let finish: () => void = () => {};
  const closing = new Promise<void>(resolve => { finish = resolve; });
  const subscribe = (name: string, listener: (event: { preventDefault(): void }) => void) => {
    assert.equal(events.has(name), false); events.set(name, listener); return () => { events.delete(name); };
  };
  const controller = createResidentController({
    onClose: cb => subscribe('close', cb), onBeforeQuit: cb => subscribe('quit', cb), onActivate: cb => subscribe('activate', cb),
    onSuspend: cb => subscribe('suspend', cb), onResume: cb => subscribe('resume', cb), onShutdown: cb => subscribe('shutdown', cb),
    showWindow() { shown++; }, hideWindow() { hidden++; }, quitApp() { quit++; },
    createTray(value) { actions = value; trays++; return trayAvailable ? { dispose() { removed++; } } : null; },
    status(value) { statuses.push(value); },
    async shutdownEngine() { stopped++; if (failShutdownOnce && stopped === 1) throw new Error('synthetic private shutdown detail'); await closing; }, suspendEngine() { suspended++; }, wakeEngine() { wakes++; },
  });
  return { controller, events, statuses, get actions() { return actions!; }, finish,
    counts: () => ({ shown, hidden, quit, stopped, trays, removed, suspended, wakes }),
    emit(name: string) { let prevented = false; events.get(name)?.({ preventDefault() { prevented = true; } }); return prevented; },
  };
}
test('default close performs ordered full Quit; no close interception during shutdown; listeners disposed once', async () => {
  const f = fixture();
  assert.equal(f.controller.status().availability, 'disabled');
  assert.equal(f.emit('close'), true);
  const done = f.controller.quit();
  assert.equal(f.controller.status().phase, 'quitting');
  assert.equal(f.emit('close'), false);
  f.emit('resume'); f.emit('activate');
  await Promise.resolve();
  assert.equal(f.counts().stopped, 1); assert.equal(f.counts().quit, 0);
  f.finish(); await done;
  assert.equal(f.counts().quit, 1); assert.equal(f.events.size, 0);
  f.controller.dispose(); await f.controller.quit();
  assert.equal(f.counts().quit, 1);
});
test('explicit resident keeps existing Engine, repeated activation only opens windows; sleep/resume and complete Quit differ', async () => {
  const f = fixture();
  await f.controller.apply({ enabled: true, notifications: false });
  await f.controller.apply({ enabled: true, notifications: true });
  assert.equal(f.counts().trays, 1);
  assert.equal(f.emit('close'), true); assert.equal(f.counts().hidden, 1); assert.equal(f.counts().stopped, 0);
  f.emit('activate'); f.actions.open(); f.emit('activate'); assert.equal(f.counts().shown, 3);
  f.emit('resume'); assert.equal(f.counts().wakes, 0);
  f.emit('suspend'); f.emit('suspend'); assert.equal(f.counts().suspended, 1);
  assert.equal(f.controller.status().phase, 'sleeping');
  f.emit('resume'); f.emit('resume'); assert.equal(f.counts().wakes, 1);
  f.actions.quit(); f.emit('resume'); const done = f.controller.quit();
  f.finish(); await done;
  assert.equal(f.counts().stopped, 1); assert.equal(f.counts().removed, 1); assert.equal(f.events.size, 0);
});
test('unavailable/lost tray always opens a return path; close falls back to Quit; disabling resident shows window', async () => {
  for (const available of [false, true]) {
    const f = fixture(available);
    await f.controller.apply({ enabled: true, notifications: false });
    if (available) f.actions.unavailable();
    assert.equal(f.controller.status().availability, 'unavailable');
    assert.equal(f.controller.status().error, 'tray_unavailable'); assert.ok(f.counts().shown > 0);
    f.emit('close'); const done = f.controller.quit(); f.finish(); await done;
    assert.equal(f.counts().hidden, 0); assert.equal(f.counts().quit, 1);
  }
  const f = fixture(); await f.controller.apply({ enabled: true, notifications: false });
  await f.controller.apply({ enabled: false, notifications: false });
  assert.equal(f.counts().shown, 1); assert.equal(f.counts().removed, 1); f.controller.dispose();
});
test('OS shutdown and app before-quit seal the controller; malformed settings reject', async () => {
  for (const name of ['quit', 'shutdown']) {
    const f = fixture(); await f.controller.apply({ enabled: true, notifications: false });
    await assert.rejects(f.controller.apply({ enabled: true, notifications: false, unknown: true } as never), /invalid_input/);
    assert.equal(f.emit(name), true);
    await assert.rejects(f.controller.apply({ enabled: true, notifications: false }), /runtime_unavailable/);
    const done = f.controller.quit(); f.finish(); await done;
    assert.equal(f.counts().stopped, 1); assert.equal(f.events.size, 0);
  }
});
test('failed Engine shutdown stays visible and retains resources until an explicit successful Quit retry', async () => {
  const f = fixture(true, true); await f.controller.apply({ enabled: true, notifications: false });
  await assert.rejects(f.controller.quit(), /shutdown_failed/);
  assert.equal(f.controller.status().error, 'shutdown_failed'); assert.equal(f.counts().quit, 0);
  assert.equal(f.counts().removed, 0); assert.equal(f.events.size, 6);
  f.emit('resume'); assert.equal(f.counts().wakes, 0);
  const done = f.controller.quit(); f.finish(); await done;
  assert.equal(f.counts().quit, 1); assert.equal(f.counts().removed, 1); assert.equal(f.events.size, 0);
});
