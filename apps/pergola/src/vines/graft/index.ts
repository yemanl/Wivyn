import { Sprout } from 'lucide-react';
import { commandFits } from '@/composer/suggest';
import type { ComposerSuggestion, PergolaVine } from '../types';
import { GraftSection } from './GraftSection';
import { graftClient } from './client';

/** Graft in the window: its Skills in Settings, and `/<name>` in the composer, which asks Wivyn for that Skill. */
export const graftVine: PergolaVine = {
  name: 'graft',
  settings: [{ id: 'graft', label: 'Graft', icon: Sprout, Section: GraftSection }],
  suggestions: [{
    id: 'skills',
    trigger: '/',
    label: 'Skill',
    async search({ conversationId, query }) {
      const skills = await graftClient.list({ conversationId });
      const items: ComposerSuggestion[] = [];

      for (const skill of skills) {
        const scopeTag = skill.scope === 'project' ? '[项目] ' : '';
        const baseFits = commandFits(query, skill.name, skill.description);

        if (baseFits) {
          items.push({
            id: skill.name,
            label: `/${skill.name}`,
            detail: `${scopeTag}${skill.description}`,
            icon: Sprout,
            insert: `/${skill.name} `,
          });
        }

        // Subcommands suggestions when available
        if (skill.commands && skill.commands.length > 0) {
          for (const cmd of skill.commands) {
            const subCmdName = `${skill.name} ${cmd}`;
            const subCmdFits = commandFits(query, subCmdName, skill.description) || commandFits(query, cmd, skill.name);
            if (subCmdFits) {
              items.push({
                id: `${skill.name}:${cmd}`,
                label: `/${skill.name} ${cmd}`,
                detail: `${scopeTag}${skill.name} · ${cmd}`,
                icon: Sprout,
                insert: `/${skill.name} ${cmd} `,
              });
            }
          }
        }
      }

      return items;
    },
  }],
};
