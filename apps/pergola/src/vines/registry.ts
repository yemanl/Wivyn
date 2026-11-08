import { useMemo } from 'react';
import { aboutVine } from './about';
import { appearanceVine } from './appearance';
import { askVine } from './ask';
import { conversationsVine } from './conversations';
import { graftVine } from './graft';
import { mcpVine } from './mcp';
import { modelsVine } from './models';
import { trellisVine } from './trellis';
import { useVineList } from './trellis/vine-list';
import type { PergolaVine, SettingsSection, ToolView } from './types';

/**
 * The Vines' parts in the window, in Settings order. The shell, Settings and the transcript read them from here and
 * name no Vine themselves; a Vine with a window part adds itself to this list.
 */
export const pergolaVines: readonly PergolaVine[] = [modelsVine, appearanceVine, trellisVine, mcpVine, graftVine, conversationsVine, aboutVine, askVine];

function unique<T>(entries: [string, T][], kind: string): Map<string, T> {
  const map = new Map<string, T>();
  for (const [key, value] of entries) {
    if (map.has(key)) throw new Error(`Two Vines register the ${kind} ${key}.`);
    map.set(key, value);
  }
  return map;
}

const toolViews = unique(pergolaVines.flatMap(vine => Object.entries(vine.tools ?? {})), 'tool view');
unique(pergolaVines.flatMap(vine => (vine.settings ?? []).map(section => [section.id, section] as [string, SettingsSection])), 'settings section');

/**
 * The view a Vine registered for this tool; tools without one are trace rows chosen by their content kind. Views stay
 * while their Vine is off, so earlier turns still read as they did.
 */
export const toolView = (name: string): ToolView | undefined => toolViews.get(name);

/** The Settings sections of the window's own parts and of the Vines that run; a Vine that is off or failed has none. */
export function useSettingsSections(): readonly SettingsSection[] {
  const { list } = useVineList();
  return useMemo(() => {
    const idle = new Set(list?.filter(vine => vine.status !== 'loaded').map(vine => vine.name));
    return pergolaVines.filter(vine => !idle.has(vine.name)).flatMap(vine => vine.settings ?? []);
  }, [list]);
}
