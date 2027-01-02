import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { localDay } from '../../runtime/local-day.js';
import type { Op } from '../../runtime/mind.js';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed } from '../../testing/core.js';
import { promptConstants } from './prompts.js';

function systemTextOf(body: { messages: Array<{ role: string; content: unknown }> }): string {
  return body.messages
    .filter(message => message.role === 'system')
    .map(message =>
      typeof message.content === 'string'
        ? message.content
        : Array.isArray(message.content)
          ? message.content
              .filter((part): part is { type: string; text: string } => typeof part === 'object' && part !== null && 'text' in part)
              .map(part => part.text)
              .join('\n')
          : '',
    )
    .join('\n');
}

test('identity injects the neutral SOUL base constant and non-overriding reply guidance by default', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-identity-'));
  const prompts: string[] = [];
  const server = await gateway((body, response) => {
    prompts.push(systemTextOf(body));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Done.'));
  });
  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Hello.' }),
    );
    await settled(core, conversationId);
    assert.equal(prompts.length, 1);
    assert.ok(prompts[0]!.includes('我是 Wivyn'));
    assert.ok(prompts[0]!.includes('<inner>'));
    assert.ok(promptConstants.base.includes('我是 Wivyn'));
    assert.equal(/热恋|御姐|女友/.test(promptConstants.base), false, 'built-in SOUL_BASE_PROMPT must stay neutral');
    assert.equal(
      promptConstants.reply.includes('与上面的语气习惯冲突时以这里为准'),
      false,
      'reply section must not override custom SOUL tone',
    );
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('home SOUL.md overrides built-in SOUL base while preserving learned self evolution, and empty SOUL.md falls back', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-custom-soul-'));
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'SOUL.md'), '   \n\t  ');

  const prompts: string[] = [];
  let ctx!: ModuleContext;
  let now = new Date(2026, 10, 14, 12).getTime();
  const server = await gateway((body, response) => {
    prompts.push(systemTextOf(body));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Done.'));
  });
  const core = await openCore(root, {
    env: server.env(),
    now: () => now,
    extra: [
      defineModule(c => {
        ctx = c;
        return { name: 'context-soul-probe' };
      }),
    ],
  });
  try {
    const conversationId = await core.root();
    const ask = async (message: string) => {
      const before = prompts.length;
      await core.conversations.submit(
        SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }),
      );
      await settled(core, conversationId);
      const captured = prompts[before];
      assert.ok(captured, `expected system prompt for ${message}`);
      return captured;
    };

    // Whitespace-only SOUL.md falls back to built-in neutral SOUL_BASE_PROMPT.
    const fallbackPrompt = await ask('Check fallback.');
    assert.ok(fallbackPrompt.includes('我是 Wivyn'));

    // Commit learned self narrative & relationship, then write a custom home/SOUL.md.
    const nextDay = localDay(now).nextStart;
    const ops: Op[] = [
      {
        module: 'self',
        op: 'narrative',
        id: JSON.stringify([1]),
        before: null,
        after: {
          id: 1,
          text: 'LEARNED_SELF_NARRATIVE_MARKER',
          generation: 1,
          live_from: nextDay,
          updated_at: nextDay - 1,
        },
      },
      {
        module: 'self',
        op: 'relationship',
        id: JSON.stringify([1]),
        before: null,
        after: {
          id: 1,
          trust: 0,
          ease: 0,
          resonance: 0,
          summary: 'LEARNED_RELATIONSHIP_MARKER',
          live_from: nextDay,
          updated_at: nextDay - 1,
        },
      },
    ];
    const committed = await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Seed learned self state',
      ops,
    });
    assert.deepEqual(committed.rejected, []);

    await writeFile(join(home, 'SOUL.md'), 'CUSTOM_SOUL_IDENTITY_MARKER: concise architect.');
    now = nextDay;

    const customPrompt = await ask('Check custom soul.');
    assert.ok(customPrompt.includes('CUSTOM_SOUL_IDENTITY_MARKER: concise architect.'));
    assert.equal(
      customPrompt.includes(promptConstants.base),
      false,
      'custom SOUL.md must replace built-in SOUL_BASE_PROMPT',
    );
    assert.ok(customPrompt.includes('LEARNED_SELF_NARRATIVE_MARKER'), 'must keep learned self narrative');
    assert.ok(customPrompt.includes('LEARNED_RELATIONSHIP_MARKER'), 'must keep learned self relationship');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('global home AGENTS.md loads before project AGENTS.md and deduplicates when cwd resolves to home', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-global-agents-'));
  const home = join(root, 'home');
  const projectDir = join(root, 'project');
  const homeSymlink = join(root, 'home-link');
  await mkdir(home, { recursive: true });
  await mkdir(projectDir, { recursive: true });
  await symlink(home, homeSymlink);

  await writeFile(join(home, 'AGENTS.md'), 'GLOBAL_AGENTS_MARKER: always verify before shipping.');
  await writeFile(join(projectDir, 'AGENTS.md'), 'PROJECT_AGENTS_MARKER: run pnpm test in this repo.');

  const prompts: string[] = [];
  const server = await gateway((body, response) => {
    prompts.push(systemTextOf(body));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Done.'));
  });
  const core = await openCore(root, { env: server.env() });
  try {
    // 1. Conversation bound to a distinct project directory layers global AGENTS.md before project AGENTS.md.
    const projectConvId = randomUUID();
    await core.conversations.create({ conversationId: projectConvId });
    await core.conversations.update({ action: 'project', conversationId: projectConvId, cwd: projectDir });
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: projectConvId,
        requestId: randomUUID(),
        message: 'Check layered agents.',
      }),
    );
    await settled(core, projectConvId);
    const layered = prompts.at(-1)!;
    const globalIdx = layered.indexOf('GLOBAL_AGENTS_MARKER');
    const projectIdx = layered.indexOf('PROJECT_AGENTS_MARKER');
    assert.ok(globalIdx !== -1, 'expected global AGENTS.md in system prompt');
    assert.ok(projectIdx !== -1, 'expected project AGENTS.md in system prompt');
    assert.ok(globalIdx < projectIdx, 'global AGENTS.md must appear before project AGENTS.md');

    // 2. Conversation whose cwd resolves to `home` (even via symlink) injects home/AGENTS.md only once.
    const homeConvId = randomUUID();
    await core.conversations.create({ conversationId: homeConvId });
    await core.conversations.update({ action: 'project', conversationId: homeConvId, cwd: homeSymlink });
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: homeConvId,
        requestId: randomUUID(),
        message: 'Check deduplicated home agents.',
      }),
    );
    await settled(core, homeConvId);
    const deduped = prompts.at(-1)!;
    const occurrences = deduped.split('GLOBAL_AGENTS_MARKER').length - 1;
    assert.equal(occurrences, 1, `expected global AGENTS.md exactly once when cwd resolves to home, got ${occurrences}`);
    assert.equal(deduped.includes('PROJECT_AGENTS_MARKER'), false);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('system prompt places dynamic tail sections after static guides, omits empty feature_map/hooks, tags skills, and avoids stale tool leaks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-prompt-layout-'));
  const prompts: string[] = [];
  const server = await gateway((body, response) => {
    prompts.push(systemTextOf(body));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Done.'));
  });
  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Check layout.' }),
    );
    await settled(core, conversationId);
    const prompt = prompts[0]!;

    // No empty <feature_map> or inactive <hooks> sections.
    assert.equal(prompt.includes('<feature_map>'), false, 'empty feature_map section must be omitted');
    assert.equal(prompt.includes('<hooks>'), false, 'hooks section must be omitted when no hooks are active');
    // No stale tool names or background-only tool leaks in normal owner turns.
    assert.equal(prompt.includes('exploration_defer'), false, 'ordinary prompt must not leak exploration_defer');
    assert.equal(prompt.includes('bash|edit'), false, 'prompt must not reference removed edit tool');
    assert.equal(prompt.includes('{"provider":"searxng"'), false, 'web section must not dump web.json schema');
    // <skills> is properly tagged and compact.
    assert.match(prompt, /<skills>\n[\s\S]*<\/skills>/);
    // Cache-first ordering: static sections precede dynamic tail, and <environment> is strictly last.
    const idxTask = prompt.indexOf('<task>');
    const idxWeb = prompt.indexOf('<web>');
    const idxProcesses = prompt.indexOf('<processes>');
    const idxAutomations = prompt.indexOf('<automations>');
    const idxChannels = prompt.indexOf('<channels>');
    const idxSkills = prompt.indexOf('<skills>');
    const idxEnv = prompt.indexOf('<environment>');
    assert.ok(idxTask > 0 && idxWeb > idxTask && idxProcesses > idxWeb && idxAutomations > idxProcesses);
    assert.ok(idxChannels > idxAutomations && idxSkills > idxChannels && idxEnv > idxSkills);
    assert.ok(prompt.trimEnd().endsWith('</environment>'), '<environment> must be the final section in system prompt');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
