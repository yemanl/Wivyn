import { z } from 'zod';
import { AdmissionSchema, HealthSchema, SnapshotSchema, SubmissionSchema } from './index.js';

export const DESKTOP_MAX_FRAME_BYTES = 1_048_576;
export const DESKTOP_MAX_PENDING = 32;
const envelope = { schemaVersion: z.literal(1), requestId: SubmissionSchema.shape.requestId };
const empty = z.strictObject({});
export const DesktopRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...envelope, type: z.literal('handshake'), payload: empty }),
  z.strictObject({ ...envelope, type: z.literal('health'), payload: empty }),
  z.strictObject({ ...envelope, type: z.literal('snapshot'), payload: empty }),
  z.strictObject({ ...envelope, type: z.literal('shutdown'), payload: empty }),
  z.strictObject({ ...envelope, type: z.literal('submit'), payload: z.strictObject({
    conversationId: SubmissionSchema.shape.conversationId, message: SubmissionSchema.shape.message,
  }) }),
]);
export type DesktopRequest = z.infer<typeof DesktopRequestSchema>;
export const DesktopErrorCodeSchema = z.enum(['agent_not_configured', 'runtime_unavailable', 'unknown_conversation', 'request_id_conflict', 'internal_error', 'response_too_large']);
export const DesktopResponseSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...envelope, type: z.literal('handshake'), payload: z.strictObject({ protocol: z.literal('wivyn-desktop'), maxFrameBytes: z.literal(DESKTOP_MAX_FRAME_BYTES) }) }),
  z.strictObject({ ...envelope, type: z.literal('health'), payload: HealthSchema }),
  z.strictObject({ ...envelope, type: z.literal('snapshot'), payload: SnapshotSchema }),
  z.strictObject({ ...envelope, type: z.literal('submit'), payload: AdmissionSchema }),
  z.strictObject({ ...envelope, type: z.literal('shutdown'), payload: z.strictObject({ closed: z.literal(true) }) }),
  z.strictObject({ ...envelope, type: z.literal('error'), payload: z.strictObject({ code: DesktopErrorCodeSchema }) }),
]);
export type DesktopResponse = z.infer<typeof DesktopResponseSchema>;
