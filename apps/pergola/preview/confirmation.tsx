// Development-only gallery of the confirmation card. Every sample is parsed by its contract;
// answers go nowhere. Never imported by src/ and never part of `vite build`.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ReviewedTaskAdmissionSchema, RoutineSchema, RunNowInputSchema } from '@wivyn/accord';
import { Providers } from '../src/app/providers';
import { ConfirmationCard } from '../src/confirmation/ConfirmationCard';
import { fromRunNow, fromTaskAdmission } from '../src/confirmation/adapters';
import type { ConfirmationModel } from '../src/confirmation/model';
import '../src/theme.css';

const id = () => crypto.randomUUID();
const digest = (c: string) => c.repeat(64);
const conversationId = id();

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
  { label: 'Run now', model: fromRunNow(runNow, routine), onAnswer: answered },
  { label: '任务确认', model: fromTaskAdmission(task), onAnswer: answered },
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
