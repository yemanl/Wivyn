import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  defaultChannelPaths,
  parseRuntimeChannel,
  type RuntimeChannel,
} from '../runtime/channels.js';

export type CliPaths = {
  readonly channel: RuntimeChannel;
  readonly userHome: string;
  readonly home: string;
  readonly dataDirectory: string;
  readonly pidFile: string;
  readonly logDir: string;
  readonly logFile: string;
  readonly launchAgentLabel: string;
  readonly launchAgentPlist: string;
  readonly installDir: string;
  readonly installBinPath: string;
};

export type SafeConfigSummary = {
  readonly homeExists: boolean;
  readonly models: {
    readonly configured: boolean;
    readonly defaultModel: string | null;
    readonly gatewayName: string | null;
    readonly modelCount: number;
  };
  readonly mcp: {
    readonly configured: boolean;
    readonly serverNames: string[];
  };
  readonly web: {
    readonly configured: boolean;
    readonly provider: string | null;
  };
  readonly telegram: {
    readonly configured: boolean;
    readonly paired: boolean;
  };
  readonly hooksConfigured: boolean;
  readonly lspConfigured: boolean;
  readonly skills: {
    readonly homeCount: number;
    readonly globalAgentsCount: number;
  };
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
    logDir: join(home, 'logs'),
    logFile: join(home, 'logs', 'core.log'),
    launchAgentLabel,
    launchAgentPlist,
    installDir,
    installBinPath: join(installDir, 'wivyn'),
  };
}

async function readJsonSafe(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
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

/**
 * Summarizes `~/.wivyn` configuration structure for `wivyn status`.
 * Never reads or returns API keys, tokens, auth headers, webhook secrets, or credentials.
 */
export async function summarizeSafeConfig(paths: Pick<CliPaths, 'home' | 'userHome'>): Promise<SafeConfigSummary> {
  const [
    homeExists,
    modelsJson,
    mcpJson,
    webJson,
    telegramJson,
    hooksConfigured,
    lspConfigured,
    homeCount,
    globalAgentsCount,
  ] = await Promise.all([
    dirExists(paths.home),
    readJsonSafe(join(paths.home, 'models.json')),
    readJsonSafe(join(paths.home, 'mcp.json')),
    readJsonSafe(join(paths.home, 'web.json')),
    readJsonSafe(join(paths.home, 'telegram.json')),
    fileExists(join(paths.home, 'hooks.json')),
    fileExists(join(paths.home, 'lsp.json')),
    countSkillDirs(join(paths.home, 'skills')),
    countSkillDirs(join(paths.userHome, '.agents', 'skills')),
  ]);

  const gatewayObj =
    modelsJson?.gateway && typeof modelsJson.gateway === 'object' && !Array.isArray(modelsJson.gateway)
      ? (modelsJson.gateway as Record<string, unknown>)
      : null;
  const gatewayModels = Array.isArray(gatewayObj?.models) ? gatewayObj.models : [];
  const defaultModel =
    typeof modelsJson?.defaultModel === 'string' && modelsJson.defaultModel.trim()
      ? modelsJson.defaultModel.trim()
      : null;
  const gatewayName =
    typeof gatewayObj?.name === 'string' && gatewayObj.name.trim() ? gatewayObj.name.trim() : null;

  const mcpServersObj =
    mcpJson?.mcpServers && typeof mcpJson.mcpServers === 'object' && !Array.isArray(mcpJson.mcpServers)
      ? (mcpJson.mcpServers as Record<string, unknown>)
      : mcpJson;
  const serverNames = mcpServersObj
    ? Object.keys(mcpServersObj)
        .filter(k => k !== 'mcpServers')
        .sort()
    : [];

  const webProvider =
    typeof webJson?.provider === 'string' && webJson.provider.trim() ? webJson.provider.trim() : null;

  const telegramConfigured = Boolean(telegramJson && Object.keys(telegramJson).length > 0);
  const telegramPaired = Boolean(
    telegramJson &&
      (telegramJson.chatId !== undefined && telegramJson.chatId !== null && String(telegramJson.chatId).trim() !== ''
        ? true
        : telegramJson.paired === true),
  );

  return {
    homeExists,
    models: {
      configured: modelsJson !== null,
      defaultModel,
      gatewayName,
      modelCount: gatewayModels.length,
    },
    mcp: {
      configured: mcpJson !== null,
      serverNames,
    },
    web: {
      configured: webJson !== null,
      provider: webProvider,
    },
    telegram: {
      configured: telegramConfigured,
      paired: telegramPaired,
    },
    hooksConfigured,
    lspConfigured,
    skills: {
      homeCount,
      globalAgentsCount,
    },
  };
}
