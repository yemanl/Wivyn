import { Sprout } from 'lucide-react';
import { commandFits } from '@/composer/suggest';
import type { PergolaVine } from '../types';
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
    async search({ query }) {
      const skills = await graftClient.list({});
      return skills.filter(skill => commandFits(query, skill.name, skill.description))
        .map(skill => ({ id: skill.name, label: `/${skill.name}`, detail: skill.description, icon: Sprout, insert: `/${skill.name} ` }));
    },
  }],
};
