import { z } from 'zod';

// ===========================================================================
// Content reports (docs/moderation.md)
// ===========================================================================

/**
 * Why someone reported something. The ids follow atproto's
 * `com.atproto.moderation.defs#reason*` tokens (`reasonSpam` → `spam`, …), so a
 * report can be handed to an atproto labeler or moderation service later
 * without a lossy mapping. `rude` is atproto's name for harassment and hate.
 */
export const REPORT_REASONS = ['spam', 'violation', 'misleading', 'sexual', 'rude', 'other'] as const;
export const ReportReasonSchema = z.enum(REPORT_REASONS);
export type ReportReason = z.infer<typeof ReportReasonSchema>;

/** What a reporter sees for each reason. One place, so the form and the admin queue agree. */
export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  spam: 'Spam',
  rude: 'Harassment or hate',
  sexual: 'Unwanted sexual content',
  violation: 'Illegal, or breaks the rules',
  misleading: 'Misleading or impersonation',
  other: 'Something else',
};

/** What can be reported. Prompts only for now: replies are private to the prompt's owner. */
export const ReportSubjectTypeSchema = z.enum(['prompt']);
export type ReportSubjectType = z.infer<typeof ReportSubjectTypeSchema>;

export const REPORT_DETAILS_MAX_LENGTH = 1000;

/** `POST /api/v1/reports` — public and anonymous. */
export const CreateReportRequestSchema = z.strictObject({
  subjectType: ReportSubjectTypeSchema,
  subjectId: z.string().min(1).max(128),
  reason: ReportReasonSchema,
  /** Free text, optional. Trimmed; the BFF stores an empty string as none. */
  details: z.string().trim().max(REPORT_DETAILS_MAX_LENGTH).optional(),
});
export type CreateReportRequest = z.infer<typeof CreateReportRequestSchema>;
