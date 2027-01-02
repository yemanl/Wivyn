import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FeishuStatus, PairingSession } from '@wivyn/protocol';
import { atomicWriteFile } from '../runtime/atomic-file.js';
import { redactTierAText } from '../runtime/codemode-evidence.js';
import { callControlSocket, ControlSocketError } from '../runtime/control-socket.js';
import type { CliPaths } from './paths.js';
import { isRecordAlive, readActiveLockOwner, readPidRecord, type ProcessControl } from './pid.js';
import type { TerminalUi } from './ui.js';

const MAX_FEISHU_GROUPS = 50;

export type FeishuCommand =
  | { readonly action: 'pair'; readonly json: boolean }
  | { readonly action: 'status'; readonly json: boolean }
  | { readonly action: 'allow-group'; readonly chatId: string; readonly json: boolean }
  | { readonly action: 'remove-group'; readonly chatId: string; readonly json: boolean };

export type CoreIpcCaller = <T = unknown>(request: {
  readonly module: string;
  readonly method: string;
  readonly input?: unknown;
  readonly timeoutMs?: number | undefined;
}) => Promise<T>;

export type FeishuCliContext = {
  readonly paths: CliPaths;
  readonly ui: TerminalUi;
  readonly short: (filePath: string) => string;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly processControl?: Partial<ProcessControl> | undefined;
  readonly callCore?: CoreIpcCaller | undefined;
};

type FeishuStatusView = {
  readonly source: 'live' | 'offline';
  readonly configured: boolean;
  readonly enabled: boolean;
  readonly connected: boolean;
  readonly domain: 'feishu' | 'lark';
  readonly paired: boolean;
  readonly ownerCount: number;
  readonly ownerOpenIds: string[];
  readonly ownerChatIds: string[];
  readonly allowedGroupChatIds: string[];
  readonly proactive: boolean;
  readonly lastError: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function uniqueStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim() && !seen.has(item.trim())) {
      seen.add(item.trim());
      out.push(item.trim());
    }
  }
  return out;
}

type ChannelsFileLoad =
  | { readonly state: 'missing' }
  | { readonly state: 'ok'; readonly root: Record<string, unknown> }
  | { readonly state: 'error'; readonly reason: string };

async function loadChannelsJson(filePath: string): Promise<ChannelsFileLoad> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'missing' };
    const code = (error as NodeJS.ErrnoException).code ?? 'read error';
    return { state: 'error', reason: `unreadable (${code})` };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    const obj = asRecord(parsed);
    if (!obj) return { state: 'error', reason: 'expected a JSON object' };
    return { state: 'ok', root: obj };
  } catch {
    return { state: 'error', reason: 'invalid JSON syntax' };
  }
}

function offlineFeishuStatusFromRoot(root: Record<string, unknown> | null): FeishuStatusView {
  const feishu = asRecord(root?.feishu);
  const appId = typeof feishu?.appId === 'string' && feishu.appId.trim().length > 0;
  const appSecret = typeof feishu?.appSecret === 'string' && feishu.appSecret.trim().length > 0;
  const ownerOpenIds = uniqueStringList(feishu?.ownerOpenIds);
  const ownerChatIds = uniqueStringList(feishu?.ownerChatIds);
  const allowedGroupChatIds = uniqueStringList(feishu?.allowedGroupChatIds);
  const ownerCount = Math.max(ownerOpenIds.length, ownerChatIds.length);
  return {
    source: 'offline',
    configured: appId && appSecret,
    enabled: feishu?.enabled === true,
    connected: false,
    domain: feishu?.domain === 'lark' ? 'lark' : 'feishu',
    paired: ownerCount > 0,
    ownerCount,
    ownerOpenIds,
    ownerChatIds,
    allowedGroupChatIds,
    proactive: feishu?.proactive === true,
    lastError: null,
  };
}

function liveFeishuStatusToView(live: FeishuStatus): FeishuStatusView {
  const ownerCount = Math.max(live.ownerOpenIds.length, live.ownerChatIds.length);
  return {
    source: 'live',
    configured: live.configured,
    enabled: live.enabled,
    connected: live.connected,
    domain: live.domain,
    paired: ownerCount > 0,
    ownerCount,
    ownerOpenIds: [...live.ownerOpenIds],
    ownerChatIds: [...live.ownerChatIds],
    allowedGroupChatIds: [...live.allowedGroupChatIds],
    proactive: live.proactive,
    lastError: live.lastError ? redactTierAText(live.lastError) : null,
  };
}

async function detectRunningCorePid(ctx: FeishuCliContext): Promise<number | null> {
  const pidRec = await readPidRecord(ctx.paths.pidFile);
  if (pidRec && (await isRecordAlive(pidRec, ctx.processControl))) {
    return pidRec.pid;
  }
  const lockOwner =
    (await readActiveLockOwner(ctx.paths.home, 'home.lock', ctx.processControl)) ??
    (await readActiveLockOwner(ctx.paths.dataDirectory, 'engine.lock', ctx.processControl));
  return lockOwner?.owner.pid ?? null;
}

function renderIpcError(ctx: FeishuCliContext, action: string, error: unknown): number {
  const channelsPath = ctx.short(join(ctx.paths.home, 'channels.json'));
  if (error instanceof ControlSocketError) {
    if (error.kind === 'module_error') {
      if (error.code === 'feishu_not_configured') {
        ctx.stderr(
          `${ctx.ui.errorBlock('Feishu channel is not enabled or configured', {
            reason: `set appId, appSecret, and enabled: true in ${channelsPath}`,
            nextStep: { label: 'Inspect config:', command: 'wivyn feishu status' },
          })}\n`,
        );
        return 1;
      }
      if (error.code === 'unknown_module') {
        ctx.stderr(
          `${ctx.ui.errorBlock('Channels module is not loaded in Wivyn Core', {
            reason: 'module "channels" is unavailable in this Core instance',
            nextStep: { label: 'Check status:', command: 'wivyn status' },
          })}\n`,
        );
        return 1;
      }
      ctx.stderr(
        `${ctx.ui.errorBlock(`Feishu ${action} failed`, {
          reason: `Core returned "${error.code ?? 'unknown_error'}"`,
          nextStep: { label: 'Inspect logs:', command: 'wivyn logs' },
        })}\n`,
      );
      return 1;
    }
    if (error.kind === 'permission_denied') {
      ctx.stderr(
        `${ctx.ui.errorBlock('Cannot access Wivyn Core control socket', {
          reason: `${ctx.short(ctx.paths.controlSocket)} permission denied`,
          nextStep: { label: 'Check socket:', command: `ls -la "${ctx.paths.controlSocket}"` },
        })}\n`,
      );
      return 1;
    }
    ctx.stderr(
      `${ctx.ui.errorBlock(`Feishu ${action} failed`, {
        reason: redactTierAText(error.message),
        nextStep: { label: 'Check status:', command: 'wivyn status' },
      })}\n`,
    );
    return 1;
  }

  const raw = error instanceof Error ? error.message : String(error);
  const firstLine = redactTierAText(raw.split(/\r?\n/, 1)[0]?.trim() || 'unexpected error');
  ctx.stderr(
    `${ctx.ui.errorBlock(`Feishu ${action} failed`, {
      reason: firstLine,
      nextStep: { label: 'Check status:', command: 'wivyn status' },
    })}\n`,
  );
  return 1;
}

export async function runFeishuCommand(command: FeishuCommand, ctx: FeishuCliContext): Promise<number> {
  const callCore: CoreIpcCaller =
    ctx.callCore ?? (req => callControlSocket(ctx.paths.controlSocket, req));

  if (command.action === 'pair' || command.action === 'status') {
    return command.action === 'pair'
      ? await handlePair(command.json, ctx, callCore)
      : await handleStatus(command.json, ctx, callCore);
  }
  return await handleGroupMutation(command.action, command.chatId, command.json, ctx, callCore);
}

async function handlePair(asJson: boolean, ctx: FeishuCliContext, callCore: CoreIpcCaller): Promise<number> {
  let session: PairingSession;
  try {
    session = await callCore<PairingSession>({
      module: 'channels',
      method: 'startFeishuPairing',
      input: {},
    });
  } catch (error) {
    if (error instanceof ControlSocketError && error.kind === 'unavailable') {
      const runningPid = await detectRunningCorePid(ctx);
      if (runningPid !== null) {
        ctx.stderr(
          `${ctx.ui.errorBlock('Wivyn Core control socket is unavailable', {
            reason: `Core is running (pid ${runningPid}), but ${ctx.short(ctx.paths.controlSocket)} is missing`,
            nextStep: { label: 'Restart Core:', command: 'wivyn restart' },
          })}\n`,
        );
        return 1;
      }
      ctx.stderr(
        `${ctx.ui.errorBlock('Wivyn Core is not running', {
          reason: 'Feishu pairing requires a running Core daemon to receive /pair messages',
          nextStep: { label: 'Start Core:', command: 'wivyn start' },
        })}\n`,
      );
      return 1;
    }
    return renderIpcError(ctx, 'pair', error);
  }

  const expiresMs = Date.parse(session.expiresAt);
  const ttlMinutes = Number.isFinite(expiresMs)
    ? Math.max(1, Math.round((expiresMs - Date.now()) / 60_000))
    : 10;
  const dmCommand = `/pair ${session.code}`;

  if (asJson) {
    ctx.stdout(
      `${JSON.stringify(
        {
          code: session.code,
          expiresAt: session.expiresAt,
          ttlMinutes,
          command: dmCommand,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  ctx.stdout(
    [
      ctx.ui.header('wivyn feishu', 'pair'),
      '',
      `  ${ctx.ui.dot('running')} ${ctx.ui.ok('Pairing session ready', true)}  ${ctx.ui.muted(`valid for ${ttlMinutes}m`)}`,
      '',
      ...ctx.ui.keyValues(
        [
          ['Code', ctx.ui.wisteria(session.code, true)],
          ['Expires', `${session.expiresAt} ${ctx.ui.muted(`(${ttlMinutes}m)`)}`],
          ['Send DM', ctx.ui.wisteria(dmCommand, true)],
        ],
        '    ',
        9,
      ),
      '',
      ctx.ui.hint('Check status:', 'wivyn feishu status'),
      '',
    ].join('\n'),
  );
  return 0;
}

async function handleStatus(asJson: boolean, ctx: FeishuCliContext, callCore: CoreIpcCaller): Promise<number> {
  const channelsPath = join(ctx.paths.home, 'channels.json');
  let view: FeishuStatusView;

  try {
    const live = await callCore<FeishuStatus>({
      module: 'channels',
      method: 'feishuStatus',
      input: {},
    });
    view = liveFeishuStatusToView(live);
  } catch (error) {
    if (!(error instanceof ControlSocketError && error.kind === 'unavailable')) {
      return renderIpcError(ctx, 'status', error);
    }
    const loaded = await loadChannelsJson(channelsPath);
    if (loaded.state === 'error') {
      ctx.stderr(
        `${ctx.ui.errorBlock('Cannot read Feishu configuration', {
          reason: `channels.json: ${loaded.reason}`,
          nextStep: { label: 'Fix config:', command: ctx.short(channelsPath) },
        })}\n`,
      );
      return 1;
    }
    view = offlineFeishuStatusFromRoot(loaded.state === 'ok' ? loaded.root : null);
  }

  if (asJson) {
    ctx.stdout(`${JSON.stringify(view, null, 2)}\n`);
    return 0;
  }

  const { ui } = ctx;
  const stateLine =
    view.source === 'offline'
      ? `${ui.dot('stopped')} ${ui.muted('Core offline')}  ${ui.muted(
          view.configured
            ? view.enabled
              ? '(enabled in channels.json)'
              : '(disabled in channels.json)'
            : '(not configured)',
        )}`
      : view.connected
        ? `${ui.dot('running')} ${ui.ok('Connected', true)}  ${ui.muted(view.domain)}`
        : view.enabled && view.configured
          ? `${ui.dot('warn')} ${ui.warn('Enabled (disconnected)', true)}  ${ui.muted(view.domain)}`
          : view.configured
            ? `${ui.dot('stopped')} ${ui.muted('Disabled')}  ${ui.muted(view.domain)}`
            : `${ui.dot('stopped')} ${ui.muted('Not configured')}`;

  const pairingText = view.paired
    ? `${ui.ok('paired')} · ${view.ownerCount} owner${view.ownerCount === 1 ? '' : 's'}`
    : ui.muted('unpaired');

  const groupsText =
    view.allowedGroupChatIds.length > 0
      ? `${view.allowedGroupChatIds.length} (${view.allowedGroupChatIds.join(', ')})`
      : ui.muted('none');

  const rows: Array<readonly [string, string]> = [
    ['Source', view.source === 'live' ? 'live (Core daemon)' : `offline (${ctx.short(channelsPath)})`],
    ['Configured', view.configured ? 'yes' : ui.muted('no')],
    ['Enabled', view.enabled ? ui.ok('yes') : ui.muted('no')],
    ['Domain', view.domain],
    ['Pairing', pairingText],
    ['Groups', groupsText],
    ['Proactive', view.proactive ? 'on' : ui.muted('off')],
  ];
  if (view.lastError) {
    rows.push(['Last error', ui.error(view.lastError)]);
  }

  const lines = [
    ui.header('wivyn feishu', 'status'),
    '',
    `  ${stateLine}`,
    '',
    ...ui.keyValues(rows, '    ', 11),
  ];

  if (view.source === 'offline') {
    lines.push('', ui.hint('Start Core:', 'wivyn start'));
  } else if (view.enabled && view.configured && !view.paired) {
    lines.push('', ui.hint('Pair owner:', 'wivyn feishu pair'));
  } else if (!view.configured) {
    lines.push('', ui.hint('Configure:', ctx.short(channelsPath)));
  }
  lines.push('');

  ctx.stdout(lines.join('\n'));
  return 0;
}

async function handleGroupMutation(
  action: 'allow-group' | 'remove-group',
  chatId: string,
  asJson: boolean,
  ctx: FeishuCliContext,
  callCore: CoreIpcCaller,
): Promise<number> {
  const channelsPath = join(ctx.paths.home, 'channels.json');
  const isAdd = action === 'allow-group';

  let applied: 'live' | 'offline';
  let changed: boolean;
  let groups: string[];

  try {
    const live = await callCore<FeishuStatus>({
      module: 'channels',
      method: 'feishuStatus',
      input: {},
    });
    const current = [...live.allowedGroupChatIds];
    const exists = current.includes(chatId);
    if (isAdd) {
      if (exists) {
        applied = 'live';
        changed = false;
        groups = current;
      } else {
        if (current.length >= MAX_FEISHU_GROUPS) {
          ctx.stderr(
            `${ctx.ui.errorBlock(`Feishu group allowlist is full (max ${MAX_FEISHU_GROUPS} groups)`, {
              reason: `cannot add ${chatId} while ${current.length} groups are already allowed`,
              nextStep: { label: 'Inspect groups:', command: 'wivyn feishu status' },
            })}\n`,
          );
          return 1;
        }
        const updated = await callCore<FeishuStatus>({
          module: 'channels',
          method: 'configureFeishu',
          input: { allowedGroupChatIds: [...current, chatId] },
        });
        applied = 'live';
        changed = true;
        groups = [...updated.allowedGroupChatIds];
      }
    } else if (!exists) {
      applied = 'live';
      changed = false;
      groups = current;
    } else {
      const updated = await callCore<FeishuStatus>({
        module: 'channels',
        method: 'configureFeishu',
        input: { allowedGroupChatIds: current.filter(id => id !== chatId) },
      });
      applied = 'live';
      changed = true;
      groups = [...updated.allowedGroupChatIds];
    }
  } catch (error) {
    if (!(error instanceof ControlSocketError && error.kind === 'unavailable')) {
      return renderIpcError(ctx, action, error);
    }

    const runningPid = await detectRunningCorePid(ctx);
    if (runningPid !== null) {
      ctx.stderr(
        `${ctx.ui.errorBlock('Cannot update Feishu allowlist while Core is running without control socket', {
          reason: `Core is running (pid ${runningPid}), but ${ctx.short(ctx.paths.controlSocket)} is unavailable`,
          nextStep: { label: 'Restart Core:', command: 'wivyn restart' },
        })}\n`,
      );
      return 1;
    }

    const loaded = await loadChannelsJson(channelsPath);
    if (loaded.state === 'error') {
      ctx.stderr(
        `${ctx.ui.errorBlock('Cannot update Feishu configuration', {
          reason: `channels.json: ${loaded.reason}`,
          nextStep: { label: 'Fix config:', command: ctx.short(channelsPath) },
        })}\n`,
      );
      return 1;
    }

    const root = loaded.state === 'ok' ? { ...loaded.root } : {};
    const feishuRaw = asRecord(root.feishu);
    const feishu = feishuRaw ? { ...feishuRaw } : {};
    const current = uniqueStringList(feishu.allowedGroupChatIds);
    const exists = current.includes(chatId);

    if (isAdd) {
      if (exists) {
        applied = 'offline';
        changed = false;
        groups = current;
      } else {
        if (current.length >= MAX_FEISHU_GROUPS) {
          ctx.stderr(
            `${ctx.ui.errorBlock(`Feishu group allowlist is full (max ${MAX_FEISHU_GROUPS} groups)`, {
              reason: `cannot add ${chatId} while ${current.length} groups are already allowed`,
              nextStep: { label: 'Inspect groups:', command: 'wivyn feishu status' },
            })}\n`,
          );
          return 1;
        }
        groups = [...current, chatId];
        feishu.allowedGroupChatIds = groups;
        root.feishu = feishu;
        await atomicWriteFile(channelsPath, `${JSON.stringify(root, null, 2)}\n`, { mode: 0o600 });
        applied = 'offline';
        changed = true;
      }
    } else if (!exists) {
      applied = 'offline';
      changed = false;
      groups = current;
    } else {
      groups = current.filter(id => id !== chatId);
      feishu.allowedGroupChatIds = groups;
      root.feishu = feishu;
      await atomicWriteFile(channelsPath, `${JSON.stringify(root, null, 2)}\n`, { mode: 0o600 });
      applied = 'offline';
      changed = true;
    }
  }

  if (asJson) {
    ctx.stdout(
      `${JSON.stringify(
        {
          action,
          chatId,
          changed,
          applied,
          allowedGroupChatIds: groups,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  const { ui } = ctx;
  const headline = isAdd
    ? changed
      ? `${ui.dot('running')} ${ui.ok('Allowed Feishu group', true)}  ${ui.wisteria(chatId)}`
      : `${ui.dot('running')} ${ui.muted('Group already allowed')}  ${ui.wisteria(chatId)}`
    : changed
      ? `${ui.dot('stopped')} Removed Feishu group  ${ui.wisteria(chatId)}`
      : `${ui.dot('stopped')} ${ui.muted('Group not in allowlist')}  ${ui.wisteria(chatId)}`;

  const modeText =
    applied === 'live'
      ? 'live (hot-reloaded in Core)'
      : `offline (${ctx.short(channelsPath)} · mode 0600)`;

  const lines = [
    headline,
    ...ui.keyValues(
      [
        ['Applied', modeText],
        ['Groups', `${groups.length} allowed`],
      ],
      '  ',
    ),
  ];
  if (applied === 'offline') {
    lines.push('', ui.hint('Start Core:', 'wivyn start'));
  }
  ctx.stdout(`${lines.join('\n')}\n`);
  return 0;
}
