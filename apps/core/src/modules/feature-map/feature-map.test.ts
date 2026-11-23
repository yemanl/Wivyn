import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient, featureMap } from '@wivyn/protocol';
import { openRuntime } from '../../runtime/runtime.js';
import featureMapModule, { formatFeatureMapPromptSection } from './index.js';

test('featureMap loads valid maps, resolves safe screenshots, and summarizes multiple projects', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-feature-map-'));
  const home = join(root, 'home');
  const projectA = join(root, 'project-a');
  const projectB = join(root, 'project-b');
  const host = await openRuntime({ home, dataDirectory: join(root, 'data'), modules: [featureMapModule] });
  const client = createClient(featureMap, () => ({
    call: (module, method, input) => host.call({ module, method, input }),
    on: () => () => {},
  }));

  try {
    await mkdir(join(projectA, '.wivyn', 'feature-map', 'screens'), { recursive: true });
    await mkdir(projectB, { recursive: true });
    await writeFile(join(projectA, '.wivyn', 'feature-map', 'screens', 'main.png'), Buffer.from([137, 80, 78, 71]));
    // Secret file outside projectA to verify traversal protection
    await writeFile(join(root, 'outside.png'), Buffer.from([137, 80, 78, 71]));

    const mapDoc = {
      version: 1,
      project: 'DemoApp',
      summary: 'Shared UI terminology for DemoApp',
      updatedAt: '2026-11-23T00:00:00Z',
      screens: [
        {
          id: 'main',
          name: 'Main Window',
          summary: 'Primary workspace shell',
          screenshot: 'feature-map/screens/main.png',
          terms: [
            {
              id: 'title-strip',
              term: 'TitleStrip',
              label: '顶部标题条',
              aliases: ['top bar', 'header'],
              category: 'chrome',
              summary: 'Houses window traffic lights, sidebar toggle, and active title.',
              files: ['apps/macos/Wivyn/ContentView.swift'],
              bounds: { x: 0, y: 0, width: 1, height: 0.06 },
            },
          ],
        },
        {
          id: 'escape-attempt',
          name: 'Traversal Screen',
          screenshot: '../../outside.png',
          terms: [],
        },
      ],
    };

    await writeFile(join(projectA, '.wivyn', 'feature-map.json'), JSON.stringify(mapDoc, null, 2));

    const loadedA = await client.load({ cwd: projectA });
    assert.equal(loadedA.exists, true);
    assert.equal(loadedA.error, undefined);
    assert.equal(loadedA.document?.project, 'DemoApp');
    assert.equal(loadedA.resolvedScreenshots?.main, join(projectA, '.wivyn', 'feature-map', 'screens', 'main.png'));
    // Traversal attempt must be silently rejected
    assert.equal(loadedA.resolvedScreenshots?.['escape-attempt'], undefined);

    const loadedB = await client.load({ cwd: projectB });
    assert.equal(loadedB.exists, false);
    assert.equal(loadedB.document, undefined);

    const summaries = await client.list({ cwds: [projectA, projectB] });
    assert.equal(summaries.length, 2);
    assert.deepEqual(summaries[0], {
      cwd: projectA,
      exists: true,
      screenCount: 2,
      termCount: 1,
      updatedAt: '2026-11-23T00:00:00Z',
    });
    assert.deepEqual(summaries[1], {
      cwd: projectB,
      exists: false,
      screenCount: 0,
      termCount: 0,
    });
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('featureMap reports validation and JSON errors gracefully without throwing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-feature-map-err-'));
  const home = join(root, 'home');
  const badJsonProject = join(root, 'bad-json');
  const badSchemaProject = join(root, 'bad-schema');
  const host = await openRuntime({ home, dataDirectory: join(root, 'data'), modules: [featureMapModule] });
  const client = createClient(featureMap, () => ({
    call: (module, method, input) => host.call({ module, method, input }),
    on: () => () => {},
  }));

  try {
    await mkdir(join(badJsonProject, '.wivyn'), { recursive: true });
    await writeFile(join(badJsonProject, '.wivyn', 'feature-map.json'), '{ not valid json');

    await mkdir(join(badSchemaProject, '.wivyn'), { recursive: true });
    await writeFile(join(badSchemaProject, '.wivyn', 'feature-map.json'), JSON.stringify({ version: 2, screens: [] }));

    const resJson = await client.load({ cwd: badJsonProject });
    assert.equal(resJson.exists, true);
    assert.equal(resJson.document, undefined);
    assert.match(resJson.error ?? '', /JSON parse error/);

    const resSchema = await client.load({ cwd: badSchemaProject });
    assert.equal(resSchema.exists, true);
    assert.equal(resSchema.document, undefined);
    assert.match(resSchema.error ?? '', /Schema validation failed/);
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('formatFeatureMapPromptSection formats concise terms and enforces prompt budget', () => {
  const emptyPrompt = formatFeatureMapPromptSection({
    version: 1,
    screens: [{ id: 'empty', name: 'Empty', terms: [] }],
  });
  assert.equal(emptyPrompt, '');

  const prompt = formatFeatureMapPromptSection({
    version: 1,
    screens: [
      {
        id: 'main',
        name: 'Main Window',
        summary: 'Workspace shell',
        terms: [
          {
            id: 'composer',
            term: 'Composer',
            label: '输入区',
            aliases: ['input bar'],
            summary: 'Message editor with attachments and model picker.',
            files: ['apps/macos/Wivyn/Composer.swift'],
          },
        ],
      },
    ],
  });
  assert.match(prompt, /\[Main Window\]/);
  assert.match(prompt, /Composer \(输入区\) \[aka: input bar\]/);
  assert.match(prompt, /apps\/macos\/Wivyn\/Composer\.swift/);

  // Budget cap verification with many terms
  const manyTerms = Array.from({ length: 120 }, (_, i) => ({
    id: `term-${i}`,
    term: `LongComponentTermName_${i}`,
    summary: 'A deliberately descriptive summary to test prompt section truncation budget enforcement.',
    files: [`apps/macos/Wivyn/Component_${i}.swift`],
  }));
  const capped = formatFeatureMapPromptSection({
    version: 1,
    screens: [{ id: 'big', name: 'Large App', terms: manyTerms }],
  });
  assert.ok(capped.length < 6_300);
  assert.match(capped, /additional terms omitted/);
});
