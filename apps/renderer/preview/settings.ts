// Development-only settings world for the preview: Skills, MCP, Web and the background switches.
// Every value is parsed by its contract and all text is synthetic. Writes change the world like the Engine would.
import {
  DesktopPlatformSchema, McpSnapshotSchema, ResidentSettingsSchema, SkillDiscoverySchema, SkillInstructionsSchema,
  type DesktopBridge, type DesktopPlatform, type McpSnapshot, type SkillDiscovery,
} from '@wivyn/contracts';

const hash = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
const fail = (code: string) => Promise.reject(new Error(code));

const instructions = `# 每日摘要

每天早上读取昨天的对话和 Inbox，写一段不超过 200 字的摘要。

## 步骤
1. 列出昨天完成的任务和未完成的任务。
2. 标出需要 owner 决定的事项，放在最前面。
3. 不要编造没有发生的事。

## 不要
- 不要发送任何消息。
- 不要修改文件。`;

/** ?settings=empty has nothing configured; ?settings=lose drops the next write reply after applying it. */
export function settingsPreview(params: URLSearchParams) {
  const scenario = params.get('settings');
  let loseNext = scenario === 'lose';
  const empty = scenario === 'empty';
  const reply = <T>(value: T) => {
    if (!loseNext) return Promise.resolve(structuredClone(value));
    loseNext = false;
    return fail('runtime_unavailable');
  };

  const skill = (name: string, description: string, enabled: boolean) => ({ id: hash(), name, description, path: `${name}/SKILL.md`, enabled });
  let skills: SkillDiscovery = SkillDiscoverySchema.parse(empty ? { schemaVersion: 1, skills: [], errors: [], truncated: false } : {
    schemaVersion: 1, truncated: false,
    skills: [
      skill('daily-summary', '每天早上把昨天的对话和 Inbox 汇成一段摘要，需要你决定的事放在最前面。', true),
      skill('reading-notes', '把阅读笔记整理成卡片：原文摘录、你的批注和下一步要读的书。', true),
      skill('code-review', '按仓库的 AGENTS.md 审查改动，只指出会出错的地方。', false),
      skill('travel-planner', '根据日期、预算和偏好排行程，每天不超过三个地点。', false),
    ],
    errors: [{ code: 'invalid_metadata', entry: 4 }, { code: 'duplicate_skill', entry: 5 }],
  });
  // ?settings=replaced: after the first read, a Skill the owner had turned on changes on disk.
  let reads = 0;

  const tool = (name: string, description: string, enabled: boolean, inputSchema: Record<string, unknown>) => ({ name, identity: hash(), description, inputSchema, enabled });
  let mcp: McpSnapshot = McpSnapshotSchema.parse({ servers: empty ? [] : [
    { id: 'filesystem', identity: hash(), label: '本地文件', enabled: true, status: 'connected', error: null, tools: [
      tool('read_file', '读取允许目录下的一个文本文件，返回 UTF-8 内容。', true, {
        type: 'object', required: ['path'],
        properties: { path: { type: 'string', description: '相对于允许目录的路径' }, maxBytes: { type: 'integer', description: '最多读取的字节数，默认 65536' } },
      }),
      tool('search_files', '按文件名或内容搜索，最多返回 50 个结果。', false, {
        type: 'object', required: ['query'],
        properties: { query: { type: 'string' }, mode: { enum: ['name', 'content'], description: '按文件名还是内容' }, globs: { type: 'array', items: { type: 'string' } } },
      }),
      tool('list_directory', '', false, { type: 'object', properties: {} }),
    ] },
    { id: 'calendar', identity: hash(), label: '日历', enabled: true, status: 'failed', error: 'timeout', tools: [] },
    { id: 'notes-index', identity: hash(), label: '笔记索引', enabled: false, status: 'disabled', error: null, tools: [] },
  ] });
  const server = (id: string) => mcp.servers.find(s => s.id === id);
  const save = (next: McpSnapshot) => { mcp = McpSnapshotSchema.parse(next); return reply(mcp); };
  const withServer = (id: string, identity: string, change: (s: McpSnapshot['servers'][number]) => McpSnapshot['servers'][number]) => {
    const current = server(id);
    if (!current) return fail('invalid_request');
    if (current.identity !== identity) return fail('identity_changed');
    return save({ servers: mcp.servers.map(s => s.id === id ? change(s) : s) });
  };

  let web = { enabled: false, provider: empty ? null : 'brave', restartRequired: empty };
  let resident = ResidentSettingsSchema.parse({ enabled: !empty, notifications: false });
  const platform = (): DesktopPlatform => DesktopPlatformSchema.parse({
    resident: resident.enabled ? 'tray' : 'disabled', notification: resident.notifications ? 'permission_denied' : 'disabled', navigation: null,
  });

  const capabilities: Pick<DesktopBridge['capabilities'], 'skills' | 'setSkill' | 'readSkill'> = {
    skills: async () => {
      reads += 1;
      if (scenario === 'replaced' && reads === 2) {
        skills = { ...skills, skills: skills.skills.map(s => s.name === 'reading-notes' ? { ...s, id: hash(), enabled: false } : s) };
      }
      return structuredClone(skills);
    },
    setSkill: async (id, enabled) => {
      if (!skills.skills.some(s => s.id === id)) return fail('capability_unavailable');
      skills = { ...skills, skills: skills.skills.map(s => s.id === id ? { ...s, enabled } : s) };
      return reply(skills);
    },
    readSkill: async id => {
      const found = skills.skills.find(s => s.id === id && s.enabled);
      if (!found) return fail('skill_unavailable');
      await new Promise(resolve => setTimeout(resolve, 300));
      return SkillInstructionsSchema.parse({ schemaVersion: 1, untrusted: true, skill: found, instructions: found.name === 'daily-summary' ? instructions : `# ${found.name}\n\n${found.description}` });
    },
  };

  const execution: Pick<DesktopBridge['execution'], 'webStatus' | 'setWeb' | 'revokeWeb' | 'mcp'> = {
    webStatus: async () => ({ ...web }),
    setWeb: async enabled => {
      if (enabled && web.restartRequired) return fail('web_configuration_required');
      web = { ...web, enabled };
      return reply(web);
    },
    revokeWeb: async () => { web = { ...web, enabled: false }; return reply(web); },
    mcp: {
      snapshot: async () => structuredClone(mcp),
      setServer: async ({ serverId, identity, enabled }) => withServer(serverId, identity, s => ({
        ...s, enabled, error: null, status: enabled ? 'disconnected' : 'disabled', tools: enabled ? s.tools : s.tools.map(t => ({ ...t, enabled: false })),
      })),
      setTool: async ({ serverId, identity, toolIdentity, enabled }) => withServer(serverId, identity, s => ({
        ...s, tools: s.tools.map(t => t.identity === toolIdentity ? { ...t, enabled } : t),
      })),
      connect: async ({ serverId, identity }) => {
        await new Promise(resolve => setTimeout(resolve, 900));
        return withServer(serverId, identity, s => ({ ...s, status: 'connected', error: null, tools: s.tools.length ? s.tools : [
          tool('list_events', '列出一段时间内的日程。', false, { type: 'object', required: ['from', 'to'], properties: { from: { type: 'string', description: 'ISO 日期' }, to: { type: 'string' } } }),
        ] }));
      },
      disconnect: async ({ serverId, identity }) => withServer(serverId, identity, s => ({ ...s, status: 'disconnected' })),
    },
  };

  const proactive: Pick<DesktopBridge['proactive'], 'resident' | 'setResident'> = {
    resident: async () => ({ ...resident }),
    setResident: async input => { resident = ResidentSettingsSchema.parse(input); return reply(resident); },
  };

  return { capabilities, execution, proactive, desktopStatus: async () => platform() };
}
