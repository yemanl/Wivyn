// Development-only gallery of the confirmation card. Every sample is parsed by its contract;
// answers go nowhere. Never imported by src/ and never part of `vite build`.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ActionResultSchema, ReviewedTaskAdmissionSchema, RoutineSchema, RunNowInputSchema, type ActionResult } from '@wivyn/contracts';
import { Providers } from '../src/app/providers';
import { ConfirmationCard } from '../src/confirmation/ConfirmationCard';
import { fromActionResult, fromRunNow, fromTaskAdmission } from '../src/confirmation/adapters';
import type { ConfirmationModel } from '../src/confirmation/model';
import '../src/theme.css';

const id = () => crypto.randomUUID();
const digest = (c: string) => c.repeat(64);
const conversationId = id();

const action = (operation: 'create_text' | 'replace_text', expiresIn: number, status: ActionResult['status'] = 'proposed', reason: ActionResult['reason'] = 'none') => {
  const before = operation === 'replace_text' ? '# 阅读笔记\n\n- 第一章\n- 第二章\n' : null;
  const after = '# 阅读笔记（本周）\n\n- 第一章：结构\n- 第二章：例子\n- 第三章：练习\n';
  return ActionResultSchema.parse({
    status, reason,
    proposal: {
      schemaVersion: 1, proposalId: id(), conversationId, operation, workspaceIdentity: 'preview-workspace',
      path: operation === 'replace_text' ? 'notes/reading.md' : 'notes/summary.md', parentIdentity: 'preview-parent',
      baseline: before === null ? null : { digest: digest('a'), identity: 'preview', version: '1', mode: 0o644 },
      content: after, proposedDigest: digest('b'), preview: { before, after, diff: '' }, previewDigest: digest('c'),
      createdAt: Date.now(), expiresAt: Date.now() + expiresIn, proposalDigest: digest('d'),
    },
  });
};

const routine = RoutineSchema.parse({
  routineId: id(), revision: 3, status: 'active', conversationId, title: '每日阅读摘要',
  content: '每天早上整理前一天保存的文章，写一段摘要。', schedule: { kind: 'daily', zone: 'Asia/Shanghai', time: '08:00' },
  capabilities: [{ id: id(), label: 'Web 访问' }], budget: { modelRequests: 8, toolCalls: 16, durationMs: 600_000 },
  confirmedAt: new Date().toISOString(), nextAt: new Date(Date.now() + 3_600_000).toISOString(),
});
const runNow = RunNowInputSchema.parse({ routineId: routine.routineId, expectedRevision: routine.revision, requestId: id(), conversationId });
const task = ReviewedTaskAdmissionSchema.parse({
  taskId: id(), conversationId, requestId: id(), retryOf: null,
  content: '比较两种本地向量索引在 10 万条笔记上的召回率和内存占用，\n写一份带表格的结论。',
  budget: { modelRequests: 12, toolCalls: 24, durationMs: 900_000 }, capabilities: [{ id: id(), label: '读取工作区文件' }],
});

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const answered = async () => { await wait(700); };
// The first answer's reply is lost, to show the same-answer retry.
const loseFirst = () => { let lost = false; return async () => { await wait(700); if (!lost) { lost = true; throw new Error('runtime_unavailable'); } }; };

const samples: { label: string; model: ConfirmationModel; onAnswer: () => Promise<void> }[] = [
  { label: '文件 Action · 新建', model: fromActionResult(action('create_text', 600_000)), onAnswer: answered },
  { label: '文件 Action · 替换（长按）', model: fromActionResult(action('replace_text', 600_000)), onAnswer: answered },
  { label: '即将过期', model: fromActionResult(action('create_text', 20_000)), onAnswer: answered },
  { label: '回复丢失后原样重试', model: fromActionResult(action('create_text', 600_000)), onAnswer: loseFirst() },
  { label: 'Run now', model: fromRunNow(runNow, routine), onAnswer: answered },
  { label: '任务确认', model: fromTaskAdmission(task), onAnswer: answered },
  { label: '已完成', model: fromActionResult(action('replace_text', 600_000, 'applied')), onAnswer: answered },
  { label: '目标已变化', model: fromActionResult(action('replace_text', 600_000, 'stale', 'target_changed')), onAnswer: answered },
  { label: '结果未知', model: fromActionResult(action('create_text', 600_000, 'uncertain', 'interrupted')), onAnswer: answered },
  { label: '已拒绝', model: fromActionResult(action('create_text', 600_000, 'denied', 'user_denied')), onAnswer: answered },
];

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Providers>
      <main style={{ maxWidth: 760, margin: '0 auto', padding: '32px 16px', display: 'grid', gap: 24, overflow: 'auto', height: '100%', boxSizing: 'border-box', alignContent: 'start' }}>
        {samples.map(sample => (
          <section key={sample.label} aria-label={sample.label} style={{ display: 'grid', gap: 8 }}>
            <h2 style={{ fontSize: 12, color: 'var(--ink-3)' }}>{sample.label}</h2>
            <ConfirmationCard model={sample.model} onAnswer={sample.onAnswer} />
          </section>
        ))}
      </main>
    </Providers>
  </StrictMode>,
);
