import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ToolResultMessage } from '@earendil-works/pi-ai';
import { ToolTask } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, defineModule, hook, type ModuleTool } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { createContextCapture } from '../../testing/harness/controls.js';
import { isRecord } from './helpers.js';

const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

for (const target of ['apply_patch', 'codemode']) {
  for (const boundary of ['before', 'after']) {
    for (const overlap of target === 'apply_patch' ? [false] : [false, true]) {
      test('restart ' + boundary + ' ' + target + ' afterTool, overlap=' + overlap, async () => {
        const root = await mkdtemp(join(tmpdir(), 'cm-boundary-'));
        const file = join(root, 'sample.js');
        await writeFile(file, 'let x = 1;');
        const edit =
          'tools.apply_patch({ patch: "*** Begin Patch\\n*** Update File: sample.js\\n@@\\n-let x = 1;\\n+let x = 2;\\n*** End Patch" })';
        const verify = 'tools.bash({command:"node --check sample.js"})';
        const code = [
          'await api("read");',
          overlap
            ? 'await Promise.all([' + verify + ',' + edit + ']);'
            : 'await ' + edit + '; await ' + verify + ';',
          'try { await tools.read({path:"sk-ant-api03-SubjectCanary123456789012345678901234567890"}); } catch {}',
          'text("a".repeat(560000) + "MIDDLE_CANARY" + "z".repeat(560000));',
          'image({type:"image",mimeType:"image/png",data:"' + image + '"});',
          'const value = { password: "opaque" + "Credential42", card: Number("41111111" + "11111111") };',
          'store("saved", value);',
          'return value;',
        ].join('\n');
        const server = await gateway((body: { messages: { role: string }[] }, response) => {
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          response.end(
            body.messages.some(m => m.role === 'tool')
              ? streamed('Done.')
              : toolCalls({ id: 'boundary', name: 'codemode', arguments: { code } }),
          );
        });
        let reached = false;
        let edits = 0;
        const captured = new Map<string, string>();
        const pause = async (signal?: AbortSignal) => {
          reached = true;
          if (!signal?.aborted)
            await new Promise<void>(resolve =>
              signal?.addEventListener('abort', () => resolve(), { once: true }),
            );
        };
        const probe = defineModule(() => ({
          name: 'boundary-probe',
          wraps: [
            {
              all: true,
              wrap: (tool: ModuleTool): ModuleTool => ({
                ...tool,
                async execute(args, api, context) {
                  if (tool.name === 'apply_patch') edits++;
                  const result = await tool.execute(
                    args,
                    tool.name !== 'codemode'
                      ? api
                      : {
                          ...api,
                          commit: (change, c, opts) =>
                            api.commit(
                              async tx => {
                                const docs = new Map<string, unknown>();
                                const out = await change(
                                  new Proxy(tx, {
                                    get(t, key) {
                                      if (key !== 'doc') return Reflect.get(t, key);
                                      return async (...params: unknown[]) => {
                                        const doc = await Reflect.apply(t.doc, t, params);
                                        const token = params[0];
                                        if (isRecord(token) && isRecord(token.definition))
                                          docs.set(String(token.definition.kind), doc);
                                        return doc;
                                      };
                                    },
                                  }),
                                );
                                for (const [name, doc] of docs) captured.set(name, JSON.stringify(doc));
                                return out;
                              },
                              c,
                              opts,
                            ),
                        },
                    context,
                  );
                  if (tool.name === target && boundary === 'before') await pause(context.abortSignal);
                  return result;
                },
              }),
            },
          ],
          hooks: [
            hook(ToolTask, {
              async afterTool(call, _result, _api, context) {
                if (call.name === target && boundary === 'after') await pause(context.abortSignal);
                return undefined;
              },
            }),
          ],
        }));
        let core = await openCore(root, { env: server.env(), extra: [probe] });
        try {
          const conversationId = await core.root();
          await core.conversations.update({ action: 'project', conversationId, cwd: root });
          await core.conversations.submit({
            schemaVersion: 1,
            conversationId,
            requestId: crypto.randomUUID(),
            message: 'Run workflow.',
          });
          await until(() => reached, 'did not reach ' + target + ' ' + boundary);
          assert.equal(await readFile(file, 'utf8'), 'let x = 2;');
          assert.equal(edits, 1);
          if (target === 'codemode') {
            const run = captured.get('pi.codemode.run')!;
            const store = captured.get('pi.codemode.store')!;
            assert.match(run, /MIDDLE_CANARY/);
            assert.match(run, /artifactPaths/);
            assert.match(store, /"saved"/);
            assert.ok(!/SubjectCanary|opaqueCredential42|4111111111111111|wivyn-mem:/.test(run + store));
            assert.deepEqual(JSON.parse(store).values.saved, { password: '[REDACTED]', card: '[REDACTED]' });
          }
          await core.close();
          const capture = createContextCapture();
          core = await openCore(root, { env: server.env(), extra: [capture.module] });
          await settled(core, conversationId);
          const conv = await capture.context.use('conversations').resolve(conversationId);
          const entries = (await conv.entries({ order: 'ascending' }, 100, undefined, BACKGROUND_CONTEXT))
            .items;
          const msg = entries
            .flatMap(e => e.model ?? [])
            .find((m): m is ToolResultMessage => m.role === 'toolResult' && m.toolCallId === 'boundary');
          assert.ok(msg);
          const details = msg.details as {
            nestedEvidence: {
              toolName: string;
              isError: boolean;
              uncertainEffect?: boolean;
              startSeq: number;
              endSeq: number;
            }[];
            nestedEvidenceMeta: { hasIncompleteEvidence: boolean };
            artifactPaths: string[];
            spillPath: string;
          };
          const rows = details.nestedEvidence.filter(e => e.toolName === 'apply_patch');
          assert.equal(rows.length, 1);
          const row = rows[0]!;
          if (target === 'apply_patch' && boundary === 'before') {
            assert.equal(row.uncertainEffect, true);
            assert.equal(details.nestedEvidenceMeta.hasIncompleteEvidence, true);
          } else {
            assert.equal(row.isError, false);
            assert.ok(row.startSeq < row.endSeq);
          }
          if (target === 'codemode') {
            const check = details.nestedEvidence.find(e => e.toolName === 'bash')!;
            assert.equal(check.startSeq <= row.endSeq, overlap);
            const path = details.artifactPaths[0]!;
            assert.equal((await stat(path)).mode & 0o777, 0o600);
            const full = await readFile(details.spillPath, 'utf8');
            assert.ok(full.includes('MIDDLE_CANARY') && full.includes(path));
            assert.ok(JSON.stringify(msg.content).includes(path));
          }
        } finally {
          await core.close();
          await server.close();
          await rm(root, { recursive: true, force: true });
        }
      });
    }
  }
}
