import { useId, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { AllowanceFields, toBudget } from '@/lib/allowance';
import { useBridgeRead, type BridgeRead } from '@/lib/use-bridge-read';
import { useRoutineEdit } from './edit-store';
import { submitEdit } from './edit-submit';
import { scheduleText } from './describe';
import { editProblem, renamedChoices, sameCapability, scheduleOf, staleCapabilities, type CapabilitySelection, type EditSchedule } from './routine-edit';
import { RevisionConflict } from './RevisionConflict';

const WEEKDAYS: [string, string][] = [['1', '一'], ['2', '二'], ['3', '三'], ['4', '四'], ['5', '五'], ['6', '六'], ['7', '日']];

type Props = {
  writable: boolean;
  /** Called once the Engine accepted the proposal, so the owner can be brought to the shared confirmation. */
  onProposed: () => void;
};

/**
 * Editing a saved Routine. Submitting only generates a proposal for the shared confirmation card;
 * it never changes the saved plan directly. While an attempt's reply is outstanding, the frozen
 * proposal is retried as-is and the fields stay locked until the owner retries or discards it.
 */
export function RoutineEditor({ writable, onProposed }: Props) {
  const { draft, phase, problem, change, setPhase, setProblem, retarget, close } = useRoutineEdit();
  const [capabilities, reloadCapabilities] = useBridgeRead(wivyn => wivyn.proactive.capabilities());
  if (!draft) return null;

  const ready = capabilities.status === 'ready';
  const available = ready ? capabilities.value : [];
  const locked = phase !== 'idle';
  const schedule = scheduleOf(draft.schedule);

  const submit = async () => {
    if (!draft || phase === 'submitting') return;
    if (phase !== 'lost') {
      const found = editProblem(draft, { ready, available });
      if (found) { setProblem(found); return; }
      if (!schedule.ok) { setProblem('日程还不完整。'); return; }
    }
    setProblem(null);
    setPhase('submitting');
    const outcome = await submitEdit.submit({
      attempt: draft.attempt, routineId: draft.routineId, expectedRevision: draft.expectedRevision,
      definition: {
        conversationId: draft.conversationId, title: draft.title.trim(), content: draft.content.trim(),
        // In the lost phase the frozen proposal is resent and this value never reaches the Engine.
        schedule: schedule.ok ? schedule.schedule : { kind: 'daily', zone: 'UTC', time: '00:00' },
        capabilities: draft.capabilities, budget: toBudget(draft),
      },
    });
    if (outcome.kind === 'confirmed') {
      close();
      onProposed();
      toast.success('预览已生成，请在上方「待确认」确认。');
    } else if (outcome.kind === 'conflict') setPhase('conflict');
    else if (outcome.kind === 'refused') {
      setPhase('idle');
      setProblem('待确认的提案太多了，这次没有生成。先处理上面的待确认，或等它们过期。');
    } else setPhase('lost');
  };

  return (
    <div className="flex flex-col gap-4">
      {phase === 'conflict' && <RevisionConflict draft={draft} onAdopt={retarget} onCancel={close} />}
      {phase === 'lost' && (
        <p role="status" className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
          没有收到回复，这次提交的结果还不确定。再点一次会原样重试；放弃会丢弃这次提交。
        </p>
      )}
      <form
        aria-label="编辑 Routine" aria-busy={phase === 'submitting'}
        className="flex flex-col gap-5"
        onSubmit={event => { event.preventDefault(); void submit(); }}
        onKeyDown={event => { if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault(); }}
      >
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-medium">编辑 Routine</h2>
          <p className="text-xs text-subtle-foreground">基于第 {draft.expectedRevision} 版修改。提交只是生成一份预览，确认后才会替换当前计划。</p>
        </div>

        <Field label="名称" htmlFor="routine-edit-title">
          <Input id="routine-edit-title" value={draft.title} maxLength={120} disabled={locked} className="bg-background"
            onChange={event => change({ title: event.target.value })} />
        </Field>

        <Field label="指令" htmlFor="routine-edit-content" hint="每次运行都会按这段指令工作。">
          <Textarea id="routine-edit-content" rows={4} value={draft.content} maxLength={8000} disabled={locked}
            className="max-h-60 bg-background"
            onChange={event => change({ content: event.target.value })} />
        </Field>

        <Field label="日程" hint={`按所填时区的时刻运行，IANA 名称如 Asia/Shanghai。${previewOf(schedule)}`}>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={draft.schedule.kind} disabled={locked}
              onValueChange={kind => change({ schedule: { ...draft.schedule, kind: kind as EditSchedule['kind'] } })}>
              <SelectTrigger size="sm" className="w-28 bg-background" aria-label="运行频率"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="once">一次</SelectItem>
                <SelectItem value="daily">每天</SelectItem>
                <SelectItem value="weekly">每周</SelectItem>
              </SelectContent>
            </Select>
            {draft.schedule.kind === 'once' && (
              <Input type="date" aria-label="运行日期" value={draft.schedule.date} disabled={locked} className="w-40 bg-background"
                onChange={event => change({ schedule: { ...draft.schedule, date: event.target.value } })} />
            )}
            <Input type="time" aria-label="运行时间" value={draft.schedule.time} disabled={locked} className="w-28 bg-background"
              onChange={event => change({ schedule: { ...draft.schedule, time: event.target.value } })} />
            <Input aria-label="时区" value={draft.schedule.zone} disabled={locked} className="w-44 bg-background"
              onChange={event => change({ schedule: { ...draft.schedule, zone: event.target.value } })} />
          </div>
          {draft.schedule.kind === 'weekly' && (
            <ToggleGroup type="multiple" size="sm" variant="outline" disabled={locked} aria-label="每周几运行"
              value={draft.schedule.weekdays.map(String)}
              onValueChange={values => change({ schedule: { ...draft.schedule, weekdays: values.map(Number).sort((a, b) => a - b) } })}>
              {WEEKDAYS.map(([value, label]) => <ToggleGroupItem key={value} value={value}>{label}</ToggleGroupItem>)}
            </ToggleGroup>
          )}
        </Field>

        <Field label="可以使用" hint="只授予勾选的能力；不勾选时，运行只能思考和回答。">
          <CapabilityPicker draft={draft} capabilities={capabilities} reload={reloadCapabilities} disabled={locked}
            onToggle={(choice, on) => change({ capabilities: on ? [...draft.capabilities, choice] : draft.capabilities.filter(c => !sameCapability(c, choice)) })} />
        </Field>

        <Field label="额度" hint="用完任何一项，这次运行就会停下。">
          <AllowanceFields value={draft} onChange={change} />
        </Field>

        {phase === 'idle' && <p className="text-xs text-subtle-foreground">确认预览会让这个 Routine 按新版恢复运行，暂停中的也不例外。</p>}
        {problem && <p role="alert" className="text-xs text-destructive">{problem}</p>}

        <div className="flex gap-2">
          {phase === 'lost' ? (
            <>
              <Button type="button" size="sm" disabled={!writable} onClick={() => void submit()}>原样重试</Button>
              <Button type="button" variant="ghost" size="sm" className="text-subtle-foreground"
                onClick={() => { submitEdit.discard(); setPhase('idle'); }}>放弃这次提交</Button>
            </>
          ) : (
            <>
              <Button type="submit" size="sm" disabled={!writable || locked}>
                {phase === 'submitting' ? '正在生成预览…' : '生成预览'}
              </Button>
              <Button type="button" variant="ghost" size="sm" className="text-subtle-foreground" disabled={phase === 'submitting'} onClick={close}>取消</Button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}

const previewOf = (schedule: ReturnType<typeof scheduleOf>) => {
  if (!schedule.ok) return '';
  return `将按 ${scheduleText(schedule.schedule)} 运行。`;
};

/** Saved selections the current discovery does not confirm: removable, and they block the review. */
function CapabilityPicker({ draft, capabilities, reload, disabled, onToggle }: {
  draft: { capabilities: CapabilitySelection[] };
  capabilities: BridgeRead<CapabilitySelection[]>;
  reload: () => void;
  disabled: boolean;
  onToggle: (choice: CapabilitySelection, on: boolean) => void;
}) {
  const id = useId();
  const ready = capabilities.status === 'ready';
  const available = ready ? capabilities.value : [];
  const unconfirmed = staleCapabilities(available, draft.capabilities);
  const blocked = new Set(renamedChoices(available, draft.capabilities).map(c => c.id));
  const savedTitle = ready ? '已保存，但当前不可用' : '已保存的选择，还在核对可用性';
  return (
    <div className="flex flex-col gap-2.5">
      {capabilities.status === 'loading' ? <Skeleton className="h-4 w-40" />
        : capabilities.status === 'failed' ? (
          <p className="text-xs text-subtle-foreground">暂时读不到可用能力。
            <Button type="button" variant="link" size="xs" className="h-auto px-0" onClick={reload}>重试</Button>
          </p>
        ) : available.length === 0 ? (
          <p className="text-xs text-subtle-foreground">现在没有可授予的能力。可以在设置里开启 Skill、MCP 或 Web。</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {available.map(c => (
              <li key={c.id} className="flex items-center gap-2">
                <Checkbox id={`${id}-${c.id}`} disabled={disabled || blocked.has(c.id)} checked={draft.capabilities.some(s => sameCapability(s, c))}
                  onCheckedChange={checked => onToggle(c, checked === true)} />
                <label htmlFor={`${id}-${c.id}`} className="text-sm">{c.label}{blocked.has(c.id) && <span className="text-xs text-subtle-foreground">（保存的旧名称还在，移除后才能勾选）</span>}</label>
              </li>
            ))}
          </ul>
        )}
      {unconfirmed.length > 0 && (
        <div className="flex flex-col gap-2 rounded-md bg-muted px-3 py-2.5">
          <p className="text-xs font-medium text-muted-foreground">{savedTitle}</p>
          <ul className="flex flex-col gap-2">
            {unconfirmed.map(c => (
              <li key={c.id} className="flex items-center gap-2">
                <Checkbox id={`${id}-saved-${c.id}`} checked disabled={disabled}
                  onCheckedChange={checked => { if (checked !== true) onToggle(c, false); }} />
                <label htmlFor={`${id}-saved-${c.id}`} className="text-sm text-muted-foreground">{c.label}{ready && <span className="text-xs text-subtle-foreground">（取消勾选即移除）</span>}</label>
              </li>
            ))}
          </ul>
          {ready && <p className="text-xs text-subtle-foreground">移除后才能生成预览；名称变过的能力不会自动勾上新名称。</p>}
        </div>
      )}
    </div>
  );
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      {htmlFor ? <label htmlFor={htmlFor} className="text-xs font-medium text-muted-foreground">{label}</label>
        : <span className="text-xs font-medium text-muted-foreground">{label}</span>}
      {children}
      {hint && <p className="text-xs text-subtle-foreground">{hint}</p>}
    </div>
  );
}
