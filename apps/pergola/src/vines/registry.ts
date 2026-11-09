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
import { tendrilVine } from './tendril';
import { todoVine } from './todo';
import type { ComposerPart, ComposerSuggestions, MessageAction, PergolaVine, SettingsSection, ToolView, VinePage, VinePanel } from './types';

/**
 * The Vines' parts in the window, in Settings order. The shell, Settings and the transcript read them from here and
 * name no Vine themselves; a Vine with a window part adds itself to this list.
 */
export const pergolaVines: readonly PergolaVine[] = [hiraethVine, modelsVine, appearanceVine, mcpVine, graftVine, conversationsVine, aboutVine, askVine, todoVine, planVine, processesVine, tendrilVine];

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


// The parts are fixed at build time, so these lists are computed once; the hooks keep the callers unchanged until
// the native app replaces this window.
const settingsSections = pergolaVines.flatMap(vine => vine.settings ?? []);
const vinePages = pergolaVines.flatMap(vine => vine.pages ?? []);
const composerParts = pergolaVines.flatMap(vine => vine.composer ?? []);
const suggestionSources = pergolaVines.flatMap(vine => vine.suggestions ?? []);
const vinePanels = pergolaVines.flatMap(vine => vine.panels ?? []);
const messageActions = pergolaVines.flatMap(vine => vine.messageActions ?? []);

export const useSettingsSections = (): readonly SettingsSection[] => settingsSections;
export const useVinePages = (): readonly VinePage[] => vinePages;
export function useComposerParts(place: NonNullable<ComposerPart['place']>): readonly ComposerPart[] {
  return useMemo(() => composerParts.filter(part => (part.place ?? 'above') === place), [place]);
}
export const useSuggestionSources = (): readonly ComposerSuggestions[] => suggestionSources;
export const useVinePanels = (): readonly VinePanel[] => vinePanels;
export const useMessageActions = (): readonly MessageAction[] => messageActions;
