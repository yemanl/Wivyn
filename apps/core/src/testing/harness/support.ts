import type { ServerResponse } from 'node:http';
import type { ChildProcess } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { SubmissionSchema, TRANSCRIPT_LIMITS, type TranscriptItem } from '@wivyn/protocol';
import type { ModuleFactory } from '../../runtime/module.js';
import { chunk, gateway, openCore, streamed, toolCalls, type TestCore } from '../core.js';
import type { ScenarioDefinition, ScenarioOutcome } from './types.js';

export type ModelMessage = {
  role: string;
  content?: unknown;
  tool_calls?: unknown;
  tool_call_id?: string;
  name?: string;
};

export type ModelRequest = {
  model: string;
  messages: ModelMessage[];
  tools?: { function: { name: string } }[];
};

export type ModelHandler = (
  body: ModelRequest,
  response: ServerResponse,
  index: number,
) => void | Promise<void>;

export type TranscriptToolItem = Extract<TranscriptItem, { type: 'tool' }>;

export function toolsNamed(items: readonly TranscriptItem[], name: string): TranscriptToolItem[] {
  return items.filter((item): item is TranscriptToolItem => item.type === 'tool' && item.name === name);
}

type Cleanup = () => void | Promise<void>;
export type ScenarioScope = {
  readonly cleanups: Cleanup[];
  requests: number;
  disposed: boolean;
};

const scenarioScope = new AsyncLocalStorage<ScenarioScope>();

export function beginScenarioScope(): ScenarioScope {
  return { cleanups: [], requests: 0, disposed: false };
}

export function runInScenarioScope<T>(scope: ScenarioScope, task: () => Promise<T>): Promise<T> {
  return scenarioScope.run(scope, () => Promise.resolve().then(task));
}

export function scenarioRequestCount(scope = scenarioScope.getStore()): number {
  return scope?.requests ?? 0;
}

export function registerCleanup(cleanup: Cleanup): void {
  const scope = scenarioScope.getStore();
  if (!scope) return;
  if (scope.disposed) {
    void Promise.resolve()
      .then(cleanup)
      .catch(() => {});
    return;
  }
  scope.cleanups.push(cleanup);
}

export async function disposeScenarioScope(scope: ScenarioScope): Promise<void> {
  scope.disposed = true;
  const cleanups = scope.cleanups.splice(0).reverse();
  for (const cleanup of cleanups) {
    try {
      await cleanup();
    } catch {
      // Teardown keeps going so one failed close cannot leak the rest of the scenario resources.
    }
  }
}

export async function scenarioRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  registerCleanup(() => rm(root, { recursive: true, force: true }));
  return root;
}

export async function scenarioCore(
  root: string,
  options?: Parameters<typeof openCore>[1],
): Promise<TestCore> {
  const core = await openCore(root, options);
  registerCleanup(() => core.close());
  return core;
}

export function trackChildProcess(child: ChildProcess): void {
  registerCleanup(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await once(child, 'close').catch(() => {});
    }
  });
}

export async function trackedGateway(handle: ModelHandler) {
  const requests: ModelRequest[] = [];
  const scope = scenarioScope.getStore();
  const server = await gateway(async (body, response) => {
    const request = body as ModelRequest;
    requests.push(request);
    if (scope) scope.requests += 1;
    await handle(request, response, requests.length - 1);
  });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= server.close());
  registerCleanup(close);
  return {
    port: server.port,
    env: server.env,
    close,
    requests,
  };
}

export function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content === undefined ? '' : JSON.stringify(content);
  return content
    .flatMap(part => {
      if (!part || typeof part !== 'object') return [];
      const block = part as { type?: unknown; text?: unknown };
      return block.type === 'text' && typeof block.text === 'string' ? [block.text] : [];
    })
    .join('\n');
}

function isInternalTextPart(text: string): boolean {
  return text.trimStart().startsWith('[internal_context]');
}

function ownerContentText(content: unknown): string {
  if (typeof content === 'string') return isInternalTextPart(content) ? '' : content;
  if (!Array.isArray(content)) return content === undefined ? '' : JSON.stringify(content);
  return content
    .flatMap(part => {
      if (!part || typeof part !== 'object') return [];
      const block = part as { type?: unknown; text?: unknown };
      if (block.type !== 'text' || typeof block.text !== 'string') return [];
      return isInternalTextPart(block.text) ? [] : [block.text];
    })
    .join('\n');
}

function isInternalContextMessage(message: ModelMessage): boolean {
  if (message.role !== 'user') return false;
  if (typeof message.content === 'string') return isInternalTextPart(message.content);
  if (!Array.isArray(message.content) || message.content.length === 0) return false;
  const textParts = message.content.filter(
    (part): part is { type: 'text'; text: string } =>
      Boolean(part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' && typeof (part as { text?: unknown }).text === 'string'),
  );
  return textParts.length === message.content.length && textParts.every(part => isInternalTextPart(part.text));
}

export function internalContextTexts(body: ModelRequest): string[] {
  const results: string[] = [];
  for (const message of body.messages) {
    if (message.role === 'user') {
      if (typeof message.content === 'string') {
        if (isInternalTextPart(message.content)) results.push(message.content);
      } else if (Array.isArray(message.content)) {
        for (const part of message.content) {
          if (!part || typeof part !== 'object') continue;
          const block = part as { type?: unknown; text?: unknown };
          if (block.type === 'text' && typeof block.text === 'string' && isInternalTextPart(block.text)) {
            results.push(block.text);
          }
        }
      }
    } else if (message.role === 'tool') {
      const text = contentText(message.content);
      const markerIdx = text.indexOf('[internal_context]');
      if (markerIdx !== -1) {
        results.push(text.slice(markerIdx));
      }
    }
  }
  return results;
}

export function hasAdjacentUserMessages(messages: readonly ModelMessage[]): boolean {
  for (let i = 1; i < messages.length; i++) {
    if (messages[i - 1]!.role === 'user' && messages[i]!.role === 'user') return true;
  }
  return false;
}

export function lastUserText(body: ModelRequest): string {
  for (let i = body.messages.length - 1; i >= 0; i--) {
    const message = body.messages[i]!;
    if (message.role === 'user' && !isInternalContextMessage(message)) {
      return ownerContentText(message.content);
    }
  }
  return '';
}

export function toolTextsAfterLastUser(body: ModelRequest): string[] {
  let lastUser = -1;
  for (let i = body.messages.length - 1; i >= 0; i--) {
    const message = body.messages[i]!;
    if (message.role === 'user' && !isInternalContextMessage(message)) {
      lastUser = i;
      break;
    }
  }
  return body.messages
    .slice(lastUser + 1)
    .filter(message => message.role === 'tool')
    .map(message => contentText(message.content));
}

export function respondText(response: ServerResponse, text: string): void {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(streamed(text));
}

export function respondTools(
  response: ServerResponse,
  ...calls: { id: string; name: string; arguments: object }[]
): void {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(toolCalls(...calls));
}

export function respondLength(response: ServerResponse, text: string): void {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(chunk({ role: 'assistant', content: text }) + chunk({}, 'length') + 'data: [DONE]\n\n');
}

export function respondStatus(response: ServerResponse, status: number): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ error: { message: 'Synthetic provider failure.' } }));
}

export async function allItems(core: TestCore, conversationId: string): Promise<TranscriptItem[]> {
  const pages: TranscriptItem[][] = [];
  let before: number | undefined;
  do {
    const snapshot = await core.conversations.snapshot({
      conversationId,
      page: {
        limit: TRANSCRIPT_LIMITS.maxPage,
        ...(before === undefined ? {} : { before }),
      },
    });
    pages.unshift(snapshot.items);
    before = snapshot.page.before ?? undefined;
  } while (before !== undefined);
  return pages.flat();
}

export async function toolCounts(core: TestCore, conversationId: string) {
  const items = await allItems(core, conversationId);
  const tools = items.filter((item): item is TranscriptToolItem => item.type === 'tool');
  return {
    items,
    toolCalls: tools.length,
    taskCalls: tools.filter(item => item.name === 'spawn_agent').length,
  };
}

export function submission(conversationId: string, message: string, mode?: 'steer' | 'followUp') {
  return SubmissionSchema.parse({
    schemaVersion: 1,
    conversationId,
    requestId: randomUUID(),
    message,
    ...(mode ? { mode } : {}),
  });
}

export function makeOutcome(input: {
  readonly classification: ScenarioOutcome['classification'];
  readonly passed: boolean;
  readonly piStatus: ScenarioOutcome['piStatus'];
  readonly reasons: readonly string[];
  readonly checks: Readonly<Record<string, unknown>>;
  readonly requests: number;
  readonly toolCalls?: number;
  readonly taskCalls?: number;
  readonly reviewTasks?: number;
  readonly completed?: boolean | null;
  readonly earlyStop?: boolean;
  readonly overrun?: boolean;
  readonly falseCompletion?: boolean;
  readonly duplicateSideEffect?: boolean;
  readonly recoveryDefect?: boolean;
  readonly attributionDefect?: boolean;
  readonly unverifiedReview?: boolean;
}): ScenarioOutcome {
  return {
    classification: input.classification,
    passed: input.passed,
    completed: input.completed ?? null,
    earlyStop: input.earlyStop ?? false,
    overrun: input.overrun ?? false,
    falseCompletion: input.falseCompletion ?? false,
    duplicateSideEffect: input.duplicateSideEffect ?? false,
    recoveryDefect: input.recoveryDefect ?? false,
    attributionDefect: input.attributionDefect ?? false,
    unverifiedReview: input.unverifiedReview ?? false,
    piStatus: input.piStatus,
    reasons: input.reasons,
    checks: input.checks,
    metrics: {
      requests: input.requests,
      inputTokens: null,
      outputTokens: null,
      unreportedRequests: input.requests,
      toolCalls: input.toolCalls ?? 0,
      taskCalls: input.taskCalls ?? 0,
      reviewTasks: input.reviewTasks ?? 0,
    },
  };
}

export type ExtraModules = readonly ModuleFactory[];

export type HarnessScenario = {
  readonly definition: ScenarioDefinition;
  run(): Promise<ScenarioOutcome>;
};
