import type { ProviderApi } from '@wivyn/protocol';
import type { ModuleFactory } from '../../../runtime/module.js';
import type { TestCore } from '../../core.js';
import type { ScenarioDefinition, ScenarioOutcome, ScenarioResult } from '../types.js';

export type LiveScenarioContext = {
  readonly root: string;
  openCore(options?: {
    readonly extra?: readonly ModuleFactory[];
    readonly off?: readonly string[];
  }): Promise<TestCore>;
  registerCleanup(cleanup: () => void | Promise<void>): void;
};

export type LiveScenarioOutcome = Omit<ScenarioOutcome, 'metrics'> & {
  readonly toolCalls?: number;
  readonly taskCalls?: number;
  readonly reviewTasks?: number;
};

export type LiveScenario = {
  readonly definition: ScenarioDefinition;
  run(context: LiveScenarioContext): Promise<LiveScenarioOutcome>;
};

export type LiveScenarioResult = Omit<ScenarioResult, 'metrics'> & {
  readonly metrics: ScenarioResult['metrics'] & {
    readonly knownInputTokens: number;
    readonly knownOutputTokens: number;
    readonly cacheReadTokens: number | null;
    readonly cacheWriteTokens: number | null;
    readonly knownCacheReadTokens: number;
    readonly knownCacheWriteTokens: number;
  };
};

export type LiveMeterCall = {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheRead?: number | null;
  readonly cacheWrite?: number | null;
  readonly httpStatus?: number;
  readonly elapsedMs?: number;
};

export type LiveMeter = {
  readonly calls: readonly LiveMeterCall[];
  readonly baseUrl: string;
  close(): Promise<void>;
};

export type LiveRunOptions = {
  readonly repeat?: number;
  readonly timeoutMs?: number;
  readonly only?: readonly string[];
  readonly onResult?: (result: LiveScenarioResult) => void;
};

export type LiveModelMetadata = {
  readonly id: string;
  readonly api: ProviderApi;
  readonly thinking: string;
  readonly gateway: string;
  readonly configSource: string;
};
