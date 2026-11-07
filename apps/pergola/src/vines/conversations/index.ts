import { Archive } from 'lucide-react';
import type { PergolaVine } from '../types';
import { ArchiveSection } from './ArchiveSection';

export const conversationsVine: PergolaVine = {
  name: 'conversations',
  settings: [{ id: 'archive', label: '归档', icon: Archive, Section: ArchiveSection }],
};
