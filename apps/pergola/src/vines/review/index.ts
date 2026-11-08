import { GitCompareArrowsIcon } from 'lucide-react';
import type { PergolaVine } from '../types';
import { ReviewPanel } from './ReviewPanel';

export const reviewVine: PergolaVine = {
  name: 'review',
  panels: [{ id: 'review', label: '审阅', icon: GitCompareArrowsIcon, Panel: ReviewPanel }],
};
