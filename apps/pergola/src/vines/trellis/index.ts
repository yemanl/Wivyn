import { Plug } from 'lucide-react';
import type { PergolaVine } from '../types';
import { VinesSection } from './VinesSection';

export const trellisVine: PergolaVine = {
  name: 'trellis',
  settings: [{ id: 'vines', label: 'Vines', icon: Plug, Section: VinesSection }],
};
