import type { AgentReadiness } from '@wivyn/accord';

export type Tone = 'success' | 'waiting' | 'risk' | 'quiet' | 'live';

export const agentReadiness: Record<AgentReadiness, { label: string; tone: Tone }> = {
  ready: { label: '就绪', tone: 'success' },
  not_configured: { label: '未配置', tone: 'waiting' },
  misconfigured: { label: '配置有误', tone: 'risk' },
  unavailable: { label: '不可用', tone: 'risk' },
};
