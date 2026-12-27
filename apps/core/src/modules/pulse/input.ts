import { basename } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { localDay } from '../../runtime/local-day.js';
import type { Pad } from '../../runtime/mind.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import type { ModuleContext } from '../../runtime/module.js';
import { detectSecrets, redactTierBSpans } from '../../runtime/mind-secrets.js';
import { escapeXml } from '../../runtime/xml.js';
import type { InputContribution, InputPart } from '../conversations/input.js';
import { injectionHistory } from './injection-history.js';
import { promptConstants } from './prompts.js';
import type { workspaceActivity } from './workspace.js';

export const INJECTIONS_SCHEMA = `CREATE TABLE injections (
 conversation_id TEXT NOT NULL, request_id TEXT NOT NULL, node_ids TEXT NOT NULL,
 tokens INTEGER NOT NULL, mood TEXT NOT NULL, created_at INTEGER NOT NULL,
 epoch INTEGER NOT NULL, mood_written INTEGER NOT NULL, content TEXT NOT NULL,
 PRIMARY KEY(conversation_id,request_id)
);
CREATE INDEX injections_context ON injections(conversation_id,epoch,created_at);`;

export const WINDOW_VERSIONS_SCHEMA =
  "ALTER TABLE injections ADD COLUMN window_versions TEXT NOT NULL DEFAULT '{}';";

// Historical journal row images omit this runtime field; nullable columns project to NULL on replay.
export const WINDOW_VERSIONS_NULLABLE_SCHEMA = `ALTER TABLE injections RENAME COLUMN window_versions TO saved_window_versions;
ALTER TABLE injections ADD COLUMN window_versions TEXT;
UPDATE injections SET window_versions=saved_window_versions;
ALTER TABLE injections DROP COLUMN saved_window_versions;`;

export const INNER_TOKEN_BUDGET = 1200;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MINUTES_PER_DAY = 24 * 60;

const MOOD_REFRESH_GAP_MS = 1 * HOUR_MS;
const ELAPSED_NOTE_GAP_MS = 3 * HOUR_MS;
const LAST_FELT_MAX_GAP_MS = 6 * HOUR_MS;
const MOOD_DELTA_THRESHOLD = 0.05;
const MOOD_SALIENT_THRESHOLD = 0.15;

const PAD_DIMENSIONS = ['valence', 'arousal', 'dominance'] as const;

const ORDINAL_LEVEL_LABELS = [
  promptConstants.low,
  promptConstants.slightlyLow,
  promptConstants.even,
  promptConstants.slightlyHigh,
  promptConstants.high,
] as const;

function describeMoodBand(value: number): string {
  if (value <= -0.6) return promptConstants.low!;
  if (value <= -0.15) return promptConstants.slightlyLow!;
  if (value < 0.15) return promptConstants.even!;
  if (value < 0.6) return promptConstants.slightlyHigh!;
  return promptConstants.high!;
}

function formatRelativeAge(elapsedMs: number): string {
  const minutes = Math.floor(Math.max(0, elapsedMs) / MINUTE_MS);
  if (minutes >= MINUTES_PER_DAY) {
    return `${Math.floor(minutes / MINUTES_PER_DAY)} ${promptConstants.days}`;
  }
  if (minutes >= 60) {
    return `${Math.floor(minutes / 60)} ${promptConstants.hours}`;
  }
  return `${minutes} ${promptConstants.minutes}`;
}

function createInnerBuilder() {
  const lines: string[] = [];
  const nodeIds: string[] = [];

  const wrap = () => `<inner>\n${promptConstants.inner}\n${lines.join('\n')}\n</inner>`;

  const append = (line: string, nodeId?: string): boolean => {
    lines.push(line);
    if (estimateTokens(wrap()) > INNER_TOKEN_BUDGET) {
      lines.pop();
      return false;
    }
    if (nodeId) nodeIds.push(nodeId);
    return true;
  };

  return {
    append,
    nodeIds,
    render: () => (lines.length > 0 ? wrap() : ''),
  };
}

type WindowLine = {
  id: string;
  version: string;
  line: string;
  at: number;
};

function collectChangedWindowLines(
  db: DatabaseSync,
  windows: Awaited<ReturnType<ReturnType<typeof workspaceActivity>['refresh']>>,
  currentConversationId: string,
  priorWindows: ReadonlyMap<string, string>,
  now: number,
): WindowLine[] {
  const query = db.prepare(
    'SELECT w.scene,w.updated_at,a.last_owner_at,a.last_wivyn_at FROM workspace w JOIN workspace_activity a USING(conversation_id) WHERE conversation_id=?',
  );

  const items: WindowLine[] = [];
  for (const row of windows) {
    if (row.conversationId === currentConversationId) continue;
    const saved = query.get(row.conversationId);
    if (!saved?.scene) continue;

    const version = JSON.stringify([
      row.title,
      row.project?.cwd ?? null,
      saved.scene,
      saved.updated_at,
      saved.last_owner_at,
      saved.last_wivyn_at,
    ]);
    if (priorWindows.get(row.conversationId) === version) continue;

    const at = Math.max(
      Number(saved.updated_at),
      Number(saved.last_owner_at ?? 0),
      Number(saved.last_wivyn_at ?? 0),
    );
    const age = formatRelativeAge(now - at);
    const scene = String(saved.scene)
      .replace(/\s+/gu, ' ')
      .split(/[。！？.!?]/u)[0]!
      .slice(0, 48);
    const projectSuffix = row.project
      ? ` (${escapeXml(basename(row.project.cwd).slice(0, 24))})`
      : '';
    const line = `<window>${escapeXml(row.title.slice(0, 32))}${projectSuffix}: ${escapeXml(scene)}; ${age} ${promptConstants.ago}</window>`;
    items.push({ id: row.conversationId, version, line, at });
  }

  return items.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

export function mindInput(
  db: DatabaseSync,
  ctx: ModuleContext,
  workspace: ReturnType<typeof workspaceActivity>,
): InputContribution {
  const history = injectionHistory(db);

  return async input => {
    try {
      const state = await ctx.use('conversations').inputState(input.conversationId);
      if (!state.root) return [];

      const existing = db
        .prepare('SELECT * FROM injections WHERE conversation_id=? AND request_id=?')
        .get(input.conversationId, input.requestId);
      if (existing) {
        const cachedContent = String(existing.content);
        return cachedContent ? [{ type: 'text', text: cachedContent }] : [];
      }

      const now = ctx.now();
      const windows = await workspace.refresh();
      if (!windows.some(row => row.conversationId === input.conversationId)) return [];

      db.prepare('UPDATE workspace_activity SET last_owner_at=? WHERE conversation_id=?').run(
        now,
        input.conversationId,
      );

      const prior = db
        .prepare(
          'SELECT * FROM injections WHERE conversation_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1',
        )
        .get(input.conversationId);
      const previousMoodRow = db
        .prepare(
          'SELECT * FROM injections WHERE conversation_id=? AND epoch=? AND mood_written=1 ORDER BY created_at DESC,rowid DESC LIMIT 1',
        )
        .get(input.conversationId, state.epoch);
      const {
        excluded,
        windows: priorWindows,
        ownerLine: priorOwnerLine,
      } = history.read(input.conversationId, state.epoch);

      const emotion = ctx.has('emotion') ? ctx.use('emotion') : null;
      const baselineMood = emotion?.moodAt(now) ?? {
        valence: 0,
        arousal: 0,
        dominance: 0,
        felt: null,
        at: now,
      };
      const dueConcerns = emotion?.dueConcerns(now, input.message) ?? [];
      const activation = ctx.has('memory')
        ? ctx.use('memory').activate({
            text: input.message,
            cwd: input.cwd,
            mood: baselineMood,
            concerns: dueConcerns.map(c => `${c.summary} ${c.whenToSurface}`),
            exclude: excluded,
            now,
          })
        : { focus: [], tips: [], markers: [] };

      const mood = emotion?.resonate(activation.markers, now) ?? baselineMood;
      const owner = ctx.has('self') ? ctx.use('self').ownerState(now) : null;
      const previousMood = previousMoodRow
        ? (JSON.parse(String(previousMoodRow.mood)) as Pad & { felt?: string | null })
        : null;
      const gapMs = prior ? Math.max(0, now - Number(prior.created_at)) : 0;

      const windowLines = collectChangedWindowLines(db, windows, input.conversationId, priorWindows, now);

      const hasSalientMood = PAD_DIMENSIONS.some(dim => Math.abs(mood[dim]) >= MOOD_SALIENT_THRESHOLD);
      const meaningful =
        windowLines.length > 0 ||
        gapMs >= ELAPSED_NOTE_GAP_MS ||
        activation.focus.length > 0 ||
        activation.tips.length > 0 ||
        dueConcerns.length > 0 ||
        hasSalientMood ||
        Boolean(mood.felt) ||
        Boolean(owner);

      const feltChanged = Boolean(mood.felt) && mood.felt !== (previousMood?.felt ?? null);
      const moodShifted =
        !previousMood ||
        gapMs >= MOOD_REFRESH_GAP_MS ||
        feltChanged ||
        PAD_DIMENSIONS.some(dim => Math.abs(mood[dim] - previousMood[dim]) >= MOOD_DELTA_THRESHOLD);
      const shouldWriteMood = Boolean(emotion) && meaningful && moodShifted;

      const inner = createInnerBuilder();

      const lastFeltSuffix =
        gapMs < LAST_FELT_MAX_GAP_MS && mood.felt
          ? ` ${promptConstants.lastFelt}: ${escapeXml(mood.felt)}.`
          : '';
      const wroteMood =
        shouldWriteMood &&
        inner.append(
          `${promptConstants.mood}: ${promptConstants.valence} ${describeMoodBand(mood.valence)}, ${promptConstants.arousal} ${describeMoodBand(mood.arousal)}, ${promptConstants.control} ${describeMoodBand(mood.dominance)}.${lastFeltSuffix}`,
        );

      if (owner) {
        const energyLabel = ORDINAL_LEVEL_LABELS[owner.energy + 2];
        const loadLabel = ORDINAL_LEVEL_LABELS[owner.load + 2];
        const ownerLine = `${promptConstants.ownerState}: ${promptConstants.energy} ${energyLabel}, ${promptConstants.load} ${loadLabel}, ${promptConstants.mode} ${promptConstants[owner.mode]}.`;
        if (ownerLine !== priorOwnerLine) inner.append(ownerLine);
      }

      for (const concern of dueConcerns) {
        inner.append(`<concern id="${escapeXml(concern.id)}">${escapeXml(concern.summary)}</concern>`);
      }

      const safeLegacyText = (text: string): string | null => {
        const spans = detectSecrets(text);
        if (spans.some(s => s.tier === 'tier_a')) return null;
        return spans.length ? redactTierBSpans(text, spans) : text;
      };

      for (const { node } of activation.focus) {
        const safeContent = safeLegacyText(node.content);
        const safeTitle = safeLegacyText(node.title);
        const safeWhen = safeLegacyText(node.whenToRecall);
        if (safeContent === null || safeTitle === null || safeWhen === null) continue;
        const fullTag = `<m id="${escapeXml(node.id)}" at="${localDay(node.createdAt).date}">${escapeXml(safeContent)}</m>`;
        if (!inner.append(fullTag, node.id)) {
          inner.append(
            `<tip id="${escapeXml(node.id)}">${escapeXml(safeTitle)}: ${escapeXml(safeWhen)}</tip>`,
            node.id,
          );
        }
      }

      for (const tip of activation.tips) {
        const safeTitle = safeLegacyText(tip.title);
        const safeWhen = safeLegacyText(tip.whenToRecall);
        if (safeTitle === null || safeWhen === null) continue;
        inner.append(
          `<tip id="${escapeXml(tip.id)}">${escapeXml(safeTitle)}: ${escapeXml(safeWhen)}</tip>`,
          tip.id,
        );
      }

      if (gapMs >= ELAPSED_NOTE_GAP_MS && prior) {
        const calendarDays = Math.round(
          (Date.parse(`${localDay(now).date}T00:00:00Z`) -
            Date.parse(`${localDay(Number(prior.created_at)).date}T00:00:00Z`)) /
            DAY_MS,
        );
        const elapsedText =
          calendarDays > 0
            ? `${calendarDays} ${promptConstants.days}`
            : `${Math.floor(gapMs / HOUR_MS)} ${promptConstants.hours}`;
        inner.append(`${promptConstants.elapsed}: ${elapsedText}.`);
      }

      const renderedWindows: Record<string, string> = {};
      for (const window of windowLines) {
        if (inner.append(window.line)) renderedWindows[window.id] = window.version;
      }

      const content = inner.render();
      const serializedIds = JSON.stringify(inner.nodeIds);
      const serializedWindows = JSON.stringify(renderedWindows);
      db.prepare(
        'INSERT INTO injections (conversation_id,request_id,node_ids,tokens,mood,created_at,epoch,mood_written,content,window_versions) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(conversation_id,request_id) DO UPDATE SET node_ids=excluded.node_ids,tokens=excluded.tokens,mood=excluded.mood,created_at=excluded.created_at,epoch=excluded.epoch,mood_written=excluded.mood_written,content=excluded.content,window_versions=excluded.window_versions',
      ).run(
        input.conversationId,
        input.requestId,
        serializedIds,
        content ? estimateTokens(content) : 0,
        JSON.stringify(mood),
        now,
        state.epoch,
        Number(wroteMood),
        content,
        serializedWindows,
      );
      history.append(input.conversationId, state.epoch, {
        node_ids: serializedIds,
        content,
        created_at: now,
        window_versions: serializedWindows,
      });

      return content ? [{ type: 'text', text: content } satisfies InputPart] : [];
    } catch (error) {
      console.error('pulse input failed', error instanceof Error ? error.name : 'Error');
      return [];
    }
  };
}
