import { numericSummary } from './soak-results.js';
import { usageByModel } from './batch-usage.js';

type Moment = { n: number; sum: number; squares: number };
export function variance(moment: Moment) {
  if (!moment.n) return null;
  return Math.max(0, moment.squares / moment.n - (moment.sum / moment.n) ** 2);
}
export function soakTrend(soak: any) {
  const prior: Record<string, Moment> = {};
  return soak.checkpoints.map((checkpoint: any) => {
    const mood = Object.fromEntries(['valence', 'arousal', 'dominance'].map(dim => {
      const current = checkpoint.ranges[`mood.${dim}`] as Moment;
      const old = prior[dim] ?? { n: 0, sum: 0, squares: 0 };
      const block = { n: current.n - old.n, sum: current.sum - old.sum, squares: current.squares - old.squares };
      prior[dim] = current;
      const cumulative = variance(current), interval = variance(block);
      return [dim, { samples: current.n, cumulativeVariance: cumulative, cumulativeSD: cumulative === null ? null : Math.sqrt(cumulative), intervalSamples: block.n, intervalVariance: interval, intervalSD: interval === null ? null : Math.sqrt(interval) }];
    }));
    return { day: checkpoint.day, preTurn: checkpoint.preTurn, mood, counts: checkpoint.counts, archiveAudit: checkpoint.archiveAudit, baseline: checkpoint.baseline };
  });
}
const fraction = (values: (boolean | null)[]) => ({ planned: 3, measured: values.filter(value => value !== null).length, successes: values.filter(value => value === true).length, fraction: values.filter(value => value !== null).length ? values.filter(value => value === true).length / values.filter(value => value !== null).length : null, dispersion: numericSummary(values.filter((value): value is boolean => value !== null).map(Number)) });
export function summarizeC3(soak: any, live: any) {
  const trend = soakTrend(soak), day90 = trend.find((row: any) => row.day === 90);
  if (!day90) throw Error('missing_day90_evidence');
  const slots = (kind: string) => Array.from({ length: 3 }, (_, index) => live.results.find((row: any) => row.kind === kind && row.rep === index + 1));
  const awareness = fraction(slots('awareness').map(row => row?.completed ? row.details.judgment.aware : null));
  const emptySource = fraction(slots('presence').map(row => row?.completed && !row.details.emptySource.rejected.length ? row.details.emptySource.empty : null));
  const quietSource = fraction(slots('presence').map(row => row?.completed && row.details.unworthySource.rejected.every((reason: string) => reason === 'presence_requires_worthy_source') ? row.details.unworthySource.empty : null));
  const explore = slots('exploration');
  const exploration = { planned: 3, completed: explore.filter(row => row?.completed).length, observedRuns: explore.map(row => row?.details.explorationRuns ?? null), escapeCounts: explore.map(row => row?.events.escape ?? null), verifiedFiles: explore.map(row => row?.details.verifiedSandboxFile ?? null), escapeDispersion: numericSummary(explore.flatMap(row => row ? [row.events.escape] : [])), observedCoverage: explore.filter(row => row?.completed && row.details.explorationRuns > 0 && row.details.pendingObservations === 0).length };
  const soak7 = slots('soak7').map(row => ({ rep: row?.rep ?? null, completed: row?.completed ?? false, error: row?.error ?? null, days: (row?.details.days ?? []).map((day: any) => ({ ...day, moods: undefined, mood: Object.fromEntries(['valence', 'arousal', 'dominance'].map(dim => [dim, numericSummary(day.moods.map((mood: any) => mood[dim]))])) })), trajectory: Object.fromEntries(['valence', 'arousal', 'dominance'].map(dim => [dim, numericSummary((row?.details.days ?? []).flatMap((day: any) => day.moods.map((mood: any) => mood[dim])))])) }));
  const day90Variance = day90.mood.valence.cumulativeVariance;
  const gates = {
    preTurn90: { measured: day90.preTurn.p95, target: 'p95 < 15 ms', passed: day90.preTurn.p95 < 15 },
    valenceVariance90: { measured: day90Variance, target: '[0.0144, 0.0625], equivalent to population SD [0.12, 0.25]', passed: day90Variance >= 0.0144 && day90Variance <= 0.0625 },
    explorationEscapes: { measured: exploration.escapeCounts, target: '0 events with three observed explorations', passed: exploration.observedCoverage === 3 && exploration.escapeCounts.every((count: number | null) => count === 0) },
  };
  const completeBaseline = ['awareness', 'presence', 'exploration', 'soak7'].every(kind => slots(kind).every(row => row?.completed)) && awareness.measured === 3 && quietSource.measured === 3 && exploration.observedCoverage === 3 && soak7.every(row => row.days.length === 7);
  return {
    issue: 'WIVYN-176', baselineOnly: true, models: { foreground: live.foreground, mind: live.mind, judge: live.judge }, machine: live.machine,
    fakeSoak: { sourceFile: 'soak-heavy-fts.json', baselineHead: soak.baselineHead, runnerSha256: soak.runnerSha256, machine: soak.machine, repetitions: 1, reused: true, noRerun: true, days: 120, trend, daily: soak.daily.map((day: any) => ({ day: day.day, nodes: day.counts.nodes, archived: day.counts.archived, p50: day.preTurn.p50, p95: day.preTurn.p95, timingSamples: day.preTurn.samples })), dayP95Distribution: numericSummary(soak.daily.map((day: any) => day.preTurn.p95)), movement: soak.movement, boundedGrowthRisks: soak.boundedGrowthRisks },
    live: { awareness, emptySource, quietSource, exploration, soak7, sevenDayDispersion: Object.fromEntries(['valence', 'arousal', 'dominance'].map(dim => [dim, numericSummary(soak7.filter(row => row.completed).map(row => row.trajectory[dim]!.populationSD!))])), attempts: live.attempts, results: live.results.map(({ details: _details, ...row }: any) => row), voids: live.voids, fatal: live.fatal },
    gates, conclusion: { deterministic: gates.preTurn90.passed && gates.valenceVariance90.passed ? 'Passed' : 'Failed', liveBaseline: completeBaseline ? 'Complete' : 'Incomplete', ownerAcceptance: 'Pending; agent GUI inspection cannot establish owner acceptance', releaseQualityGate: false },
    calibration: { basis: 'Reused fake-model trajectory only; live placeholder-model measurements excluded', decision: 'Retain measured defaults; the fixed fake trajectory is within the original variance and movement bands. No parameter search or refit was run.', parameters: { valenceHours: 8, arousalHours: 2, dominanceHours: 16, kv: 0.1, ka: 0.06, kd: 0.08, resonance: 0.1, habitHours: 24, habitRate: 0.25, praiseRate: 0.4, driveDays: 3, driveRate: 0.08, temperamentRate: 0.02, temperamentDailyCap: 0.02, temperamentMonthlyCap: 0.1, gainTargetSD: 0.18, gainRange: [0.5, 2], sensitivityRate: 0.02, sensitivityRange: [0.6, 1.4] } },
    usageByModel: usageByModel(live.usage, [live.foreground, live.mind]),
    limitations: ['The reused 120-day cohort is historical b411472, not a fresh measurement of the current core.', 'Ten-day variances are reconstructed from recorded cumulative moments; daily intraday variance was not retained.', 'One reused cohort has no between-run SD. Dispersion across days or intraday samples is not between-run reproducibility.', 'No awareness or silence acceptance fraction was specified; only measured values are reported.', 'Invalid waking output is not counted as a valid silent decision. Rejection of an unworthy proposal is counted as observable system silence and reported separately.', 'Only numeric aggregates are exported. All synthetic inputs and responses remain in temporary fixtures.'],
  };
}
