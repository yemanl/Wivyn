import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { FileSkillSchema } from './models.js';
/** File Skills in `~/.wivyn/skills`; instructions are read only on request. */
export const skills = defineContract({
  name: 'skills',
  methods: {
    list: {
      input: z.strictObject({ conversationId: z.string().uuid().optional(), cwd: z.string().optional() }),
      output: z.array(FileSkillSchema).max(256),
    },
    read: {
      input: z.strictObject({ name: z.string().regex(/^[a-zA-Z0-9_:-]{1,120}$/), conversationId: z.string().uuid().optional(), cwd: z.string().optional() }),
      output: FileSkillSchema,
    },
  },
});
