import { z } from 'zod';
import { ResidentSettingsSchema } from './inbox.js';
// Utility-process/Main control only; these envelopes are never registered as renderer IPC.
export const DesktopHostRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ channel: z.literal('desktop-host'), id: z.uuid(), kind: z.literal('settings'), input: ResidentSettingsSchema }),
  z.strictObject({ channel: z.literal('desktop-host'), id: z.uuid(), kind: z.literal('notify'), input: z.strictObject({ itemId: z.uuid(), title: z.literal('Wivyn'), body: z.literal('A task update is available.') }) }),
]);
export const DesktopHostReplySchema = z.strictObject({ channel: z.literal('desktop-host-reply'), id: z.uuid(), ok: z.boolean() });
export const DesktopLifecycleSchema = z.strictObject({ channel: z.literal('desktop-lifecycle'), suspended: z.boolean() });
export const DesktopPlatformSchema = z.strictObject({ resident: z.enum(['disabled', 'tray', 'unavailable']), notification: z.enum(['disabled', 'available', 'unsupported', 'permission_denied', 'failed', 'target_unavailable']), navigation: z.uuid().nullable() });
export type DesktopPlatform = z.infer<typeof DesktopPlatformSchema>;
