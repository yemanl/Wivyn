import { implement, trellis } from '@wivyn/accord';

/** The preview's `vines.json`. */
const switchedOff = new Set(['title']);

/** Two user Vines, one that failed to reload, and three built-in ones; any but tendril switches. */
export default implement(trellis, {
  async vines() {
    const none = { tools: [], sections: [], hooks: [], methods: [], requires: [], switchable: true };
    const state = (name: string) => ({ off: switchedOff.has(name), status: switchedOff.has(name) ? 'off' as const : 'loaded' as const });
    return [
      { name: 'pele', description: 'Mermaid 图表绘图指导与 diagram_check 语法预检', source: 'user' as const, ...none, ...state('pele'), tools: [{ name: 'diagram_check', effect: 'none' as const }], sections: ['pele'] },
      { name: 'web', description: '网页读取与搜索（web_fetch 开箱即用，web_search 读取 ~/.wivyn/web.json）', source: 'user' as const, ...none, ...state('web'), tools: [{ name: 'web_fetch', effect: 'none' as const }, { name: 'web_search', effect: 'none' as const }] },
      { name: 'notes', description: '', source: 'user' as const, ...none, off: false, status: 'failed' as const, error: '新版本没有加载成功，仍在运行上一版。', methods: [{ name: 'count', bare: true }] },
      { name: 'tendril', description: 'read、write、edit、bash', source: 'built-in' as const, ...none, off: false, status: 'loaded' as const, switchable: false, tools: [{ name: 'read', effect: 'none' as const }, { name: 'write', effect: 'files' as const }, { name: 'edit', effect: 'files' as const }, { name: 'bash', effect: 'unknown' as const }] },
      { name: 'mcp', description: '连接 MCP 服务器', source: 'built-in' as const, ...none, ...state('mcp') },
      { name: 'title', description: '用第一条消息给新对话命名', source: 'built-in' as const, ...none, ...state('title') },
    ];
  },
  async switch({ name, on }) {
    if (on) switchedOff.delete(name); else switchedOff.add(name);
    return null;
  },
});
