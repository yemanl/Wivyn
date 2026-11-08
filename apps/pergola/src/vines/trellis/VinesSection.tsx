import { useEffect, useState } from 'react';
import { ChevronRightIcon } from 'lucide-react';
import { errorCode, type VineStatus } from '@wivyn/accord';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Switch } from '@/components/ui/switch';
import { bridge } from '@/lib/bridge';
import type { SettingsSectionProps } from '../types';
import { reloadVines, useVineList } from './vine-list';
import { trellisClient } from './client';

const effectLabels: Record<VineStatus['tools'][number]['effect'], string> = { none: '不改文件', files: '写文件', unknown: '未声明影响' };

/** Whether a Vine runs, and when it does not, why. */
function statusLabel(vine: VineStatus, list: readonly VineStatus[]): string {
  if (vine.status === 'loaded') return '已加载';
  if (vine.status === 'failed') return '失败';
  if (vine.off) return '已关闭';
  const waiting = vine.requires.filter(name => list.find(other => other.name === name)?.status !== 'loaded');
  return waiting.length ? `未开启：需要 ${waiting.join('、')}` : '未开启';
}

/** Vines: every Vine Trellis knows, the owner's first, each with what it adds and a switch unless it is essential. */
export function VinesSection({ active }: SettingsSectionProps) {
  const { list, failed } = useVineList();
  useEffect(() => { if (active) void reloadVines(); }, [active]);
  const own = list?.filter(vine => vine.source === 'user') ?? [];
  const builtIn = list?.filter(vine => vine.source === 'built-in') ?? [];
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-medium">Vines</h2>
      <p className="text-sm text-muted-foreground">Vines 位于 ~/.wivyn/extensions，修改后自动加载。默认预置 Web（web_fetch 开箱即用，web_search 按需读取 ~/.wivyn/web.json）与 Pele。关掉的 Vine 记在 ~/.wivyn/vines.json，立即生效，不用重启。</p>
      <Button variant="outline" onClick={() => void reloadVines()}>刷新 Vines</Button>
      {failed && <p role="alert" className="text-sm text-destructive">Vines 读取失败，请重试。</p>}
      {list && <>
        <h3 className="pt-2 text-sm font-medium">你的 Vines</h3>
        {own.map(vine => <VineRow key={vine.name} vine={vine} list={list} />)}
        {own.length === 0 && <p className="text-sm text-muted-foreground">尚无 Vines。可以请 Agent 创建扩展。</p>}
        <h3 className="pt-2 text-sm font-medium">内置</h3>
        {builtIn.map(vine => <VineRow key={vine.name} vine={vine} list={list} />)}
      </>}
    </div>
  );
}

function VineRow({ vine, list }: { vine: VineStatus; list: readonly VineStatus[] }) {
  const parts = vine.tools.length + vine.sections.length + vine.hooks.length + vine.methods.length;
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState('');
  async function toggle(on: boolean) {
    setSwitching(true);
    try { await trellisClient.switch({ name: vine.name, on }); setSwitchError(''); }
    catch (error) { setSwitchError(`没有${on ? '打开' : '关掉'}：${errorCode(error)}`); }
    finally { setSwitching(false); await reloadVines(); }
  }
  return (
    <Collapsible className="group/vine border-b py-3">
      <div className="flex items-center gap-3">
        <CollapsibleTrigger disabled={parts === 0} className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {parts > 0 && <ChevronRightIcon className="size-3.5 shrink-0 transition-transform group-data-open/vine:rotate-90 motion-reduce:transition-none" aria-hidden="true" />}
          <span className="flex-1">{vine.name}</span>
          <span className="text-muted-foreground">{statusLabel(vine, list)}</span>
        </CollapsibleTrigger>
        {vine.switchable && <Switch checked={!vine.off} disabled={switching} onCheckedChange={on => void toggle(on)} aria-label={`启用 ${vine.name}`} />}
      </div>
      {vine.description && <p className="text-sm text-muted-foreground">{vine.description}</p>}
      {vine.error && <p className="text-sm text-destructive">{vine.error}</p>}
      {switchError && <p role="alert" className="text-sm text-destructive">{switchError}</p>}
      <CollapsibleContent className="space-y-2 pt-2 text-xs text-muted-foreground">
        {vine.tools.length > 0 && <Parts label="工具" items={vine.tools.map(tool => `${tool.name} · ${effectLabels[tool.effect]}`)} />}
        {vine.sections.length > 0 && <Parts label="提示" items={vine.sections} />}
        {vine.hooks.length > 0 && <Parts label="Hooks" items={vine.hooks} />}
        {vine.methods.length > 0 && (
          <div>
            <p className="pb-1 text-subtle-foreground">方法</p>
            <ul className="space-y-1">{vine.methods.map(method => <MethodRow key={method.name} vine={vine} method={method} />)}</ul>
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

function Parts({ label, items }: { label: string; items: readonly string[] }) {
  return <div><p className="pb-1 text-subtle-foreground">{label}</p><ul className="font-mono break-all">{items.map(item => <li key={item}>{item}</li>)}</ul></div>;
}

/**
 * One method. The owner's own Vine may be tried from here when the method takes no input; built-in methods belong to
 * their screens and are only listed.
 */
function MethodRow({ vine, method }: { vine: VineStatus; method: VineStatus['methods'][number] }) {
  const [result, setResult] = useState<string>();
  const [running, setRunning] = useState(false);
  const runnable = vine.source === 'user' && vine.status === 'loaded' && method.bare;
  async function run() {
    setRunning(true);
    try { setResult(JSON.stringify(await bridge().call(vine.name, method.name, {}), null, 2)); }
    catch (error) { setResult(`失败：${errorCode(error)}`); }
    finally { setRunning(false); }
  }
  return (
    <li>
      <div className="flex items-center gap-2">
        <span className="font-mono">{method.name}</span>
        {runnable && <Button variant="ghost" size="sm" disabled={running} onClick={() => void run()} aria-label={`运行 ${vine.name}.${method.name}`}>{running ? '正在运行…' : '运行'}</Button>}
      </div>
      {result !== undefined && <pre className="mt-1 overflow-x-auto rounded-md bg-muted p-2 font-mono whitespace-pre-wrap break-all">{result}</pre>}
    </li>
  );
}
