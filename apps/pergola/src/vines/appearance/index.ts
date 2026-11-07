import { Palette } from 'lucide-react';
import type { PergolaVine } from '../types';
import { AppearanceSection } from './AppearanceSection';

/** The window's look; it lives only in the window. */
export const appearanceVine: PergolaVine = {
  name: 'appearance',
  settings: [{ id: 'appearance', label: '外观', icon: Palette, Section: AppearanceSection }],
};
