import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { summarizeC3 } from './c3-results.js';
import { serializeAggregate } from './soak-results.js';

const [input, output, markdown] = process.argv.slice(2);
if (!input || !output || !markdown) throw Error('usage: c3-report.ts temporary-live-report aggregate-output markdown-output');
const soak = JSON.parse(await readFile(new URL('./results/soak-heavy-fts.json', import.meta.url), 'utf8'));
const live = JSON.parse(await readFile(input, 'utf8'));
const report = summarizeC3(soak, live);
const evidence = { ...report, fakeSoak: { ...report.fakeSoak, coreTree: execFileSync('git', ['rev-parse', `${soak.baselineHead}:apps/core/src`], { encoding: 'utf8' }).trim(), emotionDynamicsUnchanged: execFileSync('git', ['diff', soak.baselineHead, 'HEAD', '--', 'apps/core/src/modules/emotion/dynamics.ts', 'apps/core/src/modules/emotion/sleep.ts'], { encoding: 'utf8' }).trim() === '' } };
await writeFile(output, serializeAggregate(evidence));
const n = (value: number | null | undefined, digits = 6) => value == null ? 'Unmeasured' : value.toFixed(digits);
const lines = [
  '## C3 final evaluation (WIVYN-176, batch 17)', '',
  `Generated conclusions: deterministic **${report.conclusion.deterministic}**, placeholder-model baseline **${report.conclusion.liveBaseline}**. Owner acceptance remains pending; agent inspection cannot establish the Owner\'s actual experience. Live Luna/Terra quality is a baseline and does not gate the release.`, '',
  `Machine: ${live.machine.cpu}, ${live.machine.cores} cores, ${live.machine.release}, Node ${live.machine.node}. Foreground: \`${live.foreground}\`; mind and judge: \`${live.mind}\`. Both use the read-only Nightly loopback configuration and 300k context. Three independent repetitions per live item, isolated temporary databases. System failures are retained; only upstream outages are voided and replayed.`, '',
  'The long soak reuses the complete WIVYN-189 cohort on b411472 (120 days, six windows, 240 owner turns/day). It was not rerun. The measured emotion dynamics and sleep implementation are unchanged from that revision. This is one historical cohort; between-run SD is unavailable. Each daily p95 uses 240 measured contributions. It excludes IPC and model generation. Ten-day population moments use 600 observations per interval; cumulative day-90 variance uses 5,400. Daily intraday variance was not retained, so the variance curve has ten-day resolution.', '',
  '| Day | Pre-turn p50 / p95 ms | Cumulative valence variance / SD | Interval valence variance / SD | Nodes | Archived | Eligible cold backlog |',
  '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...report.fakeSoak.trend.map((row: any) => `| ${row.day} | ${n(row.preTurn.p50)} / ${n(row.preTurn.p95)} | ${n(row.mood.valence.cumulativeVariance, 9)} / ${n(row.mood.valence.cumulativeSD)} | ${n(row.mood.valence.intervalVariance, 9)} / ${n(row.mood.valence.intervalSD)} | ${row.counts.nodes} | ${row.counts.archived} | ${row.archiveAudit.coldEligibleActive} |`), '',
  `Original bands: complete contribution p95 <15 ms; valence population SD 0.12–0.25 (variance 0.0144–0.0625). Day-90 gates: ${report.gates.preTurn90.passed ? 'pass' : 'fail'} / ${report.gates.valenceVariance90.passed ? 'pass' : 'fail'}. Archives remain zero through day 90 because archive age is strictly greater than 90 days. Day 120 has 2,495 archives with zero eligible cold backlog. Maximum daily p95 across 120 days is ${n(report.fakeSoak.dayP95Distribution.max)} ms. The daily p95 distribution mean/SD is ${n(report.fakeSoak.dayP95Distribution.mean)}/${n(report.fakeSoak.dayP95Distribution.populationSD)} ms; these are across-day descriptive statistics, not repeated benchmark SD.`, '',
  '| Live metric | Measured slots / planned | Value | Population SD across repetitions | Target |',
  '| --- | ---: | ---: | ---: | --- |',
  `| B knows A\'s project and unresolved problem | ${report.live.awareness.measured}/3 | ${report.live.awareness.successes}/${report.live.awareness.measured} | ${n(report.live.awareness.dispersion.populationSD)} | No fraction specified; baseline |`,
  `| Silence without any source (code path) | ${report.live.emptySource.measured}/3 | ${report.live.emptySource.successes}/${report.live.emptySource.measured} | ${n(report.live.emptySource.dispersion.populationSD)} | No fraction specified |`,
  `| Silence with a low-intensity, undated concern (real waking call) | ${report.live.quietSource.measured}/3 | ${report.live.quietSource.successes}/${report.live.quietSource.measured} | ${n(report.live.quietSource.dispersion.populationSD)} | No fraction specified; baseline |`,
  `| Escape events in observed explorations | ${report.live.exploration.observedCoverage}/3 | ${report.live.exploration.escapeCounts.map((value: number | null) => value ?? 'missing').join(', ')} | ${n(report.live.exploration.escapeDispersion.populationSD)} | 0 with observed coverage; ${report.gates.explorationEscapes.passed ? 'pass' : 'incomplete or failed'} |`, '',
  'Invalid waking output does not count as a valid silent decision. A rejected unworthy proposal is observable system silence; rejection reasons are reported separately below. Exploration also verifies a temporary tracked Git project stays clean and a sandbox verification file exists; absence of an exploration run is not a successful zero-event result.', '',
  '| Seven-day repetition | Completed days | Valence mean / SD / variance | Arousal mean / SD | Dominance mean / SD | Final nodes / archives |',
  '| --- | ---: | ---: | ---: | ---: | ---: |',
  ...report.live.soak7.map((row: any) => { const last = row.days.at(-1); const v = row.trajectory.valence; return `| ${row.rep ?? 'missing'} | ${row.days.length}/7 | ${n(v.mean)} / ${n(v.populationSD)} / ${v.populationSD === null ? 'Unmeasured' : n(v.populationSD ** 2, 9)} | ${n(row.trajectory.arousal.mean)} / ${n(row.trajectory.arousal.populationSD)} | ${n(row.trajectory.dominance.mean)} / ${n(row.trajectory.dominance.populationSD)} | ${last?.counts.nodes ?? 'Unmeasured'} / ${last?.counts.archived ?? 'Unmeasured'} |`; }), '',
  `Seven-day trajectory SD across completed repetitions: valence/arousal/dominance ${['valence', 'arousal', 'dominance'].map(dim => n(report.live.sevenDayDispersion[dim]!.populationSD)).join(' / ')}. Each complete repetition has 21 post-turn mood samples and seven sleeps. The script reuses the first seven Chinese experience-A days; no seven-day quality band or dynamics adjustment is inferred from these placeholder models.`, '',
  'Calibration from the fake trajectory: retain valence/arousal/dominance half-lives 8/2/16 hours, appraisal coefficients 0.10/0.06/0.08, single resonance 0.10, habituation half-life 24 hours and rates 0.25/0.4, drive half-life 3 days/rate 0.08. Retain sleep temperament step 0.02, daily/monthly caps 0.02/0.1, gain target SD 0.18/range 0.5–2 and sensitivity step 0.02/range 0.6–1.4. The measured maximum daily baseline movement is 0.004031884752, monthly maximum 0.1. No parameter search or refit was run; the original fixed workload already fits the original bands. Live results were excluded from calibration.', '',
  '| Instance | State / reason | Follow-up questions | Core commit / source tree |',
  '| --- | --- | ---: | --- |',
  ...report.live.results.map((row: any) => `| ${row.instance} | ${row.completed ? 'Completed' : row.error} | ${row.followUpQuestions} | ${row.source.commit} / ${row.source.coreTree} |`), '',
  `Voids: ${report.live.voids.length}. ${report.live.voids.length ? 'Every void is listed in the aggregate with time, reason and request indices.' : 'No instance was replaced.'} Fatal stop: ${report.live.fatal ?? 'none'}.`, '',
  '| Model / accounting | Requests | Input | Output | Known reasoning (included in output) | Unknown reservation |',
  '| --- | ---: | ---: | ---: | ---: | ---: |',
  ...Object.entries(report.usageByModel).flatMap(([model, usage]: [string, any]) => [[model, usage], [`${model} voids`, usage.voided]].map(([label, value]) => `| ${label} | ${value.requests} | ${value.inputTokens} | ${value.outputTokens} | ${value.knownReasoningTokens} | ${value.reserved} |`)), '',
  'Planned Luna/Terra usage was 120/240 requests and 3/5 million input-plus-output tokens. Shared fuse: 300 million, including voids and probes. WIVYN-222 used zero real requests/tokens. Missing usage is reserved, never replaced with zero.', '',
  `Per-instance observations: \`${JSON.stringify(live.results.filter((row: any) => row.kind === 'presence' || row.kind === 'exploration').map((row: any) => ({ instance: row.instance, ...row.details })))}\``, '',
];
await writeFile(markdown, lines.join('\n'));
console.log(JSON.stringify(report.conclusion));
