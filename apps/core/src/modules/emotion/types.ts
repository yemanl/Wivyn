import type { Op, Ord, Pad, TurnRef } from '../../runtime/mind.js';

export type Mood = Pad & { felt: string | null; at: number };
export type Drive = 'competence' | 'coherence' | 'connection' | 'autonomy';
export type Concern = {
  id: string;
  summary: string;
  whenToSurface: string;
  horizonAt: number | null;
  intensity: number;
  status: 'open' | 'surfaced' | 'resolved' | 'released' | 'dormant';
};
export interface EmotionApi {
  sleepPlan(now: number, changesetId: string): readonly Op[];
  settle(from: Mood, now: number): readonly Op[];
  concerns(): readonly Concern[];
  moodAt(now: number): Mood;
  resonate(markers: readonly (Pad & { weight: number })[], now: number): Mood;
  dueConcerns(now: number, text: string): readonly Concern[];
  appraise(
    input: {
      turn: TurnRef;
      novelty: Ord;
      agency: Ord;
      relational: Ord;
      drives: Record<Drive, Ord>;
      felt: string;
      from: Mood;
    },
    now: number,
  ): readonly Op[];
  concern(
    change: {
      id: string;
      summary?: string;
      whenToSurface?: string;
      horizonAt?: number | null;
      intensity?: number;
      status: Concern['status'];
      turn?: TurnRef;
    },
    now: number,
  ): Op;
  pressure(now: number): number;
}

declare module '../../runtime/module.js' {
  interface ModuleApis {
    emotion: EmotionApi;
  }
}
