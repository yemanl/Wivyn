import { useEffect, useState } from 'react';
import type { ComposerSuggestion } from '@/vines/types';
import { useSuggestionSources } from '@/vines/registry';
import type { Trigger } from './suggest';

/** How long typing rests before the Vines are asked, so a fast word asks once. */
const REST_MS = 60;

export type SuggestionGroup = { readonly label: string; readonly items: readonly ComposerSuggestion[] };

/** Sources that share a label share a group, as every Vine's commands do, in the order the first of them comes. */
export function groupByLabel(found: readonly { label: string; items: readonly ComposerSuggestion[] }[]): SuggestionGroup[] {
  const groups = new Map<string, ComposerSuggestion[]>();
  for (const { label, items } of found) if (items.length) groups.set(label, [...groups.get(label) ?? [], ...items]);
  return [...groups].map(([label, items]) => ({ label, items }));
}

/**
 * What the Vines that run offer for `trigger`, grouped by label in registry order; a source that fails or has nothing
 * adds nothing. The last answer stays while the next is on its way, so the menu does not flicker as the owner types.
 */
export function useSuggestions(conversationId: string, trigger: Trigger | null): readonly SuggestionGroup[] {
  const sources = useSuggestionSources();
  const [groups, setGroups] = useState<readonly SuggestionGroup[]>([]);
  const char = trigger?.char;
  const query = trigger?.query;
  useEffect(() => {
    if (char === undefined || query === undefined) { setGroups([]); return; }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const asked = sources.filter(source => source.trigger === char);
      const found = await Promise.all(asked.map(async source => ({
        label: source.label,
        items: await Promise.resolve(source.search({ conversationId, query, signal: controller.signal })).catch(() => []),
      })));
      if (!controller.signal.aborted) setGroups(groupByLabel(found));
    }, REST_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [conversationId, char, query, sources]);
  return char === undefined ? [] : groups;
}
