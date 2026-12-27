import { z } from 'zod';
import { MemoryProposalSchema } from '../../runtime/mind-schemas.js';
const text = z.string().min(1).max(4000);
const ordinal = z.union([z.literal(-2), z.literal(-1), z.literal(0), z.literal(1), z.literal(2)]);
const quoteText = z.string().min(1).max(4000).refine(value => value.trim().length > 0 && /[\p{L}\p{N}]/u.test(value), { message: 'substantive_quote_required' });
const quote = z.strictObject({ requestId: text, role: z.enum(['owner', 'wivyn']), text: quoteText });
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
  episodes: MemoryProposalSchema.pick({
    title: true,
    content: true,
    whenToRecall: true,
    triggers: true,
    evidence: true,
  }),
  facts: MemoryProposalSchema.extend({ kind: z.enum(['concept', 'belief', 'procedure']) }),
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
  used: z.string().min(1).max(200),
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
    evidence: z.array(quote).min(1).max(4),
  }),
};
export const IntrospectionSchema = z.strictObject({
  curiosities: z.array(introspectionSchemas.curiosities).max(1).default([]),
  scene: introspectionSchemas.scene,
  appraisal: introspectionSchemas.appraisal,
  episodes: z.array(introspectionSchemas.episodes).max(2),
  facts: z.array(introspectionSchemas.facts).max(4),
  stances: z.array(introspectionSchemas.stances).max(6),
  expectations: z.array(introspectionSchemas.expectations).max(2),
  settled: z.array(introspectionSchemas.settled).max(8),
  ownerState: introspectionSchemas.ownerState,
  concerns: z.array(introspectionSchemas.concerns).max(2),
  used: z.array(introspectionSchemas.used).max(72),
  typedFacts: z.array(introspectionSchemas.typedFacts).max(6).optional(),
});
