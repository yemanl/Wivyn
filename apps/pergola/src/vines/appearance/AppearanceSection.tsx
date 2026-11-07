import { CircleDot, Palette, RotateCcw, Scroll, Sun, Wind } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { defaultAppearance, lightTints, useAppearance, type LightTint } from '@/appearance/appearance-store';
import { ConversationBackdrop } from '@/app-shell/StartPage';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { SettingRow } from '@/settings/SettingRow';
import type { SettingsSectionProps } from '../types';

const tintNames: Record<LightTint, { name: string; line: string }> = {
  wisteria: { name: '紫藤', line: '本来的紫光，花在光里转为深紫' },
  moon: { name: '月光', line: '偏冷的银蓝，安静' },
  dawn: { name: '晨曦', line: '带一点粉的晨光' },
  dusk: { name: '暮金', line: '傍晚的暖金色' },
};

/**
 * 外观 (WIVYN-52): the light over the wisteria and the paper over the light. Every change shows at once in the preview
 * above, the same backdrop the conversation uses; the look stays in this window's storage.
 */
export function AppearanceSection({ active: open, selected }: SettingsSectionProps) {
  const active = open && selected;
  const look = useAppearance();
  const changed = (Object.keys(defaultAppearance) as (keyof typeof defaultAppearance)[]).some(key => look[key] !== defaultAppearance[key]);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-xl font-medium">外观</h2>
        <Button variant="ghost" size="sm" disabled={!changed} onClick={look.reset} className="text-subtle-foreground">
          <RotateCcw className="group-hover/button:animate-icon-back motion-reduce:animate-none" />恢复默认
        </Button>
      </div>
      {/* The preview paints its own copy of the art, so only while this section is open. */}
      {active && <Preview />}

      <Group title="打光" line="紫藤背后那束缓慢移动的光。">
        <SettingRow icon={Palette} title="光色" line={tintNames[look.light].line}
          control={<TintPicker value={look.light} onChange={light => look.set({ light })} />} />
        <SettingRow icon={Sun} title="光的强度" line={look.glow === 0 ? '关掉光，只留淡墨的紫藤' : '光越强，照到的花越深'}
          control={<Strength label="光的强度" value={look.glow} onChange={glow => look.set({ glow })} />} />
        <SettingRow icon={Wind} title="光会移动" line={look.drift ? '光在画面里缓慢来回' : '光停在左侧，不再移动'}
          control={<Switch checked={look.drift} aria-label="光会移动" onCheckedChange={drift => look.set({ drift })} />} />
        <SettingRow icon={CircleDot} title="角落光池" line="左下角一小片不动的光"
          control={<Switch checked={look.pool} aria-label="角落光池" onCheckedChange={pool => look.set({ pool })} />} />
      </Group>

      <Group title="纸色" line="阅读时盖在紫藤上的那层纸。开始页按同样比例变浓或变淡。">
        <SettingRow icon={Scroll} title="纸的浓淡" line={look.paper >= 90 ? '几乎是一张素纸' : look.paper <= 30 ? '紫藤清楚可见，读字可能分心' : '紫藤隐约透出'}
          control={<Strength label="纸的浓淡" value={look.paper} onChange={paper => look.set({ paper })} />} />
      </Group>
      <p className="px-3 text-xs text-subtle-foreground">系统开启「减少动态效果」时，光总是静止的。外观只保存在这台电脑上。</p>
    </div>
  );
}

function Group({ title, line, children }: { title: string; line: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="px-3 text-sm font-medium">{title}</h3>
      <p className="px-3 pb-1 text-xs text-subtle-foreground">{line}</p>
      <ul className="flex flex-col gap-0.5">{children}</ul>
    </section>
  );
}

/** A slider with its value beside it. Both strengths are CSS variables, so dragging never repaints the art. */
function Strength({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <div className="flex w-[220px] items-center gap-3">
      <Slider label={label} min={0} max={100} step={1} value={[value]} onValueChange={([next]) => onChange(next ?? value)} />
      <span className="w-9 shrink-0 text-right font-mono text-xs text-subtle-foreground tabular-nums">{value}%</span>
    </div>
  );
}

function TintPicker({ value, onChange }: { value: LightTint; onChange: (tint: LightTint) => void }) {
  return (
    <div role="radiogroup" aria-label="光色" className="flex items-center gap-2"
      onKeyDown={event => {
        const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        const next = lightTints[(lightTints.indexOf(value) + step + lightTints.length) % lightTints.length]!;
        onChange(next);
        event.currentTarget.querySelector<HTMLElement>(`[data-tint=${next}]`)?.focus();
      }}>
      {lightTints.map(tint => {
        const checked = tint === value;
        return (
          <button key={tint} type="button" role="radio" aria-checked={checked} aria-label={tintNames[tint].name} title={tintNames[tint].name} data-tint={tint}
            tabIndex={checked ? 0 : -1} onClick={() => onChange(tint)}
            className={cn('grid size-7 place-items-center rounded-full outline-none ring-offset-2 ring-offset-background transition-[box-shadow] duration-120 focus-visible:ring-2 focus-visible:ring-ring',
              checked ? 'ring-[1.5px] ring-foreground/70' : 'hover:ring-1 hover:ring-border')}>
            {/* Each swatch is a little light: a soft centre in the tint, fading to its own glint. */}
            <span className="size-5 rounded-full shadow-[inset_0_0_0_.5px_rgb(0_0_0/.08)]"
              style={{ background: `radial-gradient(circle at 35% 30%, color-mix(in oklab, var(--light-${tint}) 35%, white), var(--light-${tint}) 70%)` }} />
          </button>
        );
      })}
    </div>
  );
}

/** The conversation's backdrop in miniature, at the start page or under something to read. */
function Preview() {
  const [reading, setReading] = useState(false);
  return (
    <div className="relative h-[240px] overflow-hidden rounded-2xl bg-background shadow-(--shadow-tab)">
      <ConversationBackdrop quiet={reading} />
      <div aria-hidden="true" className="relative flex h-full flex-col items-center justify-center px-10">
        {reading ? (
          <div className="w-full max-w-[420px] space-y-2 text-[13px] leading-6 text-foreground">
            <p className="ml-auto w-fit rounded-xl bg-tint px-3 py-1 text-muted-foreground">帮我看看这段动画为什么会卡？</p>
            <p>卡顿来自每一帧都在重绘整块画布。把光改成只移动 transform，交给合成器去做，页面就不必重新布局，也不会重绘。</p>
            <p className="text-muted-foreground">改完以后，侧栏滑开时也能保持 60fps。</p>
          </div>
        ) : (
          <p className="font-serif text-2xl font-semibold tracking-[.02em]">今天，想让什么生长？</p>
        )}
      </div>
      <div role="radiogroup" aria-label="预览" className="absolute top-3 right-3 flex gap-0.5 rounded-lg bg-tab p-0.5 text-xs">
        {[{ label: '开始页', on: !reading }, { label: '阅读时', on: reading }].map(({ label, on }) => (
          <button key={label} type="button" role="radio" aria-checked={on} onClick={() => setReading(label === '阅读时')}
            className={cn('h-6 rounded-[6px] px-2.5 outline-none transition-[background-color,color,box-shadow] duration-120 focus-visible:ring-2 focus-visible:ring-ring',
              on ? 'bg-surface text-foreground shadow-(--shadow-tab)' : 'text-subtle-foreground hover:text-foreground')}>{label}</button>
        ))}
      </div>
    </div>
  );
}
