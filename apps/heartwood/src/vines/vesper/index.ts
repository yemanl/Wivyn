import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import type { Message } from '@earendil-works/pi-ai';
import { CompactionTask } from '@earendil-works/pi-durable';
import { serve, vesper as contract, type VesperRun, type VesperStatus } from '@wivyn/accord';
import { defineVine, hook, type ConversationId } from '@wivyn/vine';
import type { ConversationsApi } from '../conversations/index.js';
import type { GraftApi } from '../graft/index.js';
import { MEMORY_LIMITS, type HiraethApi } from '../hiraeth/index.js';
import { localDay, localTime } from '../hiraeth/paths.js';
import type { ModelsApi } from '../models/index.js';
import { cut, NOTE_LIMITS, notePrompt, pointsOf, transcriptOf } from './notes.js';
import { applyChanges, logOf, notesWithin, ORIGIN, parseReply, planSkills, REVIEW_LIMITS, reviewPrompt, reviewRequest, type CuratedFile, type ReviewInput } from './review.js';
import { readState, writeState, type Pending, type VesperState } from './state.js';

/** How often a running Heartwood looks for a new day to review. */
const DAY_CHECK_MS = 15 * 60_000;
const DAY_MS = 86_400_000;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const names = (paths: readonly string[]) => paths.length > 1 ? `${paths.slice(0, -1).join(', ')} and ${paths.at(-1)}` : paths[0]!;
const reasonOf = (error: unknown) => cut((error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' '), 200);

/**
 * Vesper: the memory curator (ADR-0018). It writes memory only through Hiraeth, with the default model.
 *
 * - Before a conversation is compacted, it reads the part about to be summarized away and adds what is worth finding
 *   again to today's note. The compaction does not wait for it, and it never declines or changes one.
 * - Once a day, at the first start on a new day or while Heartwood runs, it reviews the last week's notes, with what
 *   the owner said in recent conversations, into the curated files: it promotes what recurs and removes what is
 *   outdated. While Graft runs, it also drafts a Skill, through Graft, for a procedure done at least twice, and never
 *   again one the owner deleted. A review is planned by one model call, kept in its state, then written; a restart
 *   finishes a written plan instead of asking again, and its log section is never written twice.
 *
 * Every run leaves a section in VESPER.md. Switching Vesper off stops all of it.
 */
export default defineVine(ctx => {
  const noting = new Map<AbortController, Promise<void>>();
  let stopped = false;
  let review: Promise<void> | undefined;
  let reviewing: AbortController | undefined;
  let timer: NodeJS.Timeout | undefined;
  const stateFile = () => join(ctx.directory, 'state.json');
  const hiraeth = () => ctx.use<HiraethApi>('hiraeth');
  const graft = () => ctx.has('graft') ? ctx.use<GraftApi>('graft') : undefined;

  /** How the note and the log name a conversation: its title, and its project when it has one. */
  async function nameOf(native: ConversationId): Promise<{ heading: string; label: string }> {
    const conversations = ctx.use<ConversationsApi>('conversations');
    const id = await conversations.idOf(native);
    const metadata = id === undefined ? undefined : (await conversations.list()).find(item => item.conversationId === id);
    if (!metadata) return { heading: '', label: 'a conversation' };
    const title = metadata.title.replace(/\s+/g, ' ');
    return { heading: ` · ${title}${metadata.project ? ` · ${metadata.project.cwd}` : ''}`, label: `"${title}"` };
  }

  /** Add what the transcript has and today's note lacks to the note. */
  async function note(transcript: string, native: ConversationId, signal: AbortSignal) {
    const models = ctx.use<ModelsApi>('models');
    if (models.readiness() !== 'ready') return;
    const memory = hiraeth();
    const { heading, label } = await nameOf(native);
    const title = `Before compacting ${label}`;
    try {
      const today = await memory.read(memory.paths().today);
      const reply = await models.complete({
        system: notePrompt,
        input: JSON.stringify({ todaysNote: today.slice(-NOTE_LIMITS.noteChars), transcript }),
        maxTokens: 1_000, timeoutMs: NOTE_LIMITS.milliseconds, signal,
      });
      const points = reply === undefined ? [] : pointsOf(reply);
      if (signal.aborted || !points.length) return;
      await memory.note([`## ${localTime(new Date())}${heading}`, ...points.map(point => `- ${point}`)].join('\n'));
      await memory.log(title, [`Noted ${points.length} ${points.length === 1 ? 'point' : 'points'} in ${basename(memory.paths().today)}.`]);
    } catch (error) {
      if (signal.aborted) return;
      await memory.log(title, [`Could not note it: ${reasonOf(error)}`]);
    }
  }

  function beforeCompact({ messages }: { readonly messages: readonly Message[] }, native: ConversationId) {
    if (stopped) return;
    const transcript = transcriptOf(messages);
    if (!transcript) return;
    const controller = new AbortController();
    noting.set(controller, note(transcript, native, controller.signal).catch(() => {}).finally(() => noting.delete(controller)));
  }

  /** Mark each Skill Vesper drafted that is gone as deleted by the owner, so it is not drafted again. */
  async function noticeDeleted(state: VesperState): Promise<VesperState> {
    const skills = graft();
    if (!skills || !state.skills) return state;
    const marks = { ...state.skills };
    for (const [name, mark] of Object.entries(marks)) {
      if (mark === 'drafted' && !(await skills.read(name).then(() => true, () => false))) marks[name] = 'deleted';
    }
    return { ...state, skills: marks };
  }

  /** The Skills there are, with the instructions of Vesper's own, and the names the owner deleted; none while Graft is off. */
  async function skillsFor(state: VesperState): Promise<ReviewInput['skills']> {
    const skills = graft();
    if (!skills) return undefined;
    const list = await Promise.all((await skills.list()).map(async ({ name, description, origin }) => ({
      name, description, ...origin ? { origin } : {},
      ...origin === ORIGIN ? { instructions: cut((await skills.read(name)).instructions ?? '', REVIEW_LIMITS.skillShownChars) } : {},
    })));
    return { list, declined: Object.entries(state.skills ?? {}).flatMap(([name, mark]) => mark === 'deleted' ? [name] : []) };
  }

  /** What a review reads: the week's notes, what the owner said lately, the curated files those could change, and the Skills. */
  async function gather(today: string, state: VesperState): Promise<ReviewInput> {
    const memory = hiraeth();
    const conversations = ctx.use<ConversationsApi>('conversations');
    const since = new Date(Date.now() - REVIEW_LIMITS.days * DAY_MS).toISOString();
    const recent = (await conversations.list())
      .filter(conversation => conversation.updatedAt >= since)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, REVIEW_LIMITS.conversations);
    const owner: ReviewInput['owner'] = [];
    let length = 0;
    read: for (const conversation of recent) {
      const { messages } = await conversations.messages(conversation.conversationId);
      for (const message of messages.filter(item => item.role === 'owner' && item.at >= since).reverse()) {
        const text = cut(message.text.trim(), REVIEW_LIMITS.ownerMessageChars);
        if (length + text.length > REVIEW_LIMITS.ownerChars) break read;
        owner.push({ conversation: conversation.title, project: conversation.project?.cwd ?? null, at: message.at, text });
        length += text.length;
      }
    }
    const { user, memory: curated } = memory.paths();
    const projects = [...new Set(recent.flatMap(conversation => conversation.project ? [conversation.project.cwd] : []))].slice(0, REVIEW_LIMITS.projects);
    const wanted: { file: string; limit: number; project?: string }[] = [
      { file: user, limit: MEMORY_LIMITS.user },
      { file: curated, limit: MEMORY_LIMITS.memory },
      ...projects.map(project => ({ file: memory.paths(project).project!, limit: MEMORY_LIMITS.memory, project })),
    ];
    const files: CuratedFile[] = await Promise.all(wanted.map(async ({ file, ...rest }) => ({ ...rest, path: relative(ctx.home, file), text: await memory.read(file) })));
    const skills = await skillsFor(state);
    return { today, files, notes: notesWithin(await memory.notes(REVIEW_LIMITS.days)), owner, ...skills ? { skills } : {} };
  }

  /** Record how a review ended; `reviewed` also marks the day done, so the next check waits for the next day. */
  async function finish(state: VesperState, day: string, outcome: VesperRun['outcome'], message: string, reviewed: boolean) {
    const { pending: _, ...rest } = state;
    await writeState(stateFile(), { ...rest, ...reviewed ? { lastDay: day } : {}, last: { day, at: new Date().toISOString(), outcome, message } });
  }

  /**
   * Write a planned review: each file whose text is still what the review read, each Skill, then the log section, then
   * the state. Repeating it after a restart at any point writes nothing twice; a file the owner or Wivyn changed in
   * between is left alone and said.
   */
  async function write(state: VesperState, pending: Pending) {
    const memory = hiraeth();
    const written: string[] = [];
    const drafted: string[] = [];
    const problems: string[] = [];
    for (const { path, before, text } of pending.files) {
      const file = join(ctx.home, path);
      const current = await memory.read(file);
      if (current !== text && sha256(current) !== before) { problems.push(`Left ${path} alone: it changed after the review read it.`); continue; }
      if (current !== text) await memory.replace(file, text);
      written.push(path);
    }
    const marks = { ...state.skills };
    for (const skill of pending.skills) {
      const skills = graft();
      try {
        if (!skills) throw new Error('Graft is off');
        await skills.draft({ ...skill, origin: ORIGIN });
        drafted.push(skill.name);
        marks[skill.name] = 'drafted';
      } catch (error) { problems.push(`Could not draft the Skill ${skill.name}: ${reasonOf(error)}`); }
    }
    const summary = [
      ...written.length ? [`Changed ${names(written)}.`] : [],
      ...drafted.length ? [`Drafted the ${drafted.length === 1 ? 'Skill' : 'Skills'} ${names(drafted)}.`] : [],
    ].join(' ') || 'Changed nothing.';
    await memory.log('Daily review', [summary, ...pending.log, ...problems], new Date(pending.at));
    await finish({ ...state, ...Object.keys(marks).length ? { skills: marks } : {} }, pending.day, written.length || drafted.length ? 'changed' : 'unchanged', summary, true);
  }

  /** Review the days since the last review, or again when `force`d; a review left half written is finished first. */
  async function reviewNow(force: boolean) {
    await mkdir(ctx.directory, { recursive: true, mode: 0o700 });
    let state = await readState(stateFile());
    if (state.pending) {
      await write(state, state.pending);
      state = await readState(stateFile());
    }
    const today = localDay(new Date());
    if (stopped || (!force && state.lastDay === today)) return;
    const models = ctx.use<ModelsApi>('models');
    if (models.readiness() !== 'ready') return finish(state, today, 'skipped', 'No model is configured.', false);
    state = await noticeDeleted(state);
    const input = await gather(today, state);
    if (!input.notes.length) return finish(state, today, 'unchanged', 'No daily notes to review.', true);
    const at = new Date();
    const controller = reviewing = new AbortController();
    let pending: Pending;
    try {
      const reply = await models.complete({ system: reviewPrompt, input: reviewRequest(input), maxTokens: REVIEW_LIMITS.maxTokens, timeoutMs: REVIEW_LIMITS.milliseconds, signal: controller.signal });
      if (reply === undefined) return finish(state, today, 'skipped', 'No model is configured.', false);
      const parsed = parseReply(reply);
      const { changed, problems } = applyChanges(input.files, parsed.changes);
      const { drafts, problems: declined } = planSkills(input.skills, parsed.skills);
      pending = {
        day: today, at: at.toISOString(),
        files: changed.map(({ file, text }) => ({ path: file.path, before: sha256(file.text), text })),
        skills: drafts,
        log: [...logOf(parsed), ...problems, ...declined],
      };
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = `Could not review: ${reasonOf(error)}`;
      await hiraeth().log('Daily review', [message], at);
      return finish(state, today, 'failed', message, true);
    } finally { reviewing = undefined; }
    await writeState(stateFile(), { ...state, pending });
    await write(state, pending);
  }

  /** One review at a time; a call while one runs waits for it. */
  function reviewOnce(force: boolean) {
    review ??= reviewNow(force).finally(() => { review = undefined; });
    return review;
  }

  async function status(): Promise<VesperStatus> {
    const { lastDay, last } = await readState(stateFile());
    return { running: review !== undefined, lastDay: lastDay ?? null, last: last ?? null };
  }

  return {
    name: 'vesper',
    description: "Notes what compaction is about to summarize away, and reviews each day's notes into the curated memory.",
    requires: ['hiraeth'],
    hooks: [hook(CompactionTask, { beforeCompact: (compaction, api) => { beforeCompact(compaction, api.conversationId); return undefined; } })],
    methods: serve(contract, {
      run: async () => { await reviewOnce(true); return status(); },
      status,
    }),
    start() {
      const daily = () => { void reviewOnce(false).catch(() => {}); };
      timer = setInterval(daily, DAY_CHECK_MS);
      timer.unref();
      daily();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      reviewing?.abort();
      for (const controller of noting.keys()) controller.abort();
      await Promise.all([...noting.values(), review?.catch(() => {})]);
    },
  };
});
