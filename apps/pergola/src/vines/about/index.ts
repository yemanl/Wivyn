import { Info } from 'lucide-react';
import type { PergolaVine } from '../types';
import { AboutSection } from './AboutSection';

/** What runs underneath and where data lives; it lives only in the window. */
export const aboutVine: PergolaVine = {
  name: 'about',
  settings: [{ id: 'about', label: '关于', icon: Info, Section: AboutSection }],
};
