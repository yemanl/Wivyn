import { Archive, SquarePenIcon } from 'lucide-react';
import { commandFits } from '@/composer/suggest';
import type { PergolaVine } from '../types';
import { ArchiveSection } from './ArchiveSection';

export const conversationsVine: PergolaVine = {
  name: 'conversations',
  settings: [{ id: 'archive', label: '归档', icon: Archive, Section: ArchiveSection }],
  suggestions: [{
    id: 'new',
    trigger: '/',
    label: '命令',
    search: ({ query }) => commandFits(query, 'new', '新对话') ? [{
      id: 'new', label: '/new', detail: '开一个新对话', icon: SquarePenIcon, run: ({ workspace }) => workspace.conversations.startNew(),
    }] : [],
  }],
};
