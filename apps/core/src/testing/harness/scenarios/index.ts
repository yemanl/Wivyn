import type { HarnessScenario } from '../support.js';
import { recoveryScenarios } from './recovery.js';
import { reliabilityScenarios } from './reliability.js';
import { reviewScenarios } from './review.js';
import { scopeScenarios } from './scope.js';
import { personalAgentScenarios } from './personal-agent.js';
import { personalAgentSubagentScenarios } from './personal-agent-subagents.js';
import { sideEffectScenarios } from './side-effects.js';

export function assertUniqueScenarioIds(scenarios: readonly HarnessScenario[]): readonly HarnessScenario[] {
  const seen = new Set<string>();
  for (const scenario of scenarios) {
    const { id } = scenario.definition;
    if (seen.has(id)) throw new Error(`duplicate_scenario_id: ${id}`);
    seen.add(id);
  }
  return scenarios;
}

export const harnessScenarios = assertUniqueScenarioIds([
  ...scopeScenarios,
  ...sideEffectScenarios,
  ...reliabilityScenarios,
  ...reviewScenarios,
  ...recoveryScenarios,
  ...personalAgentScenarios,
  ...personalAgentSubagentScenarios,
]);
