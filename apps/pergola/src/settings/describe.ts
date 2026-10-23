import type { AgentReadiness, DesktopPlatform, McpErrorCode, SkillErrorCode } from '@wivyn/accord';

export type Tone = 'success' | 'waiting' | 'risk' | 'quiet' | 'live';

export const skillError: Record<SkillErrorCode, string> = {
  invalid_request: '请求无效', invalid_metadata: '元数据无效', unsupported_metadata: '含不支持的字段', duplicate_skill: '重名',
  path_denied: '路径不允许', root_changed: '目录已变化', skill_changed: '读取时文件变了', skill_unavailable: '读不到',
  skill_disabled: '未启用', limit_exceeded: '超出大小限制', not_utf8_text: '不是 UTF-8 文本', settings_unavailable: '设置存储不可用', cancelled: '已取消',
};

export const mcpStatus = {
  connected: { label: '已连接', tone: 'success' },
  disconnected: { label: '未连接', tone: 'waiting' },
  failed: { label: '连接失败', tone: 'risk' },
  disabled: { label: '未信任', tone: 'quiet' },
} as const satisfies Record<string, { label: string; tone: Tone }>;

export const mcpError: Record<McpErrorCode, string> = {
  disabled: '尚未信任这个服务器',
  identity_changed: '程序或工具变了，需要重新确认',
  tool_denied: '这个工具还没有授权',
  invalid_arguments: '参数不符合 schema',
  unsupported_schema: 'schema 超出安全策略支持的范围',
  limit_exceeded: '超出资源限制',
  unavailable: '进程退出或回复无效',
  timeout: '超时，进程已停止；调用可能已执行',
  cancelled: '已取消；调用可能已执行',
  busy: '另一个 MCP 操作正在进行',
  settings_unavailable: '设置存储不可用，请重启 Heartwood',
  invalid_request: '配置被拒绝，检查可执行文件和参数',
};

export const agentReadiness: Record<AgentReadiness, { label: string; tone: Tone }> = {
  ready: { label: '就绪', tone: 'success' },
  not_configured: { label: '未配置', tone: 'waiting' },
  misconfigured: { label: '配置有误', tone: 'risk' },
  unavailable: { label: '不可用', tone: 'risk' },
};

export const residentState: Record<DesktopPlatform['resident'], { label: string; tone: Tone }> = {
  tray: { label: '托盘常驻中，关窗后继续运行', tone: 'success' },
  disabled: { label: '关窗即退出', tone: 'quiet' },
  unavailable: { label: '这个系统没有可用的托盘', tone: 'risk' },
};

export const notificationState: Record<DesktopPlatform['notification'], { label: string; tone: Tone }> = {
  available: { label: '任务有更新时提醒', tone: 'success' },
  disabled: { label: '不提醒', tone: 'quiet' },
  unsupported: { label: '这个系统不支持通知', tone: 'risk' },
  permission_denied: { label: '系统未允许通知，请到系统设置里打开', tone: 'risk' },
  failed: { label: '上一条通知没能送达', tone: 'risk' },
  target_unavailable: { label: '通知指向的内容已不可用', tone: 'waiting' },
};

/** "2.3k 字": instruction length at a glance. */
export const charCount = (text: string) => {
  const n = Array.from(text).length;
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k 字` : `${n} 字`;
};
