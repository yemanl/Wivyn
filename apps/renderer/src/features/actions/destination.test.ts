import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

// Inspect the connected callback bodies, not a duplicate navigation implementation.
// A missing binding at any boundary makes the exact destination unreachable.
test('Inbox, both task parents and root preserve exact Action routing without selecting chat', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const inbox = read('../../ProactivePanel.tsx');
  assert.match(inbox, /case 'action_approval':[\s\S]*?proposalId: item\.target\.proposalId/);
  assert.match(inbox, /onReference=\{onReference\} onAction=\{openRecordedAction\}/);
  assert.match(read('../../TaskWorkspace.tsx'), /onAction=\{onAction\}/);
  assert.match(read('../../Execution.tsx'), /onAction=\{onAction\}/);
  assert.ok(read('../../Capabilities.tsx').split('\n').find(line => line.includes('<ExecutionManager'))?.includes('onAction={onAction}'));
  const root = read('../../main.tsx');
  assert.doesNotMatch(root, /onAction=\{[^}]*select\(/);
  assert.match(root, /<ActionDestination/);
});

test('saved result task binding is shared by the existing workspaces independently of ordinary chat', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.match(read('../../ProactivePanel.tsx'), /case 'result':[\s\S]*?onTaskTarget\?\.\(binding\)/);
  assert.match(read('../../main.tsx'), /taskTarget=\{savedTaskTargets\[selected\]\}/);
  assert.match(read('../../Execution.tsx'), /conversationId=\{taskTarget\?\.conversationId \?\? conversationId\}/);
  assert.match(read('../../TaskWorkspace.tsx'), /openedTargetResult\.current\?\.\(\{ \.\.\.target, resultId: detail\.resultId \}\)/);
});
