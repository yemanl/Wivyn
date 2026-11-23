import type { Pad } from '../../runtime/mind.js';
export const emotionParameters = Object.freeze({
  valenceHours: 10,
  arousalHours: 3,
  dominanceHours: 18, // Ranges 6–12 / 1–3 / 12–24 hours.
  kv: 0.14,
  ka: 0.1,
  kd: 0.12, // Ranges 0.06–0.14 / 0.04–0.10 / 0.05–0.12.
  resonance: 0.14, // Range 0.05–0.15; hard maximum 0.15.
  habitHours: 24,
  habitRate: 0.25,
  praiseRate: 0.4,
  driveDays: 3,
  driveRate: 0.08,
});
export type EmotionParameters = { [K in keyof typeof emotionParameters]: number };
export function checkParameters(p: EmotionParameters) {
  const ranges: Record<keyof EmotionParameters, readonly [number, number]> = {
    valenceHours: [6, 12],
    arousalHours: [1, 3],
    dominanceHours: [12, 24],
    kv: [0.06, 0.14],
    ka: [0.04, 0.1],
    kd: [0.05, 0.12],
    resonance: [0.05, 0.15],
    habitHours: [24, 24],
    habitRate: [0.25, 0.25],
    praiseRate: [0.4, 0.4],
    driveDays: [3, 3],
    driveRate: [0.08, 0.08],
  };
  for (const key of Object.keys(ranges) as (keyof EmotionParameters)[])
    if (!Number.isFinite(p[key]) || p[key] < ranges[key][0] || p[key] > ranges[key][1])
      throw new Error(`emotion_parameter_limit:${key}`);
}
export const clip = (value: number, min = -1, max = 1) => Math.max(min, Math.min(max, value));
export const decay = (value: number, baseline: number, elapsed: number, halfLife: number) =>
  baseline + (value - baseline) * 2 ** (-Math.max(0, elapsed) / halfLife);
export function decayMood(mood: Pad, baseline: Pad, elapsed: number, p: EmotionParameters): Pad {
  return {
    valence: decay(mood.valence, baseline.valence, elapsed, p.valenceHours * 3600000),
    arousal: decay(mood.arousal, baseline.arousal, elapsed, p.arousalHours * 3600000),
    dominance: decay(mood.dominance, baseline.dominance, elapsed, p.dominanceHours * 3600000),
  };
}
export function eventMood(from: Pad, delta: Pad, gain: number, habituation: number): Pad {
  const apply = (value: number, change: number) =>
    clip(value + gain * (1 - habituation) * change * (value * change > 0 ? 1 - Math.abs(value) : 1));
  return {
    valence: apply(from.valence, delta.valence),
    arousal: apply(from.arousal, delta.arousal),
    dominance: apply(from.dominance, delta.dominance),
  };
}
