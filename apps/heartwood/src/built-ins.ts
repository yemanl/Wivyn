import { activity, ask, conversations, graft, implement, mcp, models, pins, trellis, type Implementation } from '@wivyn/accord';
import type { Agent } from './agent.js';

/**
 * The built-in Vines' methods, served from the agent while it is still one module. WIVYN-78 moves each into its own
 * Vine under `vines/` and deletes this table.
 */
export function builtIns(agent: Agent): Implementation[] {
  return [
    implement(trellis, {
      health: async () => ({ schemaVersion: 1, service: 'wivyn-engine', status: 'ok', runtime: 'pi-durable', agent: agent.readiness() } as const),
      vines: async () => agent.vines(),
    }),
    implement(conversations, {
      list: () => agent.listConversations(),
      select: async ({ conversationId }) => { await agent.selectConversation(conversationId); return null; },
      create: ({ conversationId }) => agent.createConversation(conversationId),
      update: input => agent.updateConversation(input),
      snapshot: ({ conversationId, page }) => agent.snapshot(conversationId, page),
      submit: input => agent.submit(input),
      cancel: input => agent.cancelTurn(input),
    }),
    implement(ask, { answer: input => agent.answerAsk(input) }),
    implement(models, {
      settings: async () => agent.settings.get(),
      save: input => agent.settings.model(input),
      discover: input => agent.settings.probe(input, 'model_discover'),
      test: async input => { await agent.settings.probe(input, 'model_test'); return null; },
      composer: ({ conversationId }) => agent.composer.get(conversationId),
      choose: ({ conversationId, modelId, provider }) => agent.composer.model(conversationId, modelId, provider),
    }),
    implement(graft, { list: () => agent.skills.list(), read: ({ name }) => agent.skills.read(name) }),
    implement(mcp, { list: async () => agent.mcpServers() }),
    implement(pins, { read: () => agent.pins.read(), set: input => agent.pins.set(input), reorder: input => agent.pins.reorder(input) }),
    implement(activity, {
      attach: ({ conversationId }) => agent.activity.attach(conversationId),
      poll: ({ streamId }) => agent.activity.poll(streamId),
      detach: async ({ streamId }) => { await agent.activity.detach(streamId); return null; },
    }),
  ];
}
