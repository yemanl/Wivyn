import { SlidersHorizontal } from 'lucide-react';
import type { PergolaVine } from '../types';
import { ModelSettings } from './ModelSettings';

export const modelsVine: PergolaVine = {
  name: 'models',
  settings: [{ id: 'model', label: '模型', icon: SlidersHorizontal, Section: ModelSettings }],
};
