import { Type } from '@earendil-works/pi-ai';
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable';
import { RoutineDefinitionSchema } from '@wivyn/contracts';
import type { RoutineService } from './service.js';
import { identity, safeError, parse } from './storage.js';
/** Resolve ONLY registered ordinary private owner chats. Reject HTTP/unknown/task/fork origins. */
export function createRoutineExtension(service: Pick<RoutineService, 'propose'>, origin: (nativeConversationId: number) => Promise<string>) {
  const zone = Type.String({ minLength: 1, maxLength: 80 });
  const parameters = Type.Object({ title: Type.String({ minLength: 1, maxLength: 120 }), content: Type.String({ minLength: 1, maxLength: 8000 }),
    schedule: Type.Union([
      Type.Object({ kind: Type.Literal('once'), zone, at: Type.String() }, { additionalProperties: false }),
      Type.Object({ kind: Type.Literal('daily'), zone, time: Type.String() }, { additionalProperties: false }),
      Type.Object({ kind: Type.Literal('weekly'), zone, time: Type.String(), weekdays: Type.Array(Type.Integer({ minimum: 1, maximum: 7 }), { minItems: 1, maxItems: 7 }) }, { additionalProperties: false }),
    ]), capabilities: Type.Array(Type.Object({ id: Type.String(), label: Type.String({ minLength: 1, maxLength: 120 }) }, { additionalProperties: false }), { maxItems: 64 }),
    budget: Type.Object({ modelRequests: Type.Integer({ minimum: 1, maximum: 32 }), toolCalls: Type.Integer({ minimum: 0, maximum: 128 }), durationMs: Type.Integer({ minimum: 1000, maximum: 3600000 }) }, { additionalProperties: false }),
  }, { additionalProperties: false });
  return defineExtension({ name: 'wivyn.routines', sections: [section('routines', () => 'Propose a one-time, daily or weekly plan for owner review. A proposal does not run. Only the owner can confirm the exact preview in the private Routines view. Never claim it is enabled.', { tag: false })],
    tools: [defineTool({ name: 'propose_routine', description: 'Save a pending plan preview for owner confirmation. Does not activate, connect tools or grant permission.', parameters, callers: ['model'], replay: 'safe',
      outputLimits: { maxBytes: 128000, maxLines: 2000 },
      execute: async (args, api) => {
        try {
          const conversationId = await origin(api.conversationId);
          const definition = parse(RoutineDefinitionSchema, { ...args, conversationId });
          const key = `${conversationId}/${api.taskId}`;
          const proposal = await service.propose({ ...definition, proposalId: identity('tool-proposal', key), routineId: identity('tool-routine', key), expectedRevision: 0 });
          return { output: [{ type: 'text' as const, text: JSON.stringify({ untrusted: true, state: 'pending', proposal }) }] };
        } catch (e) { return { isError: true, output: [{ type: 'text' as const, text: JSON.stringify({ error: safeError(e).code }) }] }; }
      },
    })],
  });
}
