import type { DatabaseSync } from 'node:sqlite';
import { defineTool, Type, type ModuleContext, type ModuleTool } from '../../runtime/module.js';
import type { MindLog } from './log.js';
import { promptConstants } from './prompts.js';
export const TOOL_INDEX_SCHEMA = `CREATE INDEX changesets_tool_key ON changesets(summary) WHERE origin='tool';`;
export function memoryTools(
  database: () => DatabaseSync,
  ctx: ModuleContext,
  log: () => MindLog,
): ModuleTool[] {
  return (['remember', 'revise'] as const).map(kind => ({
    ...defineTool({
      name: `memory_${kind}`,
      description: promptConstants[kind]!,
      replay: 'safe',
      parameters: Type.Object({
        title: Type.String({ minLength: 1, maxLength: 4000 }),
        content: Type.String({ minLength: 1, maxLength: 4000 }),
        whenToRecall: Type.String({ minLength: 1, maxLength: 4000 }),
        quote: Type.String({
          minLength: 1,
          maxLength: 4000,
          description: 'An exact quote from the current owner request supporting this memory.',
        }),
        kind: Type.Optional(
          Type.Union([Type.Literal('concept'), Type.Literal('belief'), Type.Literal('procedure')]),
        ),
        target: Type.Optional(
          Type.String({
            minLength: 1,
            maxLength: 200,
            description: 'The node ID to replace; required for memory_revise.',
          }),
        ),
      }),
      async execute(input, api, context) {
        const db = database();
        if (!ctx.has('memory')) throw new Error('memory_unavailable');
        const conversations = ctx.use('conversations');
        const active = await conversations.activeTurnOf(api.conversationId);
        if (!active?.rootRequestId || active.childConversationId) throw new Error('root_owner_turn_required');
        const turn = { conversationId: active.rootConversationId, requestId: active.rootRequestId };
        const turns = await conversations.evidenceTurns(turn.conversationId);
        const listed = await conversations.workspaces();
        context.abortSignal?.throwIfAborted();
        const summary = `memory_${kind} ${api.taskId}:${api.callId}`;
        const prior = db
          .prepare("SELECT id,ops,rejected FROM changesets WHERE origin='tool' AND summary=?")
          .get(summary);
        if (prior)
          return {
            output: [
              {
                type: 'text',
                text: JSON.stringify({
                  changesetId: prior.id,
                  rejected: JSON.parse(String(prior.rejected)),
                  nodes: JSON.parse(String(prior.ops))
                    .filter((op: { op: string; before: unknown }) => op.op === 'nodes' && op.before === null)
                    .map((op: { after: { id: string } }) => op.after.id),
                }),
              },
            ],
          };
        const now = ctx.now();
        const { quote, ...fields } = input;
        const prepared = ctx
          .use('memory')
          .propose(
            {
              op: kind === 'revise' ? 'supersede' : 'add',
              ...fields,
              kind: input.kind ?? 'concept',
              source: 'told',
              confidence: 3,
              evidence: [{ requestId: turn.requestId, role: 'owner', text: quote }],
            },
            {
              conversationId: turn.conversationId,
              turns: turns.filter(t => t.requestId === turn.requestId),
              now,
              scope: listed.find(c => c.conversationId === turn.conversationId)?.project?.cwd ?? null,
              valence: 0,
              arousal: 0,
              salience: 0,
            },
          );
        const rejected = [...prepared.rejected];
        if (kind === 'revise' && !input.target)
          rejected.push({
            op: { module: 'memory', op: 'proposal', id: 'target', before: null, after: null },
            reason: 'revision_target_required',
          });
        const result = await log().commit({
          origin: 'tool',
          kind: `memory_${kind}`,
          turn,
          summary,
          ops: rejected.length ? [] : prepared.ops,
          rejected,
        });
        return {
          output: [
            {
              type: 'text',
              text: JSON.stringify({
                ...result,
                nodes: result.rejected.length
                  ? []
                  : prepared.ops
                      .filter(op => op.op === 'nodes' && op.before === null)
                      .map(op => (op.after as { id: string }).id),
              }),
            },
          ],
        };
      },
    }),
    effect: 'none',
    mutatesState: true,
  }));
}
