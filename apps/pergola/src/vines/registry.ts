import { useMemo } from 'react';
import { aboutVine } from './about';
import { appearanceVine } from './appearance';
import { askVine } from './ask';
import { conversationsVine } from './conversations';
import { graftVine } from './graft';
import { hiraethVine } from './hiraeth';
import { mcpVine } from './mcp';
import { modelsVine } from './models';
import { planVine } from './plan';
import { processesVine } from './processes';
import { reviewVine } from './review';
import { rewindVine } from './rewind';
import { taskVine } from './task';
import { tendrilVine } from './tendril';
import { trellisVine } from './trellis';
import { useVineList } from './trellis/vine-list';
import { todoVine } from './todo';
import type { ComposerPart, ComposerSuggestions, MessageAction, PergolaVine, SettingsSection, ToolView, VinePage, VinePanel } from './types';

/**
 * The Vines' parts in the window, in Settings order. The shell, Settings and the transcript read them from here and
 * name no Vine themselves; a Vine with a window part adds itself to this list.
 */
export const pergolaVines: readonly PergolaVine[] = [hiraethVine, modelsVine, appearanceVine, trellisVine, mcpVine, graftVine, conversationsVine, aboutVine, askVine, todoVine, planVine, taskVine, rewindVine, reviewVine, processesVine, tendrilVine];

/** The page every window has; a Vine's page takes any other id. */
export const CONVERSATION_PAGE = 'conversation';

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
unique(pergolaVines.flatMap(vine => (vine.composer ?? []).map(part => [part.id, part] as [string, ComposerPart])), 'composer part');
unique(pergolaVines.flatMap(vine => (vine.suggestions ?? []).map(source => [source.id, source] as [string, ComposerSuggestions])), 'suggestion source');
unique(pergolaVines.flatMap(vine => (vine.messageActions ?? []).map(action => [action.id, action] as [string, MessageAction])), 'message action');
unique(pergolaVines.flatMap(vine => (vine.panels ?? []).map(panel => [panel.id, panel] as [string, VinePanel])), 'panel');
unique([[CONVERSATION_PAGE, undefined], ...pergolaVines.flatMap(vine => (vine.pages ?? []).map(page => [page.id, page] as [string, VinePage | undefined]))], 'page');

/**
 * The view a Vine registered for this tool; tools without one are trace rows chosen by their content kind. Views stay
 * while their Vine is off, so earlier turns still read as they did.
 */
export const toolView = (name: string): ToolView | undefined => toolViews.get(name);

/** The window's parts whose Vine runs: a Vine that is off or failed shows no section or page. */
function useRunning(): readonly PergolaVine[] {
  const { list } = useVineList();
  return useMemo(() => {
    const idle = new Set(list?.filter(vine => vine.status !== 'loaded').map(vine => vine.name));
    return pergolaVines.filter(vine => !idle.has(vine.name));
  }, [list]);
}

/** The Settings sections of the window's own parts and of the Vines that run. */
export function useSettingsSections(): readonly SettingsSection[] {
  const running = useRunning();
  return useMemo(() => running.flatMap(vine => vine.settings ?? []), [running]);
}

/** The pages of the Vines that run, in registry order. */
export function useVinePages(): readonly VinePage[] {
  const running = useRunning();
  return useMemo(() => running.flatMap(vine => vine.pages ?? []), [running]);
}

/** What the Vines that run put in the composer at `place`, in registry order. */
export function useComposerParts(place: NonNullable<ComposerPart['place']>): readonly ComposerPart[] {
  const running = useRunning();
  return useMemo(() => running.flatMap(vine => vine.composer ?? []).filter(part => (part.place ?? 'above') === place), [running, place]);
}

/** What the Vines that run offer in the composer's menu, in registry order. */
export function useSuggestionSources(): readonly ComposerSuggestions[] {
  const running = useRunning();
  return useMemo(() => running.flatMap(vine => vine.suggestions ?? []), [running]);
}

/** The panels of the Vines that run, in registry order. */
export function useVinePanels(): readonly VinePanel[] {
  const running = useRunning();
  return useMemo(() => running.flatMap(vine => vine.panels ?? []), [running]);
}

/** What the Vines that run offer on the owner's messages, in registry order. */
export function useMessageActions(): readonly MessageAction[] {
  const running = useRunning();
  return useMemo(() => running.flatMap(vine => vine.messageActions ?? []), [running]);
}
