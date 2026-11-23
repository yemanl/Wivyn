import { z } from 'zod';
import { defineContract } from '../wire/contract.js';

export const PluginIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/);
export const PluginSourceKindSchema = z.enum(['local', 'git', 'claude']);

export const PluginSourceSchema = z.strictObject({
  kind: PluginSourceKindSchema,
  location: z.string().max(4096),
  mode: z.enum(['copy', 'symlink']).optional(),
});
export type PluginSource = z.infer<typeof PluginSourceSchema>;

export const PluginUserConfigFieldSchema = z.strictObject({
  key: z.string().min(1).max(128),
  title: z.string().min(1).max(200),
  description: z.string().max(1000).optional(),
  type: z.enum(['string', 'number', 'boolean']).default('string'),
  sensitive: z.boolean().default(false),
  required: z.boolean().default(false),
  defaultValue: z.string().max(4096).optional(),
  isSet: z.boolean(),
  /** Non-sensitive saved value; omitted when sensitive is true. */
  value: z.string().max(4096).optional(),
});
export type PluginUserConfigField = z.infer<typeof PluginUserConfigFieldSchema>;

export const PluginComponentsSchema = z.strictObject({
  skills: z.array(z.string().max(200)).max(256),
  commands: z.array(z.string().max(200)).max(256),
  mcpServers: z.array(z.string().max(200)).max(64),
  lspServers: z.array(z.string().max(200)).max(64),
});
export type PluginComponents = z.infer<typeof PluginComponentsSchema>;

/** One installed plugin under `~/.wivyn/plugins/<id>`. */
export const PluginInfoSchema = z.strictObject({
  id: PluginIdSchema,
  name: z.string().min(1).max(128),
  displayName: z.string().min(1).max(128),
  version: z.string().max(64).optional(),
  description: z.string().max(2000),
  author: z.string().max(200).optional(),
  homepage: z.string().max(2048).optional(),
  /** Resolved local file path, data URI, or HTTPS URL to the plugin's official icon. */
  icon: z.string().max(65_536).optional(),
  enabled: z.boolean(),
  path: z.string().max(4096),
  source: PluginSourceSchema,
  installedAt: z.string().max(64),
  components: PluginComponentsSchema,
  userConfig: z.array(PluginUserConfigFieldSchema).max(64),
  warnings: z.array(z.string().max(500)).max(32),
});
export type PluginInfo = z.infer<typeof PluginInfoSchema>;

/** Read-only discovery entry from `~/.claude/plugins/installed_plugins.json` for one-click import. */
export const ClaudePluginCandidateSchema = z.strictObject({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(128),
  displayName: z.string().min(1).max(128),
  version: z.string().max(64).optional(),
  description: z.string().max(2000),
  installPath: z.string().max(4096),
  icon: z.string().max(65_536).optional(),
  alreadyImported: z.boolean(),
});
export type ClaudePluginCandidate = z.infer<typeof ClaudePluginCandidateSchema>;

/** Declarative Claude Code-compatible plugins under `~/.wivyn/plugins/`. */
export const plugins = defineContract({
  name: 'plugins',
  methods: {
    list: {
      input: z.strictObject({}),
      output: z.array(PluginInfoSchema).max(256),
    },
    claudeCandidates: {
      input: z.strictObject({}),
      output: z.array(ClaudePluginCandidateSchema).max(256),
    },
    install: {
      input: z.strictObject({
        /** Local directory path, git URL (https://... or github:owner/repo), or Claude plugin installPath. */
        source: z.string().min(1).max(4096),
        kind: PluginSourceKindSchema.optional(),
        mode: z.enum(['copy', 'symlink']).optional(),
        id: PluginIdSchema.optional(),
      }),
      output: PluginInfoSchema,
    },
    setEnabled: {
      input: z.strictObject({
        id: PluginIdSchema,
        enabled: z.boolean(),
      }),
      output: PluginInfoSchema,
    },
    updateConfig: {
      input: z.strictObject({
        id: PluginIdSchema,
        /** Map of userConfig keys to string values; empty string clears the key. */
        values: z.record(z.string().min(1).max(128), z.string().max(4096)),
      }),
      output: PluginInfoSchema,
    },
    remove: {
      input: z.strictObject({
        id: PluginIdSchema,
      }),
      output: z.strictObject({ removed: z.boolean() }),
    },
  },
  events: {
    changed: z.strictObject({}),
  },
});
