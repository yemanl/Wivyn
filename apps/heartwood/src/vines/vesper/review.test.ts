import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { SubmissionSchema } from '@wivyn/accord';
import { gateway, openHeartwood, settled, streamed, until } from '../../fixtures/heartwood.js';
import { localDay, localTime } from '../hiraeth/paths.js';
import { applyChanges, notesWithin, parseReply, planSkills, REVIEW_LIMITS, type CuratedFile } from './review.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const daysAgo = (days: number) => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12); };
const sections = (log: string) => log.split('\n').filter(line => line.includes(' · Daily review'));

/**
 * A loopback model that answers Vesper's daily review with each of `replies` in turn and keeps what it was asked;
 * any other request is a turn, whose system prompt it keeps.
 */
async function reviewer(replies: string[]) {
  const asked: string[] = [];
  const prompts: string[] = [];
  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (JSON.stringify(body.messages).includes('curate the long-term memory')) {
      asked.push(JSON.parse(JSON.stringify(body.messages.at(-1)?.content)));
      response.end(streamed(replies.shift() ?? '{"changes": [], "log": []}'));
    } else {
      prompts.push(JSON.stringify(body.messages.filter(message => message.role === 'system')));
      response.end(streamed('好的。'));
    }
  });
  return { model, asked, prompts };
}

test('at the first start of a day, Vesper reviews the week\'s notes into the curated files, logs why, and can run again', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-vesper-review-'));
  const home = join(root, 'home');
  const { model, asked } = await reviewer([
    JSON.stringify({
      changes: [
        { path: 'MEMORY.md', replace: '- The owner deploys on Mondays.', with: '- The owner deploys on Fridays.' },
        { path: 'USER.md', add: '- 主人喜欢中文回答。' },
        { path: 'MEMORY.md', remove: '- A line that is not there.' },
      ],
      log: ['Moved the deploy day to Friday: two days of notes say so.', 'Added the language preference, noted on two days.'],
    }),
    'Nothing recurs: {"changes": [], "log": ["Nothing new recurs."]}',
    'I cannot answer in JSON today.',
  ]);
  try {
    await mkdir(join(home, 'memory'), { recursive: true });
    await writeFile(join(home, 'MEMORY.md'), '# Memory\n\n- The owner deploys on Mondays.\n');
    await writeFile(join(home, 'memory', `${localDay(daysAgo(1))}.md`), '# day\n\n## 10:00 · 发布\n- 改成周五发布了。\n- 主人喜欢中文回答。');
    await writeFile(join(home, 'memory', `${localDay(daysAgo(2))}.md`), '# day\n\n- 下周起周五发布。\n- 主人说喜欢中文回答。');
    await writeFile(join(home, 'memory', `${localDay(daysAgo(9))}.md`), 'TOO-OLD-TO-REVIEW');
    const heartwood = await openHeartwood(root, { env: model.env() });
    try {
      const today = localDay(new Date());
      await until(async () => { const status = await heartwood.vesper.status({}); return status.lastDay === today && !status.running; }, 'The review at start did not finish.');
      assert.equal(asked.length, 1);
      assert.ok(asked[0]!.includes('改成周五发布了') && asked[0]!.includes('下周起周五发布') && !asked[0]!.includes('TOO-OLD'), 'the last week of notes is read');
      assert.ok(asked[0]!.includes('The owner deploys on Mondays.') && asked[0]!.includes('limitChars'), 'with the curated files and their limits');

      assert.equal(await readFile(join(home, 'MEMORY.md'), 'utf8'), '# Memory\n\n- The owner deploys on Fridays.\n');
      assert.equal(await readFile(join(home, 'USER.md'), 'utf8'), '- 主人喜欢中文回答。\n');
      const log = await readFile(join(home, 'VESPER.md'), 'utf8');
      assert.match(log, /^# Vesper\n\n## \d{4}-\d\d-\d\d \d\d:\d\d · Daily review\n- Changed USER\.md and MEMORY\.md\.\n- Moved the deploy day to Friday: two days of notes say so\.\n- Added the language preference, noted on two days\.\n- Skipped a change to MEMORY\.md: the text to remove was not there\.\n$/);
      const { last } = await heartwood.vesper.status({});
      assert.deepEqual({ ...last, at: undefined }, { day: today, at: undefined, outcome: 'changed', message: 'Changed USER.md and MEMORY.md.' });
      assert.deepEqual((await heartwood.hiraeth.search({ query: 'deploys on Fridays' })).memory.map(hit => hit.path), [join(home, 'MEMORY.md')], 'the index follows');

      // Run by hand on the same day, it reviews again; a reply with no changes changes nothing, and one that is not JSON fails.
      assert.deepEqual({ ...(await heartwood.vesper.run({})).last, at: undefined }, { day: today, at: undefined, outcome: 'unchanged', message: 'Changed nothing.' });
      const failed = await heartwood.vesper.run({});
      assert.equal(failed.last?.outcome, 'failed');
      assert.equal(failed.last?.message, 'Could not review: the reply had no JSON');
      assert.equal(asked.length, 3);
      assert.equal(await readFile(join(home, 'MEMORY.md'), 'utf8'), '# Memory\n\n- The owner deploys on Fridays.\n');
      const after = await readFile(join(home, 'VESPER.md'), 'utf8');
      assert.equal(sections(after).length, 3);
      assert.ok(after.includes('- Changed nothing.\n- Nothing new recurs.\n') && after.includes('- Could not review: the reply had no JSON\n'));
    } finally { await heartwood.close(); }
  } finally { await model.close(); await rm(root, { recursive: true, force: true }); }
});

test('a review cut off after its plan was saved is finished at the next start without the model, and writes nothing twice', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-vesper-resume-'));
  const home = join(root, 'home');
  const state = join(home, 'vines', 'vesper', 'state.json');
  const at = new Date(Date.now() - 60_000);
  const today = localDay(new Date());
  const project = join('projects', 'site-0a1b2c3d', 'MEMORY.md');
  // The plan of a review that wrote USER.md and then stopped; the owner has since edited the project memory.
  const pending = {
    day: today, at: at.toISOString(), log: ['Promoted the deploy day and the language preference.'],
    files: [
      { path: 'USER.md', before: sha256('old user\n'), text: 'NEW USER\n' },
      { path: 'MEMORY.md', before: sha256('old memory\n'), text: 'NEW MEMORY\n' },
      { path: project, before: sha256('what the review read\n'), text: 'planned project memory\n' },
    ],
  };
  const { model, asked } = await reviewer([]);
  const open = async () => {
    await writeFile(state, JSON.stringify({ pending }));
    const heartwood = await openHeartwood(root, { env: model.env() });
    await until(async () => (await heartwood.vesper.status({})).lastDay === today, 'The review was not finished.');
    return heartwood;
  };
  try {
    await mkdir(join(home, 'vines', 'vesper'), { recursive: true });
    await mkdir(join(home, 'projects', 'site-0a1b2c3d'), { recursive: true });
    await writeFile(join(home, 'USER.md'), 'NEW USER\n');
    await writeFile(join(home, 'MEMORY.md'), 'old memory\n');
    await writeFile(join(home, project), 'edited by the owner\n');
    await (await open()).close();

    assert.equal(await readFile(join(home, 'USER.md'), 'utf8'), 'NEW USER\n');
    assert.equal(await readFile(join(home, 'MEMORY.md'), 'utf8'), 'NEW MEMORY\n');
    assert.equal(await readFile(join(home, project), 'utf8'), 'edited by the owner\n', "the owner's edit wins");
    const log = await readFile(join(home, 'VESPER.md'), 'utf8');
    assert.equal(log, `# Vesper\n\n## ${localDay(at)} ${localTime(at)} · Daily review\n- Changed USER.md and MEMORY.md.\n- Promoted the deploy day and the language preference.\n- Left ${project} alone: it changed after the review read it.\n`);
    assert.equal(JSON.parse(await readFile(state, 'utf8')).pending, undefined);

    // Cut off again just before the state was saved: the same plan is finished once more and changes nothing.
    await (await open()).close();
    assert.equal(await readFile(join(home, 'VESPER.md'), 'utf8'), log, 'the log section is not written twice');
    assert.equal(await readFile(join(home, 'MEMORY.md'), 'utf8'), 'NEW MEMORY\n');
    assert.equal(asked.length, 0, 'the model is not asked again');
  } finally { await model.close(); await rm(root, { recursive: true, force: true }); }
});

test('a procedure done on two days becomes a Skill the next conversation lists, and one the owner deletes is not drafted again', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-vesper-skills-'));
  const home = join(root, 'home');
  const release = { name: 'release-wivyn', description: 'Release Wivyn: verify, tag and push.', instructions: '1. Run `pnpm verify`.\n2. Tag the commit.\n3. Push with tags.' };
  const reply = JSON.stringify({ changes: [], skills: [release, { name: 'owner-steps', description: 'Better steps', instructions: 'Overwrite.' }], log: ['Drafted a release Skill: the same steps were done on two days.'] });
  const { model, asked, prompts } = await reviewer([reply, reply]);
  const skill = join(home, 'skills', 'release-wivyn', 'SKILL.md');
  const owners = join(home, 'skills', 'owner-steps', 'SKILL.md');
  try {
    await mkdir(join(home, 'memory'), { recursive: true });
    await mkdir(join(home, 'skills', 'owner-steps'), { recursive: true });
    await writeFile(owners, '---\nname: owner-steps\ndescription: The owner\'s steps\n---\nMINE');
    await writeFile(join(home, 'memory', `${localDay(daysAgo(1))}.md`), '- 发布：先跑 pnpm verify，再打 tag，最后 push --tags。');
    await writeFile(join(home, 'memory', `${localDay(daysAgo(3))}.md`), '- 又发布了一次：pnpm verify、tag、push --tags。');
    const heartwood = await openHeartwood(root, { env: model.env() });
    try {
      const today = localDay(new Date());
      await until(async () => (await heartwood.vesper.status({})).lastDay === today, 'The review at start did not finish.');
      const input = JSON.parse(asked[0]!);
      assert.deepEqual(input.skills, [{ name: 'owner-steps', description: "The owner's steps" }]);
      assert.deepEqual(input.declinedSkills, []);

      assert.equal(await readFile(skill, 'utf8'), `---\nname: release-wivyn\ndescription: "Release Wivyn: verify, tag and push."\norigin: vesper\n---\n${release.instructions}\n`);
      assert.deepEqual((await heartwood.graft.list({})).map(({ name, origin }) => ({ name, origin })), [{ name: 'owner-steps', origin: undefined }, { name: 'release-wivyn', origin: 'vesper' }]);
      assert.equal(await readFile(owners, 'utf8'), '---\nname: owner-steps\ndescription: The owner\'s steps\n---\nMINE', "the owner's Skill is untouched");
      const log = await readFile(join(home, 'VESPER.md'), 'utf8');
      assert.ok(log.includes('- Drafted the Skill release-wivyn.\n') && log.includes("- Left the Skill owner-steps alone: it is not Vesper's.\n"));

      // The next conversation is offered the Skill.
      const conversationId = randomUUID();
      await heartwood.conversations.create({ conversationId });
      await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: '发布一下。' }));
      await settled(heartwood, conversationId);
      assert.ok(prompts.at(-1)!.includes('release-wivyn') && prompts.at(-1)!.includes('Release Wivyn: verify, tag and push.'));

      // Deleted by the owner, it is not drafted again, even when the model proposes it.
      await rm(join(home, 'skills', 'release-wivyn'), { recursive: true });
      await heartwood.vesper.run({});
      assert.deepEqual(JSON.parse(asked[1]!).declinedSkills, ['release-wivyn']);
      assert.ok(!(await heartwood.graft.list({})).some(item => item.name === 'release-wivyn'));
      assert.ok((await readFile(join(home, 'VESPER.md'), 'utf8')).includes('- Did not draft the Skill release-wivyn again: the owner deleted it.\n'));
      assert.deepEqual(JSON.parse(await readFile(join(home, 'vines', 'vesper', 'state.json'), 'utf8')).skills, { 'release-wivyn': 'deleted' });
    } finally { await heartwood.close(); }
  } finally { await model.close(); await rm(root, { recursive: true, force: true }); }
});

test('changes apply to the offered files only, exactly, within limits, and without repeating what is there', () => {
  const files: CuratedFile[] = [
    { path: 'USER.md', limit: 40, text: '- Likes tea.\n' },
    { path: 'MEMORY.md', limit: 1_000, text: '# Memory\n\n- a\n\n- b\n\n- a\n' },
  ];
  const { changed, problems } = applyChanges(files, [
    { path: 'USER.md', add: '- Likes tea.' },
    { path: 'MEMORY.md', remove: '- b\n' },
    { path: 'MEMORY.md', remove: '- a' },
    { path: 'MEMORY.md', replace: '# Memory', with: '# Memory $&' },
    { path: '../secrets.md', add: 'x' },
  ]);
  assert.deepEqual(changed.map(({ file, text }) => [file.path, text]), [['MEMORY.md', '# Memory $&\n\n- a\n\n- a\n']]);
  assert.deepEqual(problems, ['Skipped a change to MEMORY.md: the text to remove was there more than once.', 'Ignored a change to ../secrets.md, which is not one of the files reviewed.']);
  const over = applyChanges(files, [{ path: 'USER.md', add: 'x'.repeat(40) }]);
  assert.deepEqual([over.changed, over.problems], [[], ['Left USER.md unchanged: it would be over 40 characters.']]);
});

test('the reply is the first JSON object in it, and notes over the limit drop the oldest first', () => {
  assert.deepEqual(parseReply('```json\n{"changes": [{"path": "USER.md", "add": "x", "why": "kept"}]}\n```'), { changes: [{ path: 'USER.md', add: 'x' }], skills: [], log: [] });
  assert.throws(() => parseReply('{"changes": [{"path": "USER.md"}]}'), /asked shape/);
  assert.throws(() => parseReply('no'), /no JSON/);
  const long = 'n'.repeat(REVIEW_LIMITS.notesChars - 10);
  assert.deepEqual(notesWithin([{ day: '2026-11-07', text: long }, { day: '2026-11-06', text: 'older and too long to fit' }]).map(note => note.day), ['2026-11-07']);
  assert.ok(notesWithin([{ day: '2026-11-07', text: `${long}${long}` }])[0]!.text.endsWith(' […]'), 'a newest note that is too long is cut');
});

test('Skills are planned only while Graft runs, by valid name, not twice as they are, and a few at a time', () => {
  const proposal = (name: string, instructions = 'Steps.') => ({ name, description: 'When to use it.', instructions });
  assert.deepEqual(planSkills(undefined, [proposal('a')]), { drafts: [], problems: ['Drafted no Skill: Graft is off.'] });
  const skills = { list: [{ name: 'same', description: 'When to use it.', origin: 'vesper', instructions: 'Steps.\n' }], declined: [] };
  const { drafts, problems } = planSkills(skills, [proposal('Bad Name'), proposal('same'), proposal('one'), proposal('two'), proposal('three'), proposal('big', 'x'.repeat(REVIEW_LIMITS.skillChars + 1))]);
  assert.deepEqual(drafts.map(draft => draft.name), ['one', 'two']);
  assert.deepEqual(problems, [
    'Did not draft the Skill Bad Name: the name is not lowercase words with dashes.',
    'Did not draft the Skill three: one review drafts at most 2.',
    'Did not draft the Skill big: it needs a description and instructions under 8,000 characters.',
  ]);
});
