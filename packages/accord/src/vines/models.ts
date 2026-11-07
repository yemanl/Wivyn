import { z } from 'zod';
import { defineContract } from '../contract.js';
import { ComposerValueSchema } from '../composer.js';
import { ModelProbeInputSchema } from '../model-probe.js';
import { ModelInputSchema, ModelSettingsSchema } from '../settings.js';

const conversation = z.strictObject({ conversationId: z.uuid() });

/** Model configuration, probes and each conversation's model. Probe errors use `ModelProbeCode`. */
export const models = defineContract({
  name: 'models',
  methods: {
    settings: { input: z.strictObject({}), output: ModelSettingsSchema },
    save: { input: ModelInputSchema, output: ModelSettingsSchema },
    discover: { input: ModelProbeInputSchema, output: z.array(z.string().min(1).max(200)).max(256) },
    test: { input: ModelProbeInputSchema.refine(value => value.modelId.length > 0), output: z.null() },
    composer: { input: conversation, output: ComposerValueSchema },
    choose: { input: conversation.extend({ modelId: z.string().min(1).max(200), provider: z.string().min(1).max(100).optional() }), output: ComposerValueSchema },
  },
});
