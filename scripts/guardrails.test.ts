import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MAX_NEW_FILE_LINES, runGuardrails } from './guardrails.js';

async function withTempRepo(
  files: Record<string, string>,
  fn: (root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-guardrails-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(root, rel);
      await mkdir(join(full, '..'), { recursive: true });
      await writeFile(full, content);
    }
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('guardrails catch hard TS architecture & boundary violations with actionable fixes', async () => {
  await withTempRepo(
    {
      'apps/core/src/modules/alpha/index.ts': [
        "import { secret } from '../beta/internal.js';",
        'export const t = () => Date.now();',
        'export const bad = secret as any;',
      ].join('\n'),
      'apps/core/src/runtime/helper.ts': "import type { X } from '../modules/alpha/index.js';\nexport type Y = X;\n",
      'packages/protocol/src/wire/foo.ts': 'export const VINE_ERROR = Symbol.for("x");\n',
    },
    async root => {
      const report = await runGuardrails(root);
      const rules = new Set(report.violations.map(v => v.rule));
      assert.ok(rules.has('core-no-cross-module-value-import'));
      assert.ok(rules.has('core-no-date-now'));
      assert.ok(rules.has('ts-no-type-escape'));
      assert.ok(rules.has('core-no-runtime-module-leak'));
      assert.ok(rules.has('no-legacy-aliases'));
      for (const v of report.violations) {
        assert.ok(v.fix.length > 10, `expected actionable fix guidance for ${v.rule}`);
      }
    },
  );
});

test('guardrails allow type-only cross-module imports and enforce Swift design-token & file-size ratchets', async () => {
  const oversized = Array.from({ length: MAX_NEW_FILE_LINES + 5 }, (_, i) => `export const v${i} = ${i};`).join('\n');
  await withTempRepo(
    {
      'apps/core/src/modules/alpha/types.ts': "import type { BetaApi } from '../beta/index.js';\nexport type A = BetaApi;\n",
      'apps/core/src/modules/alpha/huge.ts': oversized,
      'apps/macos/Wivyn/SampleView.swift': [
        'import SwiftUI',
        'struct SampleView: View {',
        '  var body: some View {',
        '    Text("Hi").font(.system(size: 13)).foregroundStyle(Color.black)',
        '      .animation(.spring(response: 0.3, dampingFraction: 0.8), value: true)',
        '  }',
        '}',
      ].join('\n'),
    },
    async root => {
      const report = await runGuardrails(root);
      const rules = new Set(report.violations.map(v => v.rule));
      assert.equal(rules.has('core-no-cross-module-value-import'), false);
      assert.ok(rules.has('file-size-budget'));
      assert.ok(rules.has('swift-design-tokens-font'));
      assert.ok(rules.has('swift-design-tokens-color'));
      assert.ok(rules.has('swift-design-tokens-motion'));
    },
  );
});

test('guardrails detect stale references in .wivyn/feature-map.json and scripts/gui-smoke.ts', async () => {
  await withTempRepo(
    {
      'apps/macos/Wivyn/SampleView.swift':
        'import SwiftUI\nstruct S: View { var body: some View { Text("ok").accessibilityIdentifier("real.button") } }\n',
      '.wivyn/feature-map.json': JSON.stringify({
        version: 1,
        screens: [
          {
            id: 'main',
            name: 'Main',
            terms: [{ id: 'broken', term: 'BrokenView', summary: 'Missing file', files: ['apps/macos/Wivyn/Ghost.swift'] }],
          },
        ],
      }),
      'scripts/gui-smoke.ts': "await clickId(pid, windowId, 'stale.button', 1000);\n",
    },
    async root => {
      const report = await runGuardrails(root);
      const drift = report.violations.filter(v => v.rule === 'feature-map-drift');
      assert.equal(drift.length, 2);
      assert.ok(drift.some(v => v.file === '.wivyn/feature-map.json'));
      assert.ok(drift.some(v => v.file === 'scripts/gui-smoke.ts'));
    },
  );
});
