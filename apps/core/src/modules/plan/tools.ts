import type { AgentState } from '@earendil-works/pi-durable';
import { PLAN_TOOL } from '@wivyn/protocol';

/**
 * A conversation's `modelTools`, the filter on the tools offered to the model, by name. Other writers keep their say:
 * `tool_search` appends to `add`, and planning takes out and puts back only the names it changed.
 */
export type ModelTools = AgentState['modelTools'];

/** The filter while planning: no tool in `hidden` is offered and `plan_ready` is. `removed` are the names it took out. */
export function planningTools(
  current: ModelTools,
  hidden: readonly string[],
): { modelTools: NonNullable<ModelTools>; removed: string[] } {
  if (Array.isArray(current)) {
    const kept = current.filter(name => !hidden.includes(name));
    return {
      modelTools: kept.includes(PLAN_TOOL) ? kept : [...kept, PLAN_TOOL],
      removed: current.filter(name => hidden.includes(name)),
    };
  }
  const remove = current?.remove ?? [];
  const add = current?.add ?? [];
  const removed = [...new Set(hidden)].filter(name => !remove.includes(name) && name !== PLAN_TOOL);
  return {
    modelTools: {
      remove: [...remove, ...removed],
      add: add.includes(PLAN_TOOL) ? [...add] : [...add, PLAN_TOOL],
    },
    removed,
  };
}

/** The filter after planning: the names planning took out are offered again and `plan_ready` is not. Unset when empty. */
export function workingTools(current: ModelTools, removed: readonly string[]): ModelTools {
  if (Array.isArray(current))
    return [
      ...current.filter(name => name !== PLAN_TOOL),
      ...removed.filter(name => !current.includes(name)),
    ];
  const remove = (current?.remove ?? []).filter(name => !removed.includes(name));
  const add = (current?.add ?? []).filter(name => name !== PLAN_TOOL);
  if (!remove.length && !add.length) return undefined;
  return { ...(remove.length ? { remove } : {}), ...(add.length ? { add } : {}) };
}
