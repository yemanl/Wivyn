import { TASK_TOOL } from '@wivyn/accord';
import type { PergolaVine } from '../types';
import { TaskCall } from './TaskCall';

export const taskVine: PergolaVine = {
  name: 'task',
  tools: { [TASK_TOOL]: { Call: TaskCall } },
};
