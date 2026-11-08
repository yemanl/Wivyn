import type { PergolaVine } from '../types';
import { RewindAction } from './RewindAction';

export const rewindVine: PergolaVine = {
  name: 'rewind',
  messageActions: [{ id: 'rewind', Action: RewindAction }],
};
