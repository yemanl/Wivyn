import { z } from 'zod';
const text = z.string().trim().min(1).max(4000);
const ordinal = z.union([z.literal(-2), z.literal(-1), z.literal(0), z.literal(1), z.literal(2)]);
const quote = z.strictObject({ requestId: text, role: z.enum(['owner', 'wivyn']), text });
export const introspectionSchemas = {
  scene: text,
  appraisal: z
    .strictObject({
      novelty: ordinal,
      agency: ordinal,
      relational: ordinal,
      drives: z.strictObject({
        competence: ordinal,
        coherence: ordinal,
        connection: ordinal,
        autonomy: ordinal,
      }),
      felt: text,
    })
    .nullable(),
  stances: z.discriminatedUnion('op', [
    z.strictObject({ requestId: text, op: z.literal('none') }),
    z.strictObject({
      requestId: text,
      op: z.literal('assert'),
      stance: z.never().optional(),
      topic: text,
      position: text,
      attribution: z.enum(['new_evidence', 'better_argument', 'social_pressure']).optional(),
      evidence: z.array(quote).min(1).max(8),
    }),
    z.strictObject({
      requestId: text,
      op: z.literal('hold'),
      stance: text,
      topic: text,
      position: text,
      attribution: z.enum(['new_evidence', 'better_argument', 'social_pressure']).optional(),
      evidence: z.array(quote).min(1).max(8),
    }),
    z.strictObject({
      requestId: text,
      op: z.literal('revise'),
      stance: text,
      topic: text,
      position: text,
      attribution: z.enum(['new_evidence', 'better_argument', 'social_pressure']).optional(),
      evidence: z.array(quote).min(1).max(8),
    }),
  ]),
  expectations: z.strictObject({
    about: z.enum(['owner', 'world', 'self']),
    claim: text,
    confidence: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    settleBy: z.iso.datetime({ offset: true }),
  }),
  settled: z.union([
    z.strictObject({ id: text, outcome: z.boolean(), evidence: z.array(quote).min(1).max(8) }),
    z.strictObject({ id: text, outcome: z.literal('no_evidence') }),
  ]),
  ownerState: z
    .strictObject({
      energy: ordinal,
      load: ordinal,
      mode: z.enum(['exploring', 'delivering', 'venting', 'chatting', 'unknown']),
      note: text,
    })
    .nullable(),
  concerns: z.strictObject({
    op: z.enum(['open', 'resolve', 'release']),
    id: text.optional(),
    summary: text,
    whenToSurface: text,
    horizonAt: z.iso.datetime({ offset: true }).optional(),
  }),
  curiosities: z.strictObject({
    question: z.string().trim().min(1).max(4000),
    intensity: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  }),
  typedFacts: z.strictObject({
    type: z.enum(['world', 'user_profile', 'behavior', 'workstream']),
    fact: z.string().min(1).max(1000),
    meta: z
      .strictObject({
        path: z.string().min(1).max(200).optional(),
        kind: z.enum(['person', 'place', 'organization']).optional(),
        name: z.string().min(1).max(200).optional(),
        aliases: z.array(z.string().min(1).max(200)).max(16).optional(),
        goal: z.string().max(500).optional(),
        lifecycleStatus: z.enum(['active', 'paused', 'completed', 'archived']).optional(),
        date: z.string().min(1).max(32).optional(),
      })
      .optional(),
    evidence: z.array(quote).min(1).max(4).describe(
      'Quote the complete fact first. Other quotes are context only. For multiple quotes, profile and behavior facts must match one owner quote.',
    ),
  }),
};
export const IntrospectionSchema = z.strictObject({
  curiosities: z.array(introspectionSchemas.curiosities).max(1).default([]),
  scene: introspectionSchemas.scene,
  appraisal: introspectionSchemas.appraisal,
  stances: z.array(introspectionSchemas.stances).max(6),
  expectations: z.array(introspectionSchemas.expectations).max(2),
  settled: z.array(introspectionSchemas.settled).max(8),
  ownerState: introspectionSchemas.ownerState,
  concerns: z.array(introspectionSchemas.concerns).max(2),
  typedFacts: z.array(introspectionSchemas.typedFacts).max(6).optional(),
});
