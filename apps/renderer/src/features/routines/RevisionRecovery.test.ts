import { Button } from '../../components/ui/button.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Routine, RoutineProposal } from '@wivyn/contracts';
import { createRepairSession, createRoutineRepair } from './repair-controller.js';
import { RevisionRecovery } from './RevisionRecovery.js';
const routine: Routine = { routineId: randomUUID(), conversationId: randomUUID(), revision: 3, status: 'paused', title: '<Saved title>', content: '<script>Saved instructions</script>\n中文', schedule: { kind: 'weekly', zone: 'Asia/Tokyo', weekdays: [2, 6], time: '14:05' }, capabilities: [{ id: randomUUID(), label: '<Saved pair>' }], budget: { modelRequests: 3, toolCalls: 0, durationMs: 123457 }, confirmedAt: '2026-10-21T00:00:00.000Z', nextAt: null };
async function fixture() {
  const session = createRepairSession(); let reads = 0, sends = 0;
  const repair = createRoutineRepair({ async capabilities() { return routine.capabilities; }, async routine() { reads++; return { ...routine, revision: 4 }; }, async propose(): Promise<RoutineProposal> { sends++; throw new Error('conflict'); }, async proposal() { throw new Error(); } }, session, () => {});
  repair.open(routine); await repair.refresh(); await assert.rejects(repair.review()!.execute());
  const render = (disabled = false, connected = true) => renderToStaticMarkup(createElement(RevisionRecovery, { controller: repair, state: repair.state(), disabled, connected }));
  return { repair, session, render, reads: () => reads, sends: () => sends };
}
test('current saved full public definition is inert, distinctly labelled, with explicit replacement/activation/separate consent', async () => {
  const f = await fixture(); f.repair.field('toolCalls', ''); await f.repair.inspectRevision();
  const html = f.render();
  for (const expected of ['Inspected current saved plan', 'revision 4, paused', '&lt;Saved title&gt;', '&lt;script&gt;Saved instructions&lt;/script&gt;\n中文', 'weekly', 'Asia/Tokyo', '14:05', '2, 6', '&lt;Saved pair&gt;', routine.capabilities[0]!.id, routine.conversationId, routine.routineId, '3 model requests; 0 tool executions; 123457 milliseconds', 'Fresh review and separate exact confirmation', 'replace the current saved definition', 'eligible due work may start immediately', 'Run now is separate', 'Cancel inspection']) assert.ok(html.includes(expected), expected);
  assert.ok(!html.includes('<script>')); assert.equal(f.reads(), 1); assert.equal(f.sends(), 1);
  assert.equal(f.session.draft()!.expectedRevision, 3); assert.equal(f.session.draft()!.fields.toolCalls, '');
});
function buttons(node: React.ReactNode): React.ReactElement<any>[] {
  if (!React.isValidElement(node)) return [];
  const el = node as React.ReactElement<any>;
  return [...(el.type === Button ? [el] : []), ...React.Children.toArray(el.props.children).flatMap(buttons)];
}
test('mouse/direct keyboard activation cannot inspect/adopt/cancel through busy, disconnected or unresolved guards', async () => {
  for (const mode of ['busy', 'disconnected', 'retained', 'executing'] as const) {
    const f = await fixture(); await f.repair.inspectRevision(); const before = f.session.draft();
    if (mode === 'retained') f.session.retain(async () => {});
    if (mode === 'executing') f.session.beginExecution(async () => {});
    let tree!: ReturnType<typeof RevisionRecovery>;
    function Capture() { tree = RevisionRecovery({ controller: f.repair, state: f.repair.state(), disabled: mode === 'busy', connected: mode !== 'disconnected' }); return tree; }
    renderToStaticMarkup(createElement(Capture));
    for (const button of buttons(tree)) button.props.onClick();
    assert.equal(f.session.draft(), before); assert.equal(f.reads(), 1); assert.equal(f.sends(), 1);
    for (const key of ['Enter', ' ']) {
      let prevented = false; tree.props.onKeyDown({ key, preventDefault() { prevented = true; }, nativeEvent: { isComposing: true, keyCode: 229 } }); assert.equal(prevented, true);
    }
  }
});
