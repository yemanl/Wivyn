import type { Occurrence, Routine } from '@wivyn/contracts';
import { localZone } from '../lib/time';

const weekday = ['', '一', '二', '三', '四', '五', '六', '日'];

/** "每天 08:00", "每周一、三、五 08:00", "一次 · 10月24日 08:00"; the zone is named when it is not the owner's. */
export function scheduleText(schedule: Routine['schedule'], withZone: 'always' | 'foreign' = 'foreign'): string {
  const zone = withZone === 'always' || schedule.zone !== localZone() ? `（${schedule.zone}）` : '';
  switch (schedule.kind) {
    case 'daily': return `每天 ${schedule.time}${zone}`;
    case 'weekly': return `每周${schedule.weekdays.map(d => weekday[d]).join('、')} ${schedule.time}${zone}`;
    case 'once': {
      // Shown in the plan's own zone; parts avoid zh-CN's "10/20" date form.
      const parts = new Intl.DateTimeFormat('zh-CN', { timeZone: schedule.zone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
        .formatToParts(Date.parse(schedule.at));
      const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? '';
      return `一次 · ${part('month')}月${part('day')}日 ${part('hour')}:${part('minute')}${zone}`;
    }
  }
}

export const budgetText = ({ budget }: Pick<Routine, 'budget'>) =>
  `每次最多 ${budget.modelRequests} 次模型请求 · ${budget.toolCalls} 次工具调用 · ${Math.ceil(budget.durationMs / 60_000)} 分钟`;

export const routineStatus: Record<Routine['status'], { label: string; tone: string }> = {
  active: { label: '进行中', tone: 'text-success' },
  paused: { label: '已暂停', tone: 'text-waiting' },
  ended: { label: '已结束', tone: 'text-subtle-foreground' },
};

export const occurrenceStatus: Record<Occurrence['status'], string> = {
  reserved: '已预约', admitted: '已开始任务', blocked: '没有运行', missed: '已错过', settled: '已结束',
};

export const occurrenceReason: Record<Occurrence['reason'], string | null> = {
  none: null, capacity: '同时运行的任务已满', provider_unavailable: '模型服务不可用', connection_required: '需要联网',
  policy_denied: '权限不允许', paused: 'Routine 已暂停', expired: '超过 1 小时没赶上', dst_gap: '夏令时跳过了这个时刻',
  superseded: '计划已更新',
};
