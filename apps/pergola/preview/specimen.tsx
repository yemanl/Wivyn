// Development-only specimen of the v2 Pergola components (WIVYN-37): every component and its states,
// fed by contract-validated samples. Nothing here reaches Heartwood. Never imported by src/.
import './mock-bridge';
import { SettingsPage } from '../src/settings/SettingsPage';
import { StrictMode, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Brain, Settings, SquarePen } from 'lucide-react';
import type { TranscriptItem } from '@wivyn/accord';
import { Providers } from '../src/app/providers';
import { ConversationHeader } from '../src/app-shell/ConversationHeader';
import { ProjectGroups } from '../src/app-shell/ProjectGroups';
import { AskCard } from '../src/ask/AskCard';
import { Button } from '../src/components/ui/button';
import { Message, MessageContent } from '../src/components/ui/message';
import { PromptInput, PromptInputFooter, PromptInputSubmit, PromptInputTextarea, type PromptInputMode } from '../src/components/ui/prompt-input';
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider } from '../src/components/ui/sidebar';
import { ContextUsage, ModelMenu, ProjectChip } from '../src/composer/ComposerTools';
import { Markdown } from '../src/markdown/Markdown';
import { ReasoningTrace } from '../src/trace/ReasoningTrace';
import { ToolTrace } from '../src/trace/ToolTrace';
import * as sample from './specimen-data';
import './specimen.css';

const noActions = () => ({ open: () => {} });

function OwnerMessage({ text }: { text: string }) {
  return (
    <Message from="user">
      <div className="text-xs text-subtle-foreground">你 · 已保存</div>
      <MessageContent>{text}</MessageContent>
    </Message>
  );
}

function WivynMessage({ text, streaming = false, note }: { text: string; streaming?: boolean; note?: string }) {
  return (
    <Message from="assistant">
      <div className="text-xs text-subtle-foreground">Wivyn{note && ` · ${note}`}</div>
      <MessageContent className="whitespace-normal">
        <Markdown text={text} streaming={streaming} />
      </MessageContent>
    </Message>
  );
}

/** How a transcript item will read once WIVYN-38 and WIVYN-28 wire these components in. */
function Item({ item }: { item: TranscriptItem }) {
  switch (item.type) {
    case 'message': return item.role === 'owner' ? <OwnerMessage text={item.text} /> : <WivynMessage text={item.text} streaming={item.live} />;
    case 'reasoning': return <ReasoningTrace text={item.text} live={item.live} />;
    case 'tool': return <ToolTrace item={item} />;
    case 'partial': return <WivynMessage text={item.text} note="已停止" />;
    case 'error': return <p className="text-xs text-destructive" role="status">回答失败。你的消息已保存。</p>;
  }
}

/** Plays `text` in growing chunks, as a live item would, then settles it. */
function useStream(text: string, run: number) {
  const [length, setLength] = useState(0);
  useEffect(() => {
    setLength(0);
    const timer = setInterval(() => setLength(current => {
      if (current >= text.length) { clearInterval(timer); return current; }
      return Math.min(text.length, current + 2 + Math.floor(Math.random() * 4));
    }), 45);
    return () => clearInterval(timer);
  }, [text, run]);
  return { text: text.slice(0, length), live: length < text.length };
}

function Composer({ cwd = sample.header.cwd, used = 76_000, mode = 'send', draft = '' }: { cwd?: string | null; used?: number; mode?: PromptInputMode; draft?: string }) {
  const [model, setModel] = useState('claude-opus-5-5');
  const [text, setText] = useState(draft);
  return (
    <PromptInput onSubmit={() => setText('')} aria-label="发送消息">
      <PromptInputTextarea aria-label="消息" placeholder="交给 Wivyn…" value={text} onChange={event => setText(event.currentTarget.value)} />
      <PromptInputFooter>
        <div className="flex min-w-0 items-center gap-0.5">
          <ProjectChip cwd={cwd} />
          <ModelMenu models={sample.models} current={model} onChange={setModel} />
        </div>
        <div className="ml-auto flex items-center gap-1">
          <ContextUsage used={used} limit={200_000} context={{ tokens: used, reportedTokens: Math.round(used * 0.85), estimatedTokens: used - Math.round(used * 0.85), limit: 200_000, compaction: { enabled: true, blockingAt: 160_000, backgroundAt: 120_000 }, compacting: false }} />
          <PromptInputSubmit mode={mode} disabled={mode === 'send' && !text.trim()} onStop={() => {}} />
        </div>
      </PromptInputFooter>
    </PromptInput>
  );
}

function SpecimenSidebar() {
  return (
    <Sidebar collapsible="none" className="w-64 shrink-0">
      <SidebarHeader>
        <div className="flex h-8 items-center justify-between pl-2">
          <span className="text-sm font-semibold tracking-wide">Wivyn</span>
          <Button variant="ghost" size="icon-sm" aria-label="新对话"><SquarePen /></Button>
        </div>
        <SidebarMenu>
          <SidebarMenuItem><SidebarMenuButton><Brain /><span>Hiraeth</span></SidebarMenuButton></SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <ProjectGroups items={sample.conversations} activeId={sample.conversations[0]!.conversationId} actions={noActions} />
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu><SidebarMenuItem><SidebarMenuButton><Settings /><span>设置</span></SidebarMenuButton></SidebarMenuItem></SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}

/** The whole window at once: sidebar, header, one working turn and the composer. */
function Window() {
  const [run, setRun] = useState(0);
  const stream = useStream(sample.streamingText, run);
  return (
    <div className="flex h-[780px] overflow-hidden rounded-xl border border-border bg-sidebar shadow-sm">
      <SidebarProvider style={{ minHeight: 0, paddingTop: 0 }} className="h-full w-auto shrink-0 bg-sidebar">
        <SpecimenSidebar />
      </SidebarProvider>
      <main className="my-2 mr-2 flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-background shadow-sm">
        <ConversationHeader {...sample.header} />
        <div className="min-h-0 flex-1 overflow-y-auto" style={{ scrollbarGutter: 'stable both-edges' }}>
          <div className="mx-auto flex w-full max-w-[808px] flex-col gap-9 px-6 pt-7 pb-8">
            <section className="flex flex-col gap-5">
              <OwnerMessage text={sample.ownerText} />
              <div className="flex flex-col">
                <ReasoningTrace text={sample.reasoningText} live={false} />
                <ToolTrace item={sample.tools.readDone} />
                <ToolTrace item={sample.tools.edit} />
                <ToolTrace item={sample.tools.bashDone} />
              </div>
              <WivynMessage text={sample.markdownText} />
            </section>
            <section className="flex flex-col gap-5">
              <OwnerMessage text="好，删掉吧。顺便看看摘要在只有标点的段落上会不会出错。" />
              <div className="flex flex-col">
                <ToolTrace item={sample.tools.readRunning} />
              </div>
              <WivynMessage text={stream.text} streaming={stream.live} />
              {!stream.live && <Button variant="ghost" size="xs" className="self-start" onClick={() => setRun(run + 1)}>重放流式文字</Button>}
            </section>
          </div>
        </div>
        <div className="mx-auto w-full max-w-[808px] shrink-0 px-6 pb-5">
          <Composer mode={stream.live ? 'stop' : 'send'} />
        </div>
      </main>
    </div>
  );
}

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex scroll-mt-16 flex-col gap-4">
      <div className="flex flex-col gap-1 border-b border-border pb-2">
        <h2 id={`${id}-title`} className="text-base font-medium text-foreground">{title}</h2>
        {note && <p className="text-xs text-subtle-foreground">{note}</p>}
      </div>
      {children}
    </section>
  );
}

function State({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-subtle-foreground">{label}</p>
      <div className={wide ? '' : 'rounded-xl bg-background p-5 shadow-sm'}>{children}</div>
    </div>
  );
}

function StreamingState() {
  const [run, setRun] = useState(0);
  const stream = useStream(sample.markdownText, run);
  return (
    <div className="flex flex-col gap-3">
      <WivynMessage text={stream.text} streaming={stream.live} />
      <Button variant="outline" size="xs" className="self-start" disabled={stream.live} onClick={() => setRun(run + 1)}>{stream.live ? '正在生成…' : '重放'}</Button>
    </div>
  );
}

const sections = [
  ['window', '整体'], ['message', 'Message'], ['markdown', 'Markdown 与 CodeBlock'], ['streaming', '流式文字'],
  ['trace', 'Trace 行'], ['reasoning', '思考行'], ['composer', 'Composer'], ['ask', '询问卡'], ['header', '对话头部'], ['sidebar', '侧栏'], ['settings', '设置'],
] as const;

function Specimen() {
  return (
    <div className="h-full overflow-y-auto bg-canvas">
      <nav aria-label="样张目录" className="sticky top-0 z-30 border-b border-border bg-canvas">
        <div className="mx-auto flex max-w-[1180px] items-center gap-1 overflow-x-auto px-6 py-2">
          <span className="mr-3 shrink-0 text-sm font-semibold">Pergola 样张</span>
          {sections.map(([id, title]) => <a key={id} href={`#${id}`} className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">{title}</a>)}
        </div>
      </nav>
      <div className="mx-auto flex max-w-[1180px] flex-col gap-14 px-6 pt-8 pb-24">
        <Section id="window" title="整体" note="一扇窗里的组合：按项目分组的侧栏、对话头部、一轮做完的工作和一轮正在进行的工作。">
          <Window />
        </Section>

        <div className="mx-auto flex w-full max-w-[808px] flex-col gap-14">
          <Section id="message" title="Message" note="你在右（藤雾浅底），Wivyn 在左（井色底）；同一个阅读字号，只用颜色区分。">
            <State label="一轮回答"><div className="flex flex-col gap-5"><OwnerMessage text={sample.ownerText} /><WivynMessage text="问题出在 `countWords`：它没有过滤空行。我改好了，测试也通过了。" /></div></State>
            <State label="已停止（保留已生成的部分）"><div className="flex flex-col gap-5"><Item item={sample.partialItem} /><p className="text-xs text-subtle-foreground">已停止。你的消息已保存。</p></div></State>
            <State label="回答失败"><div className="flex flex-col gap-5"><OwnerMessage text="再帮我看看导出 EPUB 的脚本。" /><Item item={sample.errorItem} /></div></State>
            <State label="等待回答"><div className="flex flex-col gap-5"><OwnerMessage text="再帮我看看导出 EPUB 的脚本。" /><p className="text-xs text-waiting" role="status">消息已保存，等待 Wivyn 回答。</p></div></State>
          </Section>

          <Section id="markdown" title="Markdown 与 CodeBlock" note="streamdown 渲染，shiki 按需加载语言，代码颜色取自藤雾 token。复制只在代码块上。">
            <State label="Wivyn 的回答"><WivynMessage text={sample.markdownText} /></State>
            <State label="各种元素"><WivynMessage text={sample.markdownShowcase} /></State>
          </Section>

          <Section id="streaming" title="流式文字" note="生成中的 live 条目原地增长，未闭合的块也能正常显示；保存后被同一位置的已保存条目替换。">
            <State label="生成中 → 已保存"><StreamingState /></State>
          </Section>

          <Section id="trace" title="Trace 行" note="所有工作共用一行：图标、时态正确的标题、安静的描述、右侧一个短事实；点开看内容。内容按 Heartwood 给的类型渲染，不看工具名。">
            <State label="terminal：运行中 · 完成 · 失败 · 输出被截断 · 尚未开始">
              <div className="flex flex-col">
                <ToolTrace item={sample.tools.bashRunning} defaultOpen />
                <ToolTrace item={sample.tools.bashDone} defaultOpen />
                <ToolTrace item={sample.tools.bashError} defaultOpen />
                <ToolTrace item={sample.tools.bashTruncated} />
                <ToolTrace item={sample.tools.pending} />
              </div>
            </State>
            <State label="diff：已修改 · 修改失败（回落到 text）">
              <div className="flex flex-col"><ToolTrace item={sample.tools.edit} defaultOpen /><ToolTrace item={sample.tools.editError} defaultOpen /></div>
            </State>
            <State label="file：已读取 · 正在读取 · 读取失败">
              <div className="flex flex-col"><ToolTrace item={sample.tools.readDone} defaultOpen /><ToolTrace item={sample.tools.readRunning} /><ToolTrace item={sample.tools.readError} defaultOpen /></div>
            </State>
            <State label="text 与 json：任何 Vine 的工具 · 调用失败">
              <div className="flex flex-col"><ToolTrace item={sample.tools.text} defaultOpen /><ToolTrace item={sample.tools.json} defaultOpen /><ToolTrace item={sample.tools.jsonError} /></div>
            </State>
          </Section>

          <Section id="reasoning" title="思考行" note="折叠成一行；生成时标题流光，结束后显示第一句。">
            <State label="思考中 · 已思考"><div className="flex flex-col"><Item item={sample.reasoning.live} /><Item item={sample.reasoning.done} /></div></State>
          </Section>

          <Section id="composer" title="Composer" note="项目 chip、模型菜单、上下文用量。模型列表和用量的契约还没有，这里是草案数据。">
            <State label="项目对话 · 用量 38%" wide><Composer /></State>
            <State label="日常对话（没有项目目录）· 用量 78%" wide><Composer cwd={null} used={156_000} /></State>
            <State label="生成中（可停止）· 用量 93%" wide><Composer used={186_000} mode="stop" draft="下一条消息的草稿" /></State>
          </Section>

          <Section id="ask" title="询问卡" note="确认卡的形状，现在是「Wivyn 问你」，背后是核心工具 ask_owner。">
            <State label="选项，也可以自己写" wide><AskCard ask={sample.asks.choice!} /></State>
            <State label="只写文字" wide><AskCard ask={sample.asks.text!} /></State>
            <State label="已回答" wide><AskCard ask={sample.asks.answered!} /></State>
            <State label="这一轮已停止" wide><AskCard ask={sample.asks.cancelled!} /></State>
          </Section>

          <Section id="header" title="对话头部" note="标题、工作目录；在 git 仓库里时显示当前分支。">
            <State label="项目 + 分支" wide><div className="rounded-xl bg-background shadow-sm"><ConversationHeader {...sample.header} /></div></State>
            <State label="项目，不是 git 仓库" wide><div className="rounded-xl bg-background shadow-sm"><ConversationHeader title="整理 10 月的照片" cwd="/Users/owner/Pictures/2026-10" branch={null} /></div></State>
            <State label="日常" wide><div className="rounded-xl bg-background shadow-sm"><ConversationHeader title="本周阅读清单" cwd={null} branch={null} /></div></State>
          </Section>

          <Section id="settings" title="设置" note="四个标签页，模型写入、Vines 状态和 Graft 文件。这里使用合约样例。">
            <div className="flex min-h-[540px] flex-col rounded-xl border border-border bg-background">
              <SettingsPage section="model" health={{ status: 'ready', value: { schemaVersion: 1, service: 'wivyn-engine', status: 'ok', runtime: 'pi-durable', agent: 'not_configured' } }} writable />
            </div>
          </Section>

          <Section id="sidebar" title="侧栏" note="对话按项目目录分组，最近活跃的项目在前；没有目录的放在「日常」。">
            <State label="按项目分组" wide>
              <div className="h-[560px] w-64 overflow-hidden rounded-xl border border-border">
                <SidebarProvider style={{ minHeight: 0, paddingTop: 0 }} className="h-full bg-sidebar"><SpecimenSidebar /></SidebarProvider>
              </div>
            </State>
          </Section>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Providers><Specimen /></Providers></StrictMode>);
