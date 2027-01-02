import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  defaultChannelPaths,
  parseRuntimeChannel,
  type RuntimeChannel,
} from '../runtime/channels.js';
import { resolveControlSocketPath } from '../runtime/control-socket.js';

export type CliPaths = {
  readonly channel: RuntimeChannel;
  readonly userHome: string;
  readonly home: string;
  readonly dataDirectory: string;
  readonly pidFile: string;
  readonly controlSocket: string;
  readonly logDir: string;
  readonly logFile: string;
  readonly launchAgentLabel: string;
  readonly launchAgentPlist: string;
  readonly installDir: string;
  readonly installBinPath: string;
};

export type ConfigFileIssue = {
  readonly file: string;
  readonly reason: string;
};

export type SafeConfigSummary = {
  readonly homeExists: boolean;
  readonly models: {
    readonly configured: boolean;
    readonly invalid: boolean;
    readonly defaultModel: string | null;
    readonly gatewayName: string | null;
    readonly modelCount: number;
  };
  readonly mcp: {
    readonly configured: boolean;
    readonly invalid: boolean;
    readonly serverNames: string[];
  };
  readonly web: {
    readonly configured: boolean;
    readonly invalid: boolean;
    readonly provider: string | null;
  };
  readonly telegram: {
    readonly configured: boolean;
    readonly invalid: boolean;
    readonly enabled: boolean;
    readonly paired: boolean;
    readonly pairedCount: number;
  };
  readonly feishu: {
    readonly configured: boolean;
    readonly invalid: boolean;
    readonly enabled: boolean;
    readonly domain: string | null;
    readonly ownerCount: number;
    readonly allowedGroupCount: number;
    readonly proactive: boolean;
  };
  readonly hooksConfigured: boolean;
  readonly lspConfigured: boolean;
  readonly skills: {
    readonly homeCount: number;
    readonly globalAgentsCount: number;
  };
  readonly issues: readonly ConfigFileIssue[];
};

export function resolveCliPaths(env: NodeJS.ProcessEnv = process.env): CliPaths {
  const userHome = resolve(env.HOME?.trim() || homedir());
  const channel = parseRuntimeChannel(env.WIVYN_CHANNEL) ?? 'stable';

  let home = env.WIVYN_HOME?.trim();
  let dataDirectory = env.WIVYN_DATA_DIRECTORY?.trim();
  if (channel === 'uitest') {
    home = home ? resolve(home) : join(userHome, '.wivyn-uitest');
    dataDirectory = dataDirectory ? resolve(dataDirectory) : join(userHome, '.wivyn-uitest-data');
  } else {
    const defaults = defaultChannelPaths(channel, { userHome });
    home = home ? resolve(home) : defaults.home;
    dataDirectory = dataDirectory ? resolve(dataDirectory) : defaults.dataDirectory;
  }

  const defaultLabel = channel === 'stable' ? 'com.wivyn.core' : `com.wivyn.core.${channel}`;
  const launchAgentLabel = env.WIVYN_LAUNCHAGENT_LABEL?.trim() || defaultLabel;
  const launchAgentPlist = env.WIVYN_LAUNCHAGENT_PLIST?.trim()
    ? resolve(env.WIVYN_LAUNCHAGENT_PLIST.trim())
    : join(userHome, 'Library', 'LaunchAgents', `${launchAgentLabel}.plist`);
  const installDir = env.WIVYN_BIN_DIR?.trim()
    ? resolve(env.WIVYN_BIN_DIR.trim())
    : join(userHome, '.local', 'bin');

  return {
    channel,
    userHome,
    home,
    dataDirectory,
    pidFile: join(home, 'core.pid'),
    controlSocket: resolveControlSocketPath(home, env),
    logDir: join(home, 'logs'),
    logFile: join(home, 'logs', 'core.log'),
    launchAgentLabel,
    launchAgentPlist,
    installDir,
    installBinPath: join(installDir, 'wivyn'),
  };
}

type JsonReadOutcome =
  | { readonly state: 'missing' }
  | { readonly state: 'ok'; readonly data: Record<string, unknown> }
  | { readonly state: 'invalid'; readonly file: string; readonly reason: string };

async function readJsonOutcome(filePath: string, fileName: string): Promise<JsonReadOutcome> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { state: 'missing' };
    }
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'read error';
    return { state: 'invalid', file: fileName, reason: `unreadable (${code})` };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { state: 'invalid', file: fileName, reason: 'expected a JSON object' };
    }
    return { state: 'ok', data: parsed as Record<string, unknown> };
  } catch {
    return { state: 'invalid', file: fileName, reason: 'invalid JSON syntax' };
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  return stat(filePath)
    .then(info => info.isFile())
    .catch(() => false);
}

async function dirExists(dirPath: string): Promise<boolean> {
  return stat(dirPath)
    .then(info => info.isDirectory())
    .catch(() => false);
}

async function countSkillDirs(skillsDir: string): Promise<number> {
  const entries = await readdir(skillsDir, { withFileTypes: true }).catch(() => []);
  let count = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (await fileExists(join(skillsDir, entry.name, 'SKILL.md'))) count++;
  }
  return count;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function countNonEmptyStrings(value: unknown): number {
  if (!Array.isArray(value)) return 0;
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) seen.add(item.trim());
  }
  return seen.size;
}

/**
 * Summarizes `~/.wivyn` configuration structure for `wivyn status`.
 * Reads `config.json` (models), `channels.json` (Telegram & Feishu), `mcp.json`, `web.json`,
 * `hooks.json`, `lsp.json`, and skills directories.
 * Never reads or returns API keys, app secrets, bot tokens, auth headers, or credentials.
 */
export async function summarizeSafeConfig(paths: Pick<CliPaths, 'home' | 'userHome'>): Promise<SafeConfigSummary> {
  const [
    homeExists,
    configRes,
    legacyModelsRes,
    channelsRes,
    legacyTelegramRes,
    mcpRes,
    webRes,
    hooksRes,
    lspRes,
    homeCount,
    globalAgentsCount,
  ] = await Promise.all([
    dirExists(paths.home),
    readJsonOutcome(join(paths.home, 'config.json'), 'config.json'),
    readJsonOutcome(join(paths.home, 'models.json'), 'models.json'),
    readJsonOutcome(join(paths.home, 'channels.json'), 'channels.json'),
    readJsonOutcome(join(paths.home, 'telegram.json'), 'telegram.json'),
    readJsonOutcome(join(paths.home, 'mcp.json'), 'mcp.json'),
    readJsonOutcome(join(paths.home, 'web.json'), 'web.json'),
    readJsonOutcome(join(paths.home, 'hooks.json'), 'hooks.json'),
    readJsonOutcome(join(paths.home, 'lsp.json'), 'lsp.json'),
    countSkillDirs(join(paths.home, 'skills')),
    countSkillDirs(join(paths.userHome, '.agents', 'skills')),
  ]);

  const issues: ConfigFileIssue[] = [];
  for (const res of [configRes, channelsRes, mcpRes, webRes, hooksRes, lspRes]) {
    if (res.state === 'invalid') {
      issues.push({ file: res.file, reason: res.reason });
    }
  }

  // Models live in `~/.wivyn/config.json` (with fallback to legacy `models.json` if absent).
  const modelsSource = configRes.state !== 'missing' ? configRes : legacyModelsRes;
  if (configRes.state === 'missing' && legacyModelsRes.state === 'invalid') {
    issues.push({ file: legacyModelsRes.file, reason: legacyModelsRes.reason });
  }
  const modelsJson = modelsSource.state === 'ok' ? modelsSource.data : null;
  const gatewayObj = asRecord(modelsJson?.gateway);
  const gatewayModels = Array.isArray(gatewayObj?.models) ? gatewayObj.models : [];
  const defaultModel =
    typeof modelsJson?.defaultModel === 'string' && modelsJson.defaultModel.trim()
      ? modelsJson.defaultModel.trim()
      : null;
  const gatewayName =
    typeof gatewayObj?.name === 'string' && gatewayObj.name.trim() ? gatewayObj.name.trim() : null;
  const modelsConfigured = Boolean(
    modelsJson && (gatewayObj !== null || defaultModel !== null || gatewayModels.length > 0),
  );

  // MCP servers (`mcp.json`)
  const mcpJson = mcpRes.state === 'ok' ? mcpRes.data : null;
  const mcpServersObj = asRecord(mcpJson?.mcpServers) ?? mcpJson;
  const serverNames = mcpServersObj
    ? Object.keys(mcpServersObj)
        .filter(k => k !== 'mcpServers')
        .sort()
    : [];

  // Web (`web.json`)
  const webJson = webRes.state === 'ok' ? webRes.data : null;
  const webProvider =
    typeof webJson?.provider === 'string' && webJson.provider.trim() ? webJson.provider.trim() : null;

  // Channels (`channels.json` -> `telegram` & `feishu`; fallback to legacy `telegram.json`)
  const channelsInvalid = channelsRes.state === 'invalid';
  const channelsJson = channelsRes.state === 'ok' ? channelsRes.data : null;
  const tgFromChannels =
    asRecord(channelsJson?.telegram) ??
    (channelsJson && !('feishu' in channelsJson) && ('botToken' in channelsJson || 'allowedChatIds' in channelsJson)
      ? channelsJson
      : null);
  const tgLegacy = legacyTelegramRes.state === 'ok' ? legacyTelegramRes.data : null;
  const tgObj = tgFromChannels ?? tgLegacy;
  const tgAllowedCount = countNonEmptyStrings(tgObj?.allowedChatIds);
  const tgHasLegacyChatId =
    tgObj?.chatId !== undefined && tgObj?.chatId !== null && String(tgObj.chatId).trim() !== '';
  const tgPairedCount = tgAllowedCount > 0 ? tgAllowedCount : tgHasLegacyChatId ? 1 : 0;
  const tgPaired = tgPairedCount > 0 || tgObj?.paired === true;
  const tgConfigured = Boolean(
    tgObj &&
      (Boolean(typeof tgObj.botToken === 'string' && tgObj.botToken.trim()) ||
        tgObj.enabled === true ||
        tgPairedCount > 0),
  );
  const tgEnabled = tgObj?.enabled === true;

  const feishuObj = asRecord(channelsJson?.feishu);
  const feishuOwnerOpenCount = countNonEmptyStrings(feishuObj?.ownerOpenIds);
  const feishuOwnerChatCount = countNonEmptyStrings(feishuObj?.ownerChatIds);
  const feishuOwnerCount = Math.max(feishuOwnerOpenCount, feishuOwnerChatCount);
  const feishuAllowedGroupCount = countNonEmptyStrings(feishuObj?.allowedGroupChatIds);
  const feishuHasCreds = Boolean(
    (typeof feishuObj?.appId === 'string' && feishuObj.appId.trim()) ||
      (typeof feishuObj?.appSecret === 'string' && feishuObj.appSecret.trim()),
  );
  const feishuConfigured = Boolean(
    feishuObj && (feishuHasCreds || feishuObj.enabled === true || feishuOwnerCount > 0),
  );
  const feishuEnabled = feishuObj?.enabled === true;
  const feishuDomain =
    typeof feishuObj?.domain === 'string' && feishuObj.domain.trim() ? feishuObj.domain.trim() : null;
  const feishuProactive = feishuObj?.proactive === true;

  return {
    homeExists,
    models: {
      configured: modelsConfigured,
      invalid: modelsSource.state === 'invalid',
      defaultModel,
      gatewayName,
      modelCount: gatewayModels.length,
    },
    mcp: {
      configured: mcpJson !== null,
      invalid: mcpRes.state === 'invalid',
      serverNames,
    },
    web: {
      configured: webJson !== null,
      invalid: webRes.state === 'invalid',
      provider: webProvider,
    },
    telegram: {
      configured: tgConfigured,
      invalid: channelsInvalid || (tgFromChannels === null && legacyTelegramRes.state === 'invalid'),
      enabled: tgEnabled,
      paired: tgPaired,
      pairedCount: tgPairedCount,
    },
    feishu: {
      configured: feishuConfigured,
      invalid: channelsInvalid,
      enabled: feishuEnabled,
      domain: feishuDomain,
      ownerCount: feishuOwnerCount,
      allowedGroupCount: feishuAllowedGroupCount,
      proactive: feishuProactive,
    },
    hooksConfigured: hooksRes.state === 'ok',
    lspConfigured: lspRes.state === 'ok',
    skills: {
      homeCount,
      globalAgentsCount,
    },
    issues,
  };
}
