import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { NestedCallDoc, type TaskId } from '@earendil-works/pi-durable';
import {
  commandDigestOf,
  evaluateFullCommandForCheck,
  redactTierAText,
  redactTierAValue,
  sanitizeCodemodeCallRow,
} from '../../runtime/codemode-evidence.js';
import { BACKGROUND_CONTEXT } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { TurnWorkspaceManager, remapHostPathToWorkspace } from '../task/workspace.js';
import { collectNestedEvidence, IssuedDoc, safeStore, sanitizeToolResultFinal } from './helpers.js';
import { type Body, lastUserText, submit, toolMsgsAfterLastUser } from './test-support.js';

const redactors = { redactText: redactTierAText, redactValue: redactTierAValue };

test('compile-only options and quoted whitespace remain distinct in shell evidence', () => {
  for (const command of [
    'go test -c ./pkg',
    'go test ./pkg -c',
    'go test "-c" ./pkg',
    "go test ./pkg '-c'",
    'go test --c=true',
  ]) {
    assert.equal(evaluateFullCommandForCheck(command).commandEligibleForCheck, false);
  }
  assert.equal(evaluateFullCommandForCheck('go test ./pkg').commandMatchesKnownCheck, true);
  assert.equal(commandDigestOf('go    test ./pkg'), commandDigestOf('go test ./pkg'));
  assert.notEqual(commandDigestOf('go test -run "a  b"'), commandDigestOf('go test -run "a b"'));
});

test('sparse discovery IDs and calls beyond 256 are recovered without raw rows', async () => {
  const result = await collectNestedEvidence({
    parentTaskId: 1 as TaskId,
    parentCallId: 'cm',
    rawCalls: [],
    now: () => 1,
    callCtx: BACKGROUND_CONTEXT,
    redactors,
    snapshot: (async (token: unknown, _owner: unknown, key: unknown) => {
      if (token === IssuedDoc) return { count: 257 };
      if (token === NestedCallDoc && (key === 'c2' || key === 'c257'))
        return {
          kind: 'nested',
          taskId: key === 'c2' ? 2 : 257,
          result: { isError: false, diagnostics: [] },
        };
      return undefined;
    }) as never,
    getTask: (async () => ({
      input: { kind: 'nested', call: { name: 'write', arguments: { path: 'file' } } },
    })) as never,
  });
  assert.deepEqual(
    result.entries.map(e => e.nestedCallId),
    ['cm/c2', 'cm/c257'],
  );
  assert.equal(result.meta.hasEdit, true);
});

test('generated path digits are exempt only in the owning directory and still undergo exact redaction', () => {
  const dir = '/managed/tool-output/one';
  const stamp = '1798500000003';
  const path = dir + '/connector-example-' + stamp + '-deadbeef.txt';
  const result = { output: [{ type: 'text' as const, text: path }], details: { spillPath: path } };
  for (const [root, secret, expected] of [
    [dir, 'absent', path],
    [dir, 'example', path.replace('example', '[REDACTED]')],
    [dir, stamp, path.replace(stamp, '[REDACTED]')],
    [dir + '2', 'absent', path.replace(stamp, '[REDACTED]')],
  ] as const) {
    const clean = sanitizeToolResultFinal(
      result,
      {
        ...redactors,
        redactText: (text, ranges) => redactTierAText(text, ranges).replaceAll(secret, '[REDACTED]'),
      },
      { dirs: [root], sanitizeStructuredOutput: true },
    );
    assert.deepEqual(clean.output, [{ type: 'text', text: expected }]);
    assert.deepEqual(clean.details, { spillPath: expected });
  }
});

test('sensitive store keys are omitted without aliasing and cut previews never expose fragments', () => {
  const key = 'sk-ant-api03-SensitiveKey123456789012345678901234567890';
  assert.deepEqual(
    safeStore({ [key]: 1, '[REDACTED]': 2, password: 'sensitive', n: 4111111111111111 }, redactors),
    { '[REDACTED]': 2, password: '[REDACTED]', n: '[REDACTED]' },
  );
  const row = sanitizeCodemodeCallRow(
    {
      id: 1,
      name: 'read',
      args: 'x'.repeat(180) + 'partial-secret',
      error: 'e'.repeat(480) + 'partial-secret',
      status: 'error',
    },
    redactors,
  );
  assert.ok(row);
  assert.doesNotMatch(JSON.stringify(row), /partial-secret/);
});

test('dry_run maps host aliases and restart never forks over staged child edits', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cm-stage-'));
  const project = join(root, 'project');
  const mount = join(root, 'mount');
  const alias = join(root, 'alias');
  await mkdir(project);
  await mkdir(mount);
  await symlink(project, alias);
  const file = join(project, 'new file.txt');
  const spellings = [
    pathToFileURL(file).href,
    '~/' + relative(homedir(), file),
    project + '/sub/../new file.txt',
    join(alias, 'new file.txt'),
  ];
  for (const path of spellings)
    assert.equal(remapHostPathToWorkspace(path, project, mount), join(mount, 'new file.txt'));
  let leases = 0;
  t.mock.method(TurnWorkspaceManager.prototype, 'acquire', async ({ branch }: { branch: string }) => {
    leases++;
    return {
      branch,
      mountPath: mount,
      projectCwd: project,
      release: async () => {},
      finalize: async () => {
        throw Error('unexpected finalize');
      },
    };
  });
  t.mock.method(TurnWorkspaceManager.prototype, 'isManagedMountPath', (path: string) => path === mount);
  let staged = false;
  let parentResult = '';
  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const results = toolMsgsAfterLastUser(body);
    if (lastUserText(body).startsWith('[Subagent ')) {
      response.end(streamed('Ack.'));
      return;
    }
    if (lastUserText(body).includes('CHILD_STAGED')) {
      if (!results.length) {
        response.end(
          toolCalls({
            id: 'staged',
            name: 'codemode',
            arguments: {
              code:
                'for (const path of ' +
                JSON.stringify(spellings) +
                ') await tools.write({path,content:"staged"}); return "wrote";',
            },
          }),
        );
      } else {
        staged = true;
      }
      return;
    }
    if (!results.length)
      response.end(
        toolCalls({
          id: 'parent',
          name: 'spawn_agent',
          arguments: {
            agent_type: 'worker',
            mode: 'dry_run',
            message: 'CHILD_STAGED',
          },
        }),
      );
    else if (results.length === 1) {
      const parsed = JSON.parse(results[0]!.content) as { agent_id: string };
      response.end(
        toolCalls({
          id: 'parent-wait',
          name: 'wait_agent',
          arguments: { targets: [parsed.agent_id] },
        }),
      );
    } else {
      parentResult = results[1]!.content;
      response.end(streamed('Interrupted.'));
    }
  });
  let core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    await submit(core, conversationId, 'Run staged workflow.');
    await until(() => staged);
    assert.equal(await readFile(join(mount, 'new file.txt'), 'utf8'), 'staged');
    await assert.rejects(readFile(file), { code: 'ENOENT' });
    await core.close();
    core = await openCore(root, { env: server.env() });
    await settled(core, conversationId);
    assert.equal(leases, 1);
    assert.match(parentResult, /interrupted/i);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('dry_run remaps Pi read/edit spelling variants of host project paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cm-spell-'));
  try {
    const mount = join(root, 'mount');
    const spaced = join(root, 'my project');
    const curly = join(root, 'Bob\u2019s Project');
    const straight = join(root, "Ann's Project");
    const accent = join(root, 'caf\u00e9');
    const cases: Array<[string, string, string]> = [
      [join(root, 'my\u00A0project', 'a.txt'), spaced, 'a.txt'],
      [pathToFileURL(join(root, 'my\u00A0project', 'a.txt')).href, spaced, 'a.txt'],
      [join(root, "Bob's Project", 'a.txt'), curly, 'a.txt'],
      [join(root, 'Ann\u2019s Project', 'a.txt'), straight, 'a.txt'],
      [join(root, 'cafe\u0301', 'a.txt'), accent, 'a.txt'],
      [join(root, 'caf\u00e9', 'a.txt'), join(root, 'cafe\u0301'), 'a.txt'],
    ];
    for (const [path, project, rel] of cases)
      assert.equal(remapHostPathToWorkspace(path, project, mount), join(mount, rel), JSON.stringify(path));
    // Unrelated outside paths stay untouched, and a regular file used as a directory does not throw.
    assert.equal(remapHostPathToWorkspace(join(root, 'other', 'a.txt'), spaced, mount), join(root, 'other', 'a.txt'));
    const { writeFile } = await import('node:fs/promises');
    const plain = join(root, 'plain.txt');
    await writeFile(plain, 'x');
    assert.equal(remapHostPathToWorkspace(join(plain, 'child.txt'), spaced, mount), join(plain, 'child.txt'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
