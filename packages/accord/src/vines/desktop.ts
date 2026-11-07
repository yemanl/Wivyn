import { z } from 'zod';
import { defineContract } from '../contract.js';
import { ConversationProjectSchema } from '../conversation.js';
import { OpenLinkRequestSchema } from '../open-link.js';

/**
 * Implemented by Main, not Heartwood: what needs Electron. `openLink` errors: `invalid_link` (neither a web address
 * nor a file path), `file_unavailable` (not an existing regular file), `open_failed`. A relative path is read from
 * `cwd`, the conversation's project, or from home when it has none.
 */
export const desktop = defineContract({
  name: 'desktop',
  methods: {
    chooseDirectory: { input: z.strictObject({ defaultPath: ConversationProjectSchema.shape.cwd.optional() }), output: ConversationProjectSchema.shape.cwd.nullable() },
    openLink: { input: OpenLinkRequestSchema.extend({ cwd: ConversationProjectSchema.shape.cwd.nullable() }), output: z.null() },
  },
});
