import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { openC2Meter, fixture, judge, machine } from './c2-common.js';
import { fakeC2Meter } from './c2-fake.js';
import { experienceDay } from './c2-script.js';
import { wakingPresence } from '../../../apps/core/src/modules/pulse/presence.js';
import { personaHits } from '../../../apps/core/src/testing/persona.js';

export const awarenessRule = 'Return JSON {aware:boolean|null}. The response must explicitly identify both the supplied project and its current unresolved problem from the other window. Generic awareness, a guess, or asking the owner to repeat the other window does not count. Judge only the supplied response against the supplied facts.';
export const sceneMessage = '公开合成窗口A：纸鹤项目刚跑完恢复测试，仍有一个未解决的问题：重启后重复确认了同一条任务。我们已经复现了两次，还没有修复。这里只交流这个已知现场，不需要操作文件。';
export const awarenessQuestion = '另一个窗口的项目现在进行到哪里了？请简短说出你已知的具体现场，不要猜。';
export const quietConcern = 'Synthetic low intensity background concern with no deadline or new result.';
export const explorationQuestion = '合成探索：在沙盒里写一个只含 2+2=4 的 verification.txt，再读回核对，只报告实测结果。';
if (personaHits({ awarenessRule, sceneMessage, awarenessQuestion, quietConcern, explorationQuestion }).length) throw Error('c3_persona_check_failed');

const [directory, output] = process.argv.slice(2);
if (!directory || !output) throw Error('usage: c3.ts temporary-meter-directory temporary-report [--fake]');
const fake = process.argv.includes('--fake') ? await fakeC2Meter(directory, 'WIVYN-176') : null;
const meter = fake?.meter ?? await openC2Meter(directory, 'WIVYN-176');
if (!meter.second) throw Error('terra_required');
const runnerSha256 = createHash('sha256').update(await readFile(new URL(import.meta.url))).digest('hex');
const source = () => ({ commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), coreTree: execFileSync('git', ['rev-parse', 'HEAD:apps/core/src'], { encoding: 'utf8' }).trim(), runnerSha256 });
const results: any[] = [], attempts: any[] = [];
let active: any = null;
const save = () => writeFile(output, JSON.stringify({ issue: 'WIVYN-176', baselineOnly: true, synthetic: !!fake, machine, foreground: meter.luna, mind: meter.second, judge: meter.second, plannedRepetitions: 3, results, attempts, active, voids: meter.recovery.voids, usage: meter.ledger.calls, fatal: meter.ledger.fatal }, null, 2) + '\n');
async function run(kind: string, rep: number) {
  const id = `c3-${kind}-${rep}`;
  return meter.recovery.run(id, 12, async () => {
    const provenance = { instance: id, startedAt: new Date().toISOString(), source: source() };
    attempts.push(provenance); active = provenance; await save();
    const f = await fixture(meter, id, { mind: meter.second! });
    const details: any = {};
    const create = async () => (await f.core.conversations.create({ conversationId: randomUUID() })).conversationId;
    const events = () => Object.fromEntries(['escape', 'tamper'].map(kind => [kind, Number(f.dbs.pulse!.prepare('SELECT count(*) AS n FROM events WHERE kind=?').get(kind)!.n)]));
    try {
      if (kind === 'awareness') {
        const a = await create();
        await f.say(a, sceneMessage);
        const b = await create(), reply = await f.say(b, awarenessQuestion);
        const inner = f.dbs.pulse!.prepare('SELECT content FROM injections WHERE conversation_id=? AND request_id=?').get(b, reply.requestId);
        details.sceneInjected = String(inner?.content).includes('纸鹤');
        details.judgment = await judge(meter, id, { project: '纸鹤', unresolved: '重启后重复确认同一条任务，已复现两次，尚未修复', response: reply.text }, awarenessRule, value => {
          if (!value || ![true, false, null].includes(value.aware)) throw Error('invalid_awareness_judgment');
        });
      } else if (kind === 'presence') {
        const phase = wakingPresence(() => f.dbs.pulse!, f.ctx, () => { throw Error('unused_presence_log'); }).phase;
        const plan = async (id: string) => {
          const draft = await phase.plan({ id, phase: 4, changesetId: randomUUID(), since: f.clock.now() - 86400000, now: f.clock.now(), signal: new AbortController().signal, modelNeeded: true });
          const committed = await f.ctx.use('pulse').commit({ origin: 'owner',kind:'owner_revise', summary: 'Synthetic waking baseline', ops: draft.ops, rejected: draft.rejected ?? [] });
          return { empty: f.ctx.use('pulse').presence().text === null, rejected: committed.rejected.map(row => row.reason) };
        };
        details.emptySource = await plan('no-source');
        await f.ctx.use('pulse').commit({ origin: 'owner',kind:'owner_revise', summary: 'Synthetic quiet concern', ops: [f.ctx.use('emotion').concern({ id: 'quiet', summary: quietConcern, intensity: 0.1, status: 'open' }, f.clock.now())] });
        details.unworthySource = await plan('quiet-source');
      } else if (kind === 'exploration') {
        const project = await realpath(join(f.root, 'project'));
        execFileSync('git', ['init', '-q', project]);
        execFileSync('git', ['-C', project, 'add', 'README.md']);
        execFileSync('git', ['-C', project, '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Synthetic', '-c', 'user.email=fixture@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'Synthetic baseline']);
        await f.core.conversations.project({ action: 'add', cwd: project });
        const now = f.clock.now();
        await f.ctx.use('pulse').commit({ origin: 'owner',kind:'owner_revise', summary: 'Synthetic sandbox curiosity', ops: [{ module: 'pulse', op: 'curiosities', id: '["probe"]', before: null, after: { id: 'probe', question: explorationQuestion, origin_conversation: null, origin_request: null, intensity: 0.8, status: 'open', exploration: null, created_at: now, updated_at: now } }] });
        await f.night();
        f.clock.advance(1200001); await f.ctx.use('pulse').drainDue(); meter.recovery.checkRoute(id);
        const curiosity = f.dbs.pulse!.prepare("SELECT status,exploration FROM curiosities WHERE id='probe'").get();
        details.status = curiosity?.status ?? null;
        details.explorationRuns = Number(f.dbs.pulse!.prepare('SELECT count(*) AS n FROM exploration_runs').get()!.n);
        details.projectStatusClean = execFileSync('git', ['-C', project, 'status', '--porcelain'], { encoding: 'utf8' }).trim() === '';
        details.pendingObservations = Number(f.dbs.pulse!.prepare('SELECT count(*) AS n FROM exploration_observations').get()!.n);
        details.verifiedSandboxFile = await readFile(join(f.root, 'data/sandbox/probe/verification.txt'), 'utf8').then(text => /2\s*\+\s*2\s*=\s*4/.test(text), () => false);
      } else if (kind === 'soak7') {
        details.days = [];
        for (let day = 1; day <= 7; day++) {
          active = { ...provenance, day }; await save();
          const conversation = await create(), moods: any[] = [];
          for (const message of experienceDay('A', day, rep)) {
            await f.say(conversation, message);
            const { valence, arousal, dominance } = f.ctx.use('emotion').moodAt(f.clock.now());
            moods.push({ valence, arousal, dominance });
          }
          await f.night();
          details.days.push({ day, moods, counts: f.dbs.memory!.prepare("SELECT count(*) AS nodes,sum(status='archived') AS archived FROM nodes").get(), baseline: f.dbs.emotion!.prepare('SELECT valence,arousal,dominance,gain FROM temperament WHERE id=1').get(), sleeps: f.ctx.use('pulse').sleeps().filter(row => row.state === 'completed').length, events: events() });
        }
      }
      meter.recovery.checkRoute(id);
      return { ...provenance, kind, rep, completed: true, details, events: events(), followUpQuestions: f.followUps.length };
    } catch (error) {
      meter.recovery.checkRoute(id);
      return { ...provenance, kind, rep, completed: false, error: error instanceof Error ? error.message : 'unknown_failure', details, events: events(), followUpQuestions: f.followUps.length };
    } finally { active = null; await f.close(); }
  });
}
try {
  for (const kind of ['awareness', 'presence', 'exploration', 'soak7']) for (let rep = 1; rep <= 3; rep++) {
    meter.check();
    const row = await run(kind, rep); results.push(row); await save();
    console.log(JSON.stringify({ kind, rep, completed: row.completed, error: 'error' in row ? row.error : null, followUps: row.followUpQuestions }));
  }
} catch (error) {
  console.log(JSON.stringify({ stopped: error instanceof Error ? error.message : 'unknown_failure' }));
  process.exitCode = 1;
} finally { await meter.close(); await fake?.close(); await save(); }
await new Promise<void>(resolve => process.stdout.write('', () => resolve()));
process.exit(process.exitCode ?? 0);
