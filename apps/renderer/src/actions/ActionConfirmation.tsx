import type { ActionResult } from '@wivyn/contracts';
import { ChevronDownIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ConfirmationCard } from '@/confirmation/ConfirmationCard';
import { actionDecision, fromActionResult } from '@/confirmation/adapters';
import { bridge } from '@/lib/bridge';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { cn } from '@/lib/utils';

const REFRESH_MS = 2_000;
// Settled Actions stay in view this long, so the owner sees how a recent one ended.
const RECENT_MS = 30 * 60_000;
const open = (status: ActionResult['status']) => status === 'proposed' || status === 'approved' || status === 'executing';

/**
 * The file Actions Wivyn proposed in this conversation, confirmed in place. A card shows the exact
 * preview; approving sends that proposal's digest, so what is written is what was shown.
 */
export function ConversationActions({ conversationId, writable }: { conversationId: string; writable: boolean }) {
  const [read, reload] = useBridgeRead(wivyn => wivyn.capabilities.actions(conversationId), { deps: [conversationId], everyMs: REFRESH_MS });
  // Actions seen unsettled in this window stay after they settle, however old they are.
  const seen = useRef(new Set<string>());
  if (read.status !== 'ready') return null;
  const now = Date.now();
  const shown = read.value.filter(result => {
    const { proposalId, createdAt } = result.proposal;
    if (open(result.status)) seen.current.add(proposalId);
    return seen.current.has(proposalId) || now - createdAt < RECENT_MS;
  }).sort((a, b) => a.proposal.createdAt - b.proposal.createdAt);
  if (!shown.length) return null;
  return (
    <section aria-label="文件 Action" className="flex flex-col gap-4">
      {shown.map(result => <ActionCard key={result.proposal.proposalId} result={result} writable={writable} changed={reload} />)}
    </section>
  );
}

const outcome: Partial<Record<ActionResult['reason'], string>> = {
  target_changed: '文件在批准前被改过，没有写入。需要的话，请 Wivyn 按现在的内容重新提议。',
  policy_denied: '当前权限不允许写入这个位置。',
  io_failure: '写入时出错，文件没有改动。',
};

function ActionCard({ result, writable, changed }: { result: ActionResult; writable: boolean; changed: () => void }) {
  const { proposal, status, reason } = result;
  const [resuming, setResuming] = useState(false);
  const note = status === 'uncertain'
    ? `写入时被打断，${proposal.path} 可能已经改了，也可能没有。请自己打开文件核对；这个 Action 不会自动重试。`
    : status === 'approved'
      ? '已批准，但还没有执行（Wivyn 可能中途退出了）。确认文件没有被别处改过后，可以继续执行。'
      : outcome[reason] ?? null;

  const resume = async () => {
    setResuming(true);
    try {
      await bridge().capabilities.resume({ schemaVersion: 1, proposalId: proposal.proposalId, conversationId: proposal.conversationId, proposalDigest: proposal.proposalDigest });
    } catch { toast.error('没能确认是否已继续执行，已重新读取。'); }
    setResuming(false);
    changed();
  };

  return (
    <div className="flex flex-col gap-2">
      <ConfirmationCard
        model={fromActionResult(result)}
        preview={<ActionPreview result={result} folded={!open(status)} />}
        onAnswer={async answer => {
          if (!writable) throw new Error('runtime_unavailable');
          // Throws on a lost reply; the card then offers only the same answer again.
          try { await bridge().capabilities.decide(actionDecision(result, answer)); } finally { changed(); }
        }}
      />
      {note && <p role="status" className={cn('px-1 text-xs', status === 'uncertain' ? 'text-destructive' : 'text-subtle-foreground')}>{note}</p>}
      {status === 'approved' && (
        <Button size="sm" variant="outline" className="self-start" disabled={!writable || resuming} onClick={() => void resume()}>继续执行</Button>
      )}
    </div>
  );
}

/** What the Action writes: the diff for a replacement, the full content for a new file. Plain text only. */
function ActionPreview({ result, folded }: { result: ActionResult; folded: boolean }) {
  const { preview, operation } = result.proposal;
  const replace = operation === 'replace_text';
  // A settled Action keeps its preview one click away, so the conversation stays short.
  if (folded) {
    return (
      <Collapsible>
        <Fold label={replace ? '查看改动' : '查看写入的内容'} />
        <CollapsibleContent className="pt-1.5"><Lines label={replace ? '改动' : '写入的内容'} text={replace ? preview.diff : preview.after} diff={replace} /></CollapsibleContent>
      </Collapsible>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <Lines label={replace ? '改动' : '写入的内容'} text={replace ? preview.diff : preview.after} diff={replace} />
      {replace && preview.before !== null && (
        <Collapsible>
          <Fold label="查看原文" />
          <CollapsibleContent className="pt-1.5"><Lines label="原文" text={preview.before} diff={false} /></CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

function Fold({ label }: { label: string }) {
  return (
    <CollapsibleTrigger className="group flex items-center gap-1 text-xs text-subtle-foreground hover:text-foreground">
      {label}<ChevronDownIcon className="size-3 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
    </CollapsibleTrigger>
  );
}

const lineTone = (line: string) =>
  line.startsWith('+') && !line.startsWith('+++') ? 'text-success' : line.startsWith('-') && !line.startsWith('---') ? 'text-destructive' : undefined;

function Lines({ label, text, diff }: { label: string; text: string; diff: boolean }) {
  return (
    <pre aria-label={label} className="max-h-64 overflow-auto rounded-lg border bg-background px-3 py-2 font-mono text-xs leading-relaxed select-text">
      {text === '' ? <span className="text-subtle-foreground">（空）</span>
        : diff ? text.split('\n').map((line, i) => <span key={i} className={cn('block whitespace-pre', lineTone(line))}>{line || ' '}</span>)
          : <span className="whitespace-pre-wrap break-words">{text}</span>}
    </pre>
  );
}
