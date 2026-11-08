import { FileIcon } from 'lucide-react';
import type { PergolaVine } from '../types';
import { tendrilClient } from './client';

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), 0));

/** Tendril in the window: `@` offers the project's files, and choosing one mentions it, so it goes with the message. */
export const tendrilVine: PergolaVine = {
  name: 'tendril',
  suggestions: [{
    id: 'files',
    trigger: '@',
    label: '文件',
    async search({ conversationId, query }) {
      const { files } = await tendrilClient.files({ conversationId, query });
      return files.map(path => ({ id: path, label: nameOf(path), detail: folderOf(path), icon: FileIcon, insert: `@${path} ` }));
    },
  }],
};
