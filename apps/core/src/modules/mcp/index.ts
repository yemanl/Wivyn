import { join } from 'node:path';
import type { ConversationId } from '@earendil-works/pi-durable';
import { mcp, serve } from '@wivyn/protocol';
import { defineModule, section } from '../../runtime/module.js';
import { dataDirectoryFromModuleDir } from '../../runtime/tool-output.js';
import { ConnectorEventSource } from './events.js';
import { ConnectorManager } from './manager.js';
import { createConnectorTools, renderConnectorCatalogSection } from './tools.js';
import type { McpApi, McpModuleOptions } from './types.js';

export type {
  ConnectorCallDetails,
  ConnectorCallErrorKind,
  ConnectorCallOutcome,
  ConnectorEventInput,
  ConnectorHealthIssue,
  ConnectorTransportFactory,
  McpApi,
  McpModuleOptions,
  ResolvedHttpServerEntry,
  ResolvedServerEntry,
  ResolvedStdioServerEntry,
  ServerEntry,
} from './types.js';

/**
 * MCP Connector Subsystem: manages stdio and Streamable HTTP connectors from `<home>/mcp.json`
 * with a six-state health machine, connect-time `${VAR}` secret indirection and redaction guards,
 * static on-demand discovery/execution tools (`connector_status`, `connector_discover`, `connector_call`),
 * inbound MCP notification bridging to M4 `automations`, and typed health APIs for M6 `proactivity`.
 */
export function mcpModule(options: McpModuleOptions = {}) {
  return defineModule(async ctx => {
    const eventSource = new ConnectorEventSource();
    let started = false;
    let hasConnectors = false;
    const resolveConversationId = async (nativeId: unknown): Promise<string | number | undefined> => {
      if (nativeId === undefined || nativeId === null) return undefined;
      if (ctx.has('conversations')) {
        const publicId = await ctx
          .use('conversations')
          .idOf(nativeId as ConversationId)
          .catch(() => undefined);
        if (publicId) return publicId;
      }
      return typeof nativeId === 'string' || typeof nativeId === 'number' ? nativeId : undefined;
    };
    const isPlanning = async (nativeId: unknown): Promise<boolean> => {
      if (nativeId === undefined || nativeId === null || !ctx.has('plan')) return false;
      return ctx
        .use('plan')
        .isPlanning(nativeId as ConversationId)
        .catch(() => false);
    };
    const syncConnectorTools = () => {
      const nextHasConnectors = manager.list().length > 0;
      if (started && nextHasConnectors !== hasConnectors) {
        hasConnectors = nextHasConnectors;
        ctx.replaceTools(
          createConnectorTools(manager, {
            deferred: !hasConnectors,
            resolveConversationId,
            isPlanning,
          }),
        );
      }
    };
    const manager = new ConnectorManager({
      home: ctx.home,
      dataDirectory: ctx.dataDirectory ?? dataDirectoryFromModuleDir(ctx.directory),
      now: ctx.now,
      emitChanged: () => ctx.emit('changed', {}),
      onReconciled: syncConnectorTools,
      eventSource,
      options,
    });

    await manager.reconcile();
    hasConnectors = manager.list().length > 0;

    const api: McpApi = {
      list: () => manager.list(),
      get: name => manager.get(name),
      totalToolCount: () => manager.totalToolCount(),
      unhealthyConnectors: () => manager.unhealthyConnectors(),
      refresh: name => manager.refresh(name),
      emitEvent: (input, emitOpts) => manager.emitEvent(input, emitOpts),
      redactText: text => manager.redactText(text),
      redactValue: value => manager.redactValue(value),
    };

    return {
      name: 'mcp',
      description: `Personal-Agent MCP connectors from ${join(ctx.home, 'mcp.json')}.`,
      api,
      contributes: {
        'automations.eventSource': eventSource,
      },
      sections: [
        section('mcp', () => renderConnectorCatalogSection(ctx.home, manager.staticCatalog()), {
          tag: false,
        }),
      ],
      tools: createConnectorTools(manager, {
        deferred: !hasConnectors,
        resolveConversationId,
        isPlanning,
      }),
      async ready() {
        started = true;
        manager.markReady();
        syncConnectorTools();
      },
      methods: serve(mcp, {
        list: async () => [...manager.list()],
        save: ({ json }) => manager.save(json),
        remove: ({ name }) => manager.remove(name),
        reconnect: ({ name }) => manager.reconnect(name),
      }),
      async stop() {
        started = false;
        eventSource.stop();
        await manager.stop();
      },
    };
  });
}

export default mcpModule();
