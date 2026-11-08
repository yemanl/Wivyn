import { SquareTerminalIcon } from 'lucide-react';
import { PROCESS_TOOLS } from '@wivyn/accord';
import type { PergolaVine, ToolView } from '../types';
import { ProcessCallBody } from './ProcessCallBody';
import { describeProcessCall, TERMINAL_PANEL } from './processes';
import { TerminalPanel } from './TerminalPanel';

const row: ToolView = { row: { describe: describeProcessCall, Body: ProcessCallBody } };

export const processesVine: PergolaVine = {
  name: 'processes',
  tools: { [PROCESS_TOOLS.start]: row, [PROCESS_TOOLS.output]: row, [PROCESS_TOOLS.kill]: row },
  panels: [{ id: TERMINAL_PANEL, label: '终端', icon: SquareTerminalIcon, Panel: TerminalPanel }],
};
