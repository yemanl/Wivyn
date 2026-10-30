import assert from 'node:assert/strict';
import test from 'node:test';
import { nextView } from './mermaid-view';

test('streaming holds the last valid frame or shows a draft, and settled syntax errors report line and column as plain text', () => {
  const draft = nextView({ source: 'flowchart TD\n  A -->', isIncomplete: true, lastGood: null });
  assert.deepEqual(draft, { kind: 'draft', source: 'flowchart TD\n  A -->' });

  const first = 'flowchart TD\n  A[Pergola] --> B[Heartwood]';
  assert.deepEqual(nextView({ source: first, isIncomplete: true, lastGood: null }), { kind: 'diagram', source: first });

  const held = nextView({ source: `${first}\n  B -->`, isIncomplete: true, lastGood: first });
  assert.deepEqual(held, { kind: 'diagram', source: first });

  for (const sample of [
    'sequenceDiagram\n  Pergola->>Heartwood: submit\n  Heartwood-->>Pergola: snapshot',
    'stateDiagram-v2\n  [*] --> Idle\n  Idle --> Working: submit',
    'erDiagram\n  CONVERSATION ||--o{ TURN : owns',
    'gantt\n  title Milestone\n  dateFormat YYYY-MM-DD\n  Task :a1, 2026-10-28, 2d',
  ]) {
    assert.equal(nextView({ source: sample, isIncomplete: false, lastGood: null }).kind, 'diagram');
  }

  const broken = 'flowchart TD\n  A -->';
  const failed = nextView({ source: broken, isIncomplete: false, lastGood: first });
  assert.equal(failed.kind, 'error');
  assert.match(failed.diagnostic, /^syntax，第 \d+ 行第 \d+ 列/m);
});
