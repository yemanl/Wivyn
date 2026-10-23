import type { Health } from '@wivyn/contracts';
import { useEffect, useRef } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { BridgeRead } from '@/lib/use-bridge-read';
import { AboutSection } from './AboutSection';
import { BackgroundSection } from './BackgroundSection';
import { McpSection } from './McpSection';
import { Dot } from './parts';
import { useSettingsView, type SettingsTab } from './settings-store';
import { replacedSkills } from './skill-changes';
import { SkillsSection } from './SkillsSection';
import { useBackground, useMcp, useSkills, useWeb } from './use-settings';
import { WebSection } from './WebSection';

type Props = { health: BridgeRead<Health>; writable: boolean };

const Count = ({ children, label }: { children: string; label: string }) => (
  <span className="text-[11px] font-normal tabular-nums text-subtle-foreground" aria-label={label}>{children}</span>
);

/** Settings: what Wivyn may use (Skills, MCP, Web), how it runs in the background, and what it runs on. */
export function SettingsPage({ health, writable }: Props) {
  const { tab, setTab, replaced, setReplaced } = useSettingsView();
  const [skills, reloadSkills, replaceSkills] = useSkills();
  const [mcp, reloadMcp, replaceMcp] = useMcp();
  const [web, reloadWeb, replaceWeb] = useWeb();
  const [background, reloadBackground] = useBackground();

  // Remember each Skill's identity, so a file that changes under the owner is called out.
  const seen = useRef(new Map<string, string>());
  useEffect(() => {
    if (skills.status !== 'ready') return;
    const found = replacedSkills(seen.current, skills.value.skills);
    if (found.size > 0) setReplaced(new Set([...replaced, ...found]));
  }, [skills]);

  const enabledSkills = skills.status === 'ready' ? skills.value.skills.filter(s => s.enabled).length : null;
  const servers = mcp.status === 'ready' ? mcp.value.servers : [];
  const connected = servers.filter(s => s.status === 'connected').length;
  const failing = servers.some(s => s.status === 'failed' || s.error === 'identity_changed');

  return (
    <Tabs value={tab} onValueChange={value => setTab(value as SettingsTab)} className="min-h-0 flex-1 gap-0">
      <header className="flex h-11 shrink-0 items-center gap-4 px-5">
        <h1 className="text-sm font-medium">设置</h1>
        <TabsList variant="line">
          <TabsTrigger value="skills">
            Skills{enabledSkills !== null && skills.status === 'ready' && skills.value.skills.length > 0 && (
              <Count label={`已启用 ${enabledSkills} 个`}>{`${enabledSkills}/${skills.value.skills.length}`}</Count>
            )}
          </TabsTrigger>
          <TabsTrigger value="mcp">
            MCP{failing ? <Dot tone="risk" /> : connected > 0 && <Count label={`${connected} 个已连接`}>{String(connected)}</Count>}
          </TabsTrigger>
          <TabsTrigger value="web">Web{web.status === 'ready' && web.value.enabled && <Dot tone="success" />}</TabsTrigger>
          <TabsTrigger value="background">后台运行</TabsTrigger>
          <TabsTrigger value="about">关于{health.status === 'ready' && health.value.agent !== 'ready' && <Dot tone="waiting" />}</TabsTrigger>
        </TabsList>
      </header>
      {/* Only the shown tab mounts, so a confirmation never waits unseen in another tab. */}
      <div data-scroller className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-5 pb-10">
          <TabsContent value="skills"><SkillsSection read={skills} reload={reloadSkills} replace={replaceSkills} writable={writable} /></TabsContent>
          <TabsContent value="mcp"><McpSection read={mcp} reload={reloadMcp} replace={replaceMcp} writable={writable} /></TabsContent>
          <TabsContent value="web"><WebSection read={web} reload={reloadWeb} replace={replaceWeb} writable={writable} /></TabsContent>
          <TabsContent value="background"><BackgroundSection read={background} reload={reloadBackground} writable={writable} /></TabsContent>
          <TabsContent value="about"><AboutSection health={health} /></TabsContent>
        </div>
      </div>
    </Tabs>
  );
}
