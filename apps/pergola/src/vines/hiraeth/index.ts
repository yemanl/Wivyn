import { BookHeart } from 'lucide-react';
import type { PergolaVine } from '../types';
import { HiraethPage } from './HiraethPage';

/** Hiraeth in the window: the memory page, the first page a Vine adds. */
export const hiraethVine: PergolaVine = {
  name: 'hiraeth',
  pages: [{ id: 'hiraeth', label: '记忆', icon: BookHeart, Page: HiraethPage }],
};
