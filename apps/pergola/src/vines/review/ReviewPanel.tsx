import { useState } from 'react';
import { ArrowUpIcon, CheckIcon, GitBranchIcon, MinusIcon, PlusIcon, RefreshCwIcon, SparklesIcon } from 'lucide-react';
import type { ReviewFile, ReviewStatus } from '@wivyn/accord';
import { RowAction } from '@/components/row-action';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { homePath } from '@/lib/path';
import { useBridgeRead } from '@/lib/use-bridge-read';
import type { VinePanelProps } from '../types';
import { FileRow } from './FileRow';
import { errorText, groupsOf, pushable, REASONS } from './review';
import { reviewClient } from './client';

type Repository = Extract<ReviewStatus, { kind: 'repository' }>;
/** What the last action came to, shown above the buttons: done, or why not with Git's own words. */
type Notice = { tone: 'done' | 'failed'; title: string; detail?: string };

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="grid flex-1 place-items-center px-8 text-center text-sm text-subtle-foreground">{children}</div>;
}

/**
 * 审阅: the project repository's changes beside the conversation. Files staged and not, each opening to its diff; stage,
 * unstage or discard one or all; a commit message, drafted by the model or written; commit and push. The status is
 * read again every few seconds, so work Wivyn does meanwhile shows up. What an action came to shows in the panel, where
 * nothing covers its buttons.
 */
export function ReviewPanel({ conversationId, writable }: VinePanelProps) {
  const [read, reload, replace] = useBridgeRead(() => reviewClient.status({ conversationId }), { deps: [conversationId], everyMs: 3000 });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [message, setMessage] = useState('');

  async function act(name: string, run: () => Promise<void>) {
    setBusy(name);
    setNotice(null);
    try { await run(); } catch (error) { setNotice({ tone: 'failed', title: errorText(error) }); reload(); } finally { setBusy(null); }
  }
  const change = (method: 'stage' | 'unstage' | 'discard', paths: string[]) =>
    act(method, async () => { replace(await reviewClient[method]({ conversationId, paths })); });

  const draft = () => act('draft', async () => { setMessage((await reviewClient.draft({ conversationId })).message); });
  const commit = () => act('commit', async () => {
    const result = await reviewClient.commit({ conversationId, message });
    if (result.ok) { setNotice({ tone: 'done', title: `已提交 ${result.commit}：${result.summary}` }); setMessage(''); }
    else setNotice({ tone: 'failed', title: REASONS[result.reason], detail: result.detail });
    reload();
  });
  const push = () => act('push', async () => {
    const result = await reviewClient.push({ conversationId });
    setNotice(result.ok ? { tone: 'done', title: `已推送到 ${result.remote}/${result.branch}` } : { tone: 'failed', title: REASONS[result.reason], detail: result.detail });
    reload();
  });

  const header = (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line-soft px-4">
      <h2 className="text-sm font-medium text-foreground">审阅</h2>
      {read.status === 'ready' && read.value.kind === 'repository' && <Branch status={read.value} />}
      <Button variant="ghost" size="icon-xs" aria-label="刷新" className="ml-auto text-subtle-foreground" onClick={reload}><RefreshCwIcon aria-hidden="true" /></Button>
    </div>
  );

  if (read.status === 'loading') return <>{header}<Empty>正在读取仓库…</Empty></>;
  if (read.status === 'failed') return <>{header}<Empty><span>读不到仓库的状态。<Button variant="link" size="xs" onClick={reload}>重试</Button></span></Empty></>;
  const status = read.value;
  if (status.kind === 'no_project') return <>{header}<Empty>这个对话还没有项目目录。在输入框下方选一个项目，就能在这里审阅它的改动。</Empty></>;
  if (status.kind === 'not_git') return <>{header}<Empty>{homePath(status.cwd)} 不在 Git 仓库里。</Empty></>;

  const { staged, changes } = groupsOf(status);
  const locked = !writable || busy !== null;
  const paths = (files: ReviewFile[]) => files.map(file => file.path);
  return (
    <>
      {header}
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
        {staged.length === 0 && changes.length === 0 && (
          <p className="flex items-center gap-2 px-2 py-6 text-sm text-subtle-foreground"><CheckIcon className="size-4 text-success" aria-hidden="true" />没有改动。</p>
        )}
        {staged.length > 0 && (
          <Group title="已暂存" count={staged.length} action={<Button variant="ghost" size="xs" disabled={locked} onClick={() => void change('unstage', paths(staged))}>全部取消暂存</Button>}>
            {staged.map(file => (
              <FileRow key={`staged:${file.path}`} conversationId={conversationId} file={file} staged disabled={locked}
                actions={<RowAction label="取消暂存" target={file.path} disabled={locked} onClick={() => void change('unstage', [file.path])}><MinusIcon aria-hidden="true" /></RowAction>} />
            ))}
          </Group>
        )}
        {changes.length > 0 && (
          <Group title="改动" count={changes.length} action={<Button variant="ghost" size="xs" disabled={locked} onClick={() => void change('stage', paths(changes))}>全部暂存</Button>}>
            {changes.map(file => (
              <FileRow key={`changes:${file.path}`} conversationId={conversationId} file={file} staged={false} disabled={locked}
                onDiscard={file.unstaged === 'conflicted' ? undefined : () => void change('discard', [file.path])}
                actions={<RowAction label="暂存" target={file.path} disabled={locked} onClick={() => void change('stage', [file.path])}><PlusIcon aria-hidden="true" /></RowAction>} />
            ))}
          </Group>
        )}
        {status.truncated && <p className="px-2 pt-2 text-xs text-subtle-foreground">改动的文件太多，只列出了前 {status.files.length} 个。</p>}
      </div>
      <div className="flex shrink-0 flex-col gap-2 border-t border-line-soft p-3">
        <Textarea aria-label="提交信息" placeholder="提交信息" value={message} disabled={!writable} rows={3}
          onChange={event => setMessage(event.currentTarget.value)}
          onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && staged.length && message.trim() && !locked) { event.preventDefault(); void commit(); } }}
          className="min-h-16 resize-none rounded-xl text-sm" />
        {notice?.tone === 'done' && <p role="status" className="flex items-center gap-1.5 px-1 text-xs text-success"><CheckIcon className="size-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0 truncate">{notice.title}</span></p>}
        {notice?.tone === 'failed' && (
          <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive-soft px-3 py-2 text-xs">
            <p className="text-foreground">{notice.title}</p>
            {notice.detail && <pre className="mt-1 max-h-32 overflow-auto font-mono text-[11px] leading-4 whitespace-pre-wrap text-muted-foreground select-text">{notice.detail}</pre>}
          </div>
        )}
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" disabled={locked || staged.length === 0} onClick={() => void draft()}>
            <SparklesIcon aria-hidden="true" />{busy === 'draft' ? '正在起草…' : '起草'}
          </Button>
          <Button variant="outline" size="sm" className="ml-auto" disabled={locked || !pushable(status)} onClick={() => void push()}>
            <ArrowUpIcon aria-hidden="true" />{busy === 'push' ? '正在推送…' : status.ahead > 0 ? `推送 ${status.ahead}` : '推送'}
          </Button>
          <Button size="sm" disabled={locked || staged.length === 0 || !message.trim()} onClick={() => void commit()}>
            {busy === 'commit' ? '正在提交…' : '提交'}
          </Button>
        </div>
      </div>
    </>
  );
}

function Branch({ status }: { status: Repository }) {
  const folder = status.root.split('/').filter(Boolean).pop();
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-subtle-foreground" title={homePath(status.root)}>
      <span className="truncate">{folder}</span>
      <GitBranchIcon className="size-3 shrink-0" aria-hidden="true" />
      <span className="truncate font-mono">{status.branch ?? 'detached'}</span>
      {status.upstream
        ? (status.ahead > 0 || status.behind > 0) && <span className="shrink-0 font-mono tabular-nums">{status.ahead > 0 && `↑${status.ahead}`}{status.behind > 0 && ` ↓${status.behind}`}</span>
        : status.branch && <span className="shrink-0">· 未推送过</span>}
    </p>
  );
}

function Group({ title, count, action, children }: { title: string; count: number; action: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="mb-2">
      <div className="flex h-7 items-center gap-2 px-2 text-xs text-subtle-foreground">
        <span>{title}</span>
        <span className="font-mono tabular-nums">{count}</span>
        <span className="ml-auto">{action}</span>
      </div>
      <ul>{children}</ul>
    </section>
  );
}
