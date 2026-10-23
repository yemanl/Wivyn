/** One effect line: `+` adds, `~` changes, `−` removes. */
export type Effect = { sign: '+' | '~' | '−'; text: string };

export type ConfirmationStatus = 'pending' | 'approved' | 'executing' | 'done' | 'denied' | 'expired' | 'stale' | 'uncertain' | 'failed';

/**
 * The one shape every restricted action is shown in. Every field is plain text the card renders
 * as text, so Agent- or page-supplied content can never become a control.
 */
export type ConfirmationModel = {
  source: string;
  title: string;
  summary: string;
  effects: Effect[];
  terms: string[];
  /** Epoch milliseconds; the card stops taking answers then. */
  expiresAt: number | null;
  irreversible: boolean;
  approveLabel: string;
  denyLabel: string;
  status: ConfirmationStatus;
};

export const statusText: Record<Exclude<ConfirmationStatus, 'pending'>, { label: string; tone: 'waiting' | 'live' | 'success' | 'quiet' | 'risk' }> = {
  approved: { label: '已批准，等待执行', tone: 'waiting' },
  executing: { label: '正在执行', tone: 'live' },
  done: { label: '已完成', tone: 'success' },
  denied: { label: '已拒绝', tone: 'quiet' },
  expired: { label: '已过期，未执行', tone: 'quiet' },
  stale: { label: '目标已变化，未执行', tone: 'quiet' },
  uncertain: { label: '结果未知', tone: 'risk' },
  failed: { label: '失败', tone: 'risk' },
};
