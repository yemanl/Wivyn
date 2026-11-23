import { z } from 'zod';

const proposalText = z.string().min(1).max(4000);

const proposalQuote = z.strictObject({
  requestId: z.string().min(1),
  role: z.enum(['owner', 'wivyn']),
  text: proposalText,
});

const proposalLink = z.strictObject({
  to: z.string().min(1),
  kind: z.enum(['evokes', 'caused_by', 'refines', 'contradicts', 'relates_to']),
});

export const MemoryProposalSchema = z.strictObject({
  op: z.enum(['add', 'supersede']),
  target: z.string().min(1).optional(),
  kind: z.enum(['episode', 'concept', 'belief', 'procedure']),
  title: proposalText,
  content: proposalText,
  whenToRecall: proposalText,
  source: z.enum(['told', 'observed', 'inferred']),
  confidence: z.number().int().min(1).max(3),
  evidence: z.array(proposalQuote).min(1).max(8),
  triggers: z.array(proposalText).max(8).default([]),
  links: z.array(proposalLink).max(8).default([]),
});

export const ReflectionProposalSchema = MemoryProposalSchema.omit({
  source: true,
  evidence: true,
}).extend({
  episodes: z.array(z.string().min(1)).min(1).max(40),
});

export type MemoryProposal = z.input<typeof MemoryProposalSchema>;
