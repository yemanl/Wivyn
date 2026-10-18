import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { withholdTaskAdmissionsInMain } from '../tests/desktop/task-confirmation-transport.ts';

const globals = globalThis;

test('spec-local admission interceptor installs in ESM without require and leaves ordinary worker traffic live', () => {
  const originalEmit = EventEmitter.prototype.emit;
  const sent = [];
  const worker = Object.assign(new EventEmitter(), { postMessage(request) { sent.push(request); } });
  const originalPost = worker.postMessage;
  try {
    withholdTaskAdmissionsInMain(undefined, 1);
    worker.emit('message', { schemaVersion: 1, kind: 'health' });
    const state = globals.__confirmationSeam; assert.ok(state);
    assert.equal(state.installed, true); assert.equal(EventEmitter.prototype.emit, originalEmit);
    const chat = { schemaVersion: 1, operation: 'submit' };
    const task = { schemaVersion: 7, operation: 'task_admit' };
    const compare = { schemaVersion: 12, operation: 'task_admission_compare' };
    worker.postMessage(chat); worker.postMessage(task); worker.postMessage(compare); worker.postMessage(task);
    assert.deepEqual(sent, [chat, compare, task]); assert.equal(state.dropped, 1);
    assert.equal(worker.postMessage, originalPost);
  } finally {
    globals.__confirmationSeam?.restore(); EventEmitter.prototype.emit = originalEmit;
    delete globals.__confirmationSeam;
  }
});

test('serialized Main callback needs no runner scope, captures only health and withholds exactly two admissions', () => {
  const originalEmit = EventEmitter.prototype.emit;
  const sent = [];
  let receiver;
  const worker = Object.assign(new EventEmitter(), { postMessage(request) { receiver = this; sent.push(request); } });
  const originalPost = worker.postMessage;
  const scope = { process };
  try {
    runInNewContext(`(${withholdTaskAdmissionsInMain.toString()})(undefined, 2)`, scope);
    const state = scope.__confirmationSeam; assert.ok(state);
    worker.emit('message', { schemaVersion: 7, kind: 'health' }); assert.equal(state.installed, false);
    new EventEmitter().emit('message', { schemaVersion: 1, kind: 'health' }); assert.equal(state.installed, false);
    worker.emit('message', { schemaVersion: 1, kind: 'health' }); assert.equal(state.installed, true);
    const first = { schemaVersion: 7, operation: 'task_admit', input: { conversationId: 'A' } };
    const second = { schemaVersion: 7, operation: 'task_admit', input: { conversationId: 'B' } };
    const legacy = { schemaVersion: 6, operation: 'task_create' };
    const close = { schemaVersion: 1, operation: 'close' };
    worker.postMessage(first); worker.postMessage(legacy); worker.postMessage(second); worker.postMessage(close); worker.postMessage(first);
    assert.equal(state.dropped, 2); assert.deepEqual(sent, [legacy, close, first]); assert.equal(receiver, worker);
    assert.equal(EventEmitter.prototype.emit, originalEmit); assert.equal(worker.postMessage, originalPost);
  } finally { scope.__confirmationSeam?.restore(); EventEmitter.prototype.emit = originalEmit; }
});

test('explicit seam restoration removes a pending observer or an incompletely consumed post interceptor', () => {
  const originalEmit = EventEmitter.prototype.emit;
  try {
    withholdTaskAdmissionsInMain(undefined, 2); globals.__confirmationSeam.restore();
    assert.equal(EventEmitter.prototype.emit, originalEmit);
    const sent = [];
    const worker = Object.assign(new EventEmitter(), { postMessage(request) { sent.push(request); } });
    const originalPost = worker.postMessage;
    withholdTaskAdmissionsInMain(undefined, 2); worker.emit('message', { schemaVersion: 1, kind: 'health' });
    globals.__confirmationSeam.restore(); worker.postMessage({ schemaVersion: 7, operation: 'task_admit' });
    assert.equal(sent.length, 1); assert.equal(worker.postMessage, originalPost); assert.equal(globals.__confirmationSeam.dropped, 0);
  } finally {
    globals.__confirmationSeam?.restore(); EventEmitter.prototype.emit = originalEmit;
    delete globals.__confirmationSeam;
  }
});
