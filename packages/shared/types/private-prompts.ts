import { z } from 'zod';
import { httpsUrl } from './records';

// ===========================================================================
// Private prompts to one person (docs/decisions/private-prompts.md)
// ===========================================================================

/** An unopened private prompt is deleted after this many days. */
export const PRIVATE_PROMPT_EXPIRY_DAYS = 30;

/** How many private prompts one person can send in a day. */
export const PRIVATE_PROMPTS_PER_DAY = 20;

const IsoDateSchema = z.iso.datetime();

/** One playable recording: the prompt, or the reply to it. */
export const PrivateRecordingSchema = z.object({
  /** The post id. A reply is deleted by it (`DELETE /replies/{replyId}`). */
  id: z.string(),
  /** Signed, and good for an hour. Fetch the prompt again for a fresh one; never store it. */
  audioUrl: httpsUrl(),
  durationMs: z.number().int().min(0).optional(),
  /** Present only when the author allowed transcription and it has finished. */
  transcript: z.string().optional(),
  createdAt: IsoDateSchema,
});
export type PrivateRecording = z.infer<typeof PrivateRecordingSchema>;

/**
 * A private prompt as its author sees it. Nothing here says that the recipient
 * blocked them: a blocked prompt looks like one nobody has opened.
 */
export const PrivatePromptSentViewSchema = z.object({
  id: z.string(),
  /** What the author shares. Opens for the recipient only. */
  link: httpsUrl(),
  text: z.string(),
  recipient: z.object({ did: z.string(), handle: z.string().nullable() }),
  /** Whether both recordings may be transcribed. */
  transcribe: z.boolean(),
  createdAt: IsoDateSchema,
  /** When it is deleted if nobody opens it. Null once opened. */
  expiresAt: IsoDateSchema.nullable(),
  openedAt: IsoDateSchema.nullable(),
  playedAt: IsoDateSchema.nullable(),
  recording: PrivateRecordingSchema.nullable(),
  reply: PrivateRecordingSchema.nullable(),
});
export type PrivatePromptSentView = z.infer<typeof PrivatePromptSentViewSchema>;

/** Who a private prompt is from: all that anyone holding the link may see. */
export const PrivatePromptSenderSchema = z.object({
  name: z.string(),
  handle: z.string().nullable(),
});
export type PrivatePromptSender = z.infer<typeof PrivatePromptSenderSchema>;

/** A private prompt as the person it is for sees it, once signed in. */
export const PrivatePromptReceivedViewSchema = z.object({
  sender: PrivatePromptSenderSchema,
  text: z.string(),
  transcribe: z.boolean(),
  createdAt: IsoDateSchema,
  recording: PrivateRecordingSchema.nullable(),
  /** Their own reply. One at a time: delete it to record another. */
  reply: PrivateRecordingSchema.nullable(),
});
export type PrivatePromptReceivedView = z.infer<typeof PrivatePromptReceivedViewSchema>;
