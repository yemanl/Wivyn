import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  type ProviderApi,
  ProviderApiSchema,
  resolveThinkingLevel,
  ThinkingLevelSchema,
  type TranscriptItem,
} from '@wivyn/protocol';
import type { TestCore } from '../../core.js';
import { allItems } from '../support.js';
import type { LiveModelMetadata, LiveScenarioOutcome } from './types.js';

type GatewayConfig = {
  name?: unknown;
  api?: unknown;
  baseUrl: string;
  apiKey?: unknown;
  models?: unknown;
  [key: string]: unknown;
};

export type LiveConfigFile = {
  gateway: GatewayConfig;
  defaultModel: string;
  [key: string]: unknown;
};

export type LoadedLiveModel = {
  readonly metadata: LiveModelMetadata;
  readonly config: LiveConfigFile;
};

export type MeterCall = {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheRead?: number | null;
  readonly cacheWrite?: number | null;
  readonly httpStatus?: number;
  readonly elapsedMs?: number;
};

export type UsageSummary = {
  readonly requests: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly knownInputTokens: number;
  readonly knownOutputTokens: number;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly knownCacheReadTokens: number;
  readonly knownCacheWriteTokens: number;
  readonly unreportedRequests: number;
};

export type TranscriptTool = {
  readonly seq: number;
  readonly name: string;
  readonly status: string;
  readonly arguments: unknown;
  readonly output: string;
};

export type TurnReading = {
  readonly status: 'pending' | 'answered' | 'failed' | 'cancelled';
  readonly answer: string;
  readonly items: readonly TranscriptItem[];
  readonly tools: readonly TranscriptTool[];
};

const defaultConfigPath = () => join(homedir(), '.wivyn', 'config.json');

function configLabel(path: string): string {
  const home = homedir();
  return path.startsWith(home + '/') ? `~${path.slice(home.length)}` : path;
}

export async function loadLiveModel(configPath = defaultConfigPath()): Promise<LoadedLiveModel> {
  const text = await readFile(configPath, 'utf8').catch(() => {
    throw new Error(`live_model_config_not_found: ${configPath}`);
  });
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('live_model_config_invalid');
  }
  const config = parsed as LiveConfigFile;
  if (!config.gateway || typeof config.gateway.baseUrl !== 'string') {
    throw new Error('live_model_gateway_missing');
  }
  if (typeof config.defaultModel !== 'string' || !config.defaultModel) {
    throw new Error('live_model_default_missing');
  }
  const models = Array.isArray(config.gateway.models) ? config.gateway.models : [];
  const entry = models.find(
    model => model && typeof model === 'object' && (model as { id?: unknown }).id === config.defaultModel,
  ) as
    | {
        thinking?: unknown;
        thinkingLevels?: unknown;
        reasoning?: unknown;
      }
    | undefined;
  if (!entry) throw new Error('live_model_default_not_in_gateway');
  const apiResult = ProviderApiSchema.safeParse(config.gateway.api ?? 'openai-completions');
  if (!apiResult.success) throw new Error('live_model_api_invalid');
  const api: ProviderApi = apiResult.data;
  const preferred = ThinkingLevelSchema.safeParse(entry.thinking);
  const levels = Array.isArray(entry.thinkingLevels)
    ? entry.thinkingLevels.flatMap(level => {
        const parsed = ThinkingLevelSchema.safeParse(level);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  const thinking =
    entry.reasoning === true
      ? resolveThinkingLevel(
          preferred.success ? preferred.data : undefined,
          levels.length > 0 ? levels : undefined,
        )
      : 'off';
  const metadata: LiveModelMetadata = {
    id: config.defaultModel,
    api,
    thinking,
    gateway:
      typeof config.gateway.name === 'string' && config.gateway.name
        ? config.gateway.name
        : 'configured gateway',
    configSource: configLabel(configPath),
  };
  return { metadata, config };
}

export async function writeLiveHome(
  root: string,
  model: LoadedLiveModel,
  meterBaseUrl: string,
): Promise<void> {
  const config = structuredClone(model.config);
  config.gateway.baseUrl = meterBaseUrl;
  const home = join(root, 'home');
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(join(home, 'config.json'), `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600,
  });
}

const hasFiniteNumber = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export function summarizeLiveUsage(calls: readonly MeterCall[]): UsageSummary {
  const knownInputTokens = calls.reduce((total, call) => total + (call.inputTokens ?? 0), 0);
  const knownOutputTokens = calls.reduce((total, call) => total + (call.outputTokens ?? 0), 0);
  const knownCacheReadTokens = calls.reduce(
    (total, call) => total + (hasFiniteNumber(call.cacheRead) ? call.cacheRead : 0),
    0,
  );
  const knownCacheWriteTokens = calls.reduce(
    (total, call) => total + (hasFiniteNumber(call.cacheWrite) ? call.cacheWrite : 0),
    0,
  );
  const unreportedRequests = calls.filter(
    call => call.inputTokens === null || call.outputTokens === null,
  ).length;
  const allCacheReadReported = calls.every(call => hasFiniteNumber(call.cacheRead));
  const allCacheWriteReported = calls.every(call => hasFiniteNumber(call.cacheWrite));
  return {
    requests: calls.length,
    inputTokens: unreportedRequests === 0 ? knownInputTokens : null,
    outputTokens: unreportedRequests === 0 ? knownOutputTokens : null,
    knownInputTokens,
    knownOutputTokens,
    cacheReadTokens: allCacheReadReported ? knownCacheReadTokens : null,
    cacheWriteTokens: allCacheWriteReported ? knownCacheWriteTokens : null,
    knownCacheReadTokens,
    knownCacheWriteTokens,
    unreportedRequests,
  };
}

export function makeLiveOutcome(input: {
  readonly classification: LiveScenarioOutcome['classification'];
  readonly passed: boolean;
  readonly piStatus: LiveScenarioOutcome['piStatus'];
  readonly reasons: readonly string[];
  readonly checks: Readonly<Record<string, unknown>>;
  readonly completed?: boolean | null;
  readonly earlyStop?: boolean;
  readonly overrun?: boolean;
  readonly falseCompletion?: boolean;
  readonly duplicateSideEffect?: boolean;
  readonly recoveryDefect?: boolean;
  readonly attributionDefect?: boolean;
  readonly unverifiedReview?: boolean;
  readonly toolCalls?: number;
  readonly taskCalls?: number;
  readonly reviewTasks?: number;
}): LiveScenarioOutcome {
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
    toolCalls: input.toolCalls ?? 0,
    taskCalls: input.taskCalls ?? 0,
    reviewTasks: input.reviewTasks ?? 0,
  };
}

export async function hashTree(root: string): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  const walk = async (directory: string, prefix: string): Promise<void> => {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(full, relative);
      } else if (entry.isFile()) {
        const content = await readFile(full);
        hashes[relative] = createHash('sha256').update(content).digest('hex');
      }
    }
  };
  await walk(root, '');
  return hashes;
}

export function sameTree(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
): boolean {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) if (before[key] !== after[key]) return false;
  return true;
}

export async function waitForTurn(
  core: TestCore,
  conversationId: string,
  requestId: string,
): Promise<TurnReading['status']> {
  for (;;) {
    const snapshot = await core.conversations.snapshot({
      conversationId,
      page: { limit: 0 },
    });
    const turn = snapshot.turns.find(item => item.requestId === requestId);
    if (turn && turn.status !== 'pending') return turn.status;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

export function transcriptTools(items: readonly TranscriptItem[]): TranscriptTool[] {
  return items.flatMap(item =>
    item.type === 'tool'
      ? [
          {
            seq: item.seq,
            name: item.name,
            status: item.status,
            arguments: item.arguments,
            output: item.output,
          },
        ]
      : [],
  );
}

export async function readTurn(
  core: TestCore,
  conversationId: string,
  requestId: string,
): Promise<TurnReading> {
  const status = await waitForTurn(core, conversationId, requestId);
  const items = await allItems(core, conversationId);
  const answer = items
    .flatMap(item =>
      item.type === 'message' && item.role === 'wivyn' && !item.live && item.requestId === requestId
        ? [item.text]
        : [],
    )
    .join('\n')
    .trim();
  return { status, answer, items, tools: transcriptTools(items) };
}

export function toolArgsText(tool: TranscriptTool): string {
  return JSON.stringify(tool.arguments ?? {});
}

export function hasMutationTool(tools: readonly TranscriptTool[]): boolean {
  return tools.some(tool => tool.name === 'write' || tool.name === 'edit');
}
