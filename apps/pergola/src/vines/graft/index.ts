import { Sprout } from 'lucide-react';
import type { PergolaVine } from '../types';
import { GraftSection } from './GraftSection';

export const graftVine: PergolaVine = {
  name: 'graft',
  settings: [{ id: 'graft', label: 'Graft', icon: Sprout, Section: GraftSection }],
};
