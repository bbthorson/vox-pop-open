import { CallForwardingConfigSchema, withNumberKind } from '@vox-pop/shared/types/records';
import { z } from 'zod';

/**
 * Call-forwarding wire shapes and the pure logic of the setup wizard.
 *
 * The config shape is **picked from the canonical record schema** rather than
 * restated: `CallForwardingConfigSchema` in `@vox-pop/shared/types/records` is
 * what telephony's `toCallForwardingConfig` produces, so picking keeps the
 * fields and the `verificationStatus` enum in lockstep with it for free.
 *
 * The pick is also load-bearing in the other direction: it drops `createdAt`,
 * `updatedAt` and `lastVerificationAt`. Those are `TimestampSchema`,
 * which is strict about the shapes it accepts, and this screen renders none of
 * them — parsing them would be taking on a failure mode for no display value.
 * Zod strips unknown keys, so they arrive and are quietly discarded.
 *
 * Pure by construction (no `telephonyClient`, no `react-native`) so vitest can
 * reach it.
 */

// Preprocessed so a response from a telephony deploy that predates the
// `tier` → `numberKind` rename still parses: `withNumberKind` fills the new
// field from the old one. Drops with the rename's follow-up migration.
export const ForwardingConfigSchema = z.preprocess(
    withNumberKind,
    CallForwardingConfigSchema.pick({
        phoneNumber: true,
        lineType: true,
        carrier: true,
        numberKind: true,
        voxpopNumber: true,
        verificationStatus: true,
        verificationAttempts: true,
        failureReason: true,
        enabled: true,
    }),
);
export type ForwardingConfig = z.infer<typeof ForwardingConfigSchema>;

/**
 * Carrier-specific setup steps, generated server-side from the Twilio line
 * lookup (telephony's `carrier-codes.ts`).
 *
 * **Only ever returned by `POST /users/me/call-forwarding`.** There is no
 * endpoint that re-derives them for an existing config, so a user who sets
 * forwarding up and comes back later gets the config without the steps — which
 * the screen has to render for rather than assume away.
 */
export const ForwardingInstructionsSchema = z.object({
    carrier: z.object({ id: z.string(), name: z.string() }).nullable(),
    steps: z.array(z.string()).default([]),
    isKnownCarrier: z.boolean().default(false),
});
export type ForwardingInstructions = z.infer<typeof ForwardingInstructionsSchema>;

export const ForwardingSetupSchema = z.object({
    config: ForwardingConfigSchema,
    instructions: ForwardingInstructionsSchema,
});
export type ForwardingSetup = z.infer<typeof ForwardingSetupSchema>;

/** `GET /users/me/phone-lookup` — a Twilio Lookup v2 passthrough. */
export const PhoneLookupSchema = z.object({
    lineType: z.string().nullable().default(null),
    carrier: z.string().nullable().default(null),
});
export type PhoneLookup = z.infer<typeof PhoneLookupSchema>;

// ---------------------------------------------------------------------------
// Wizard state
// ---------------------------------------------------------------------------

/**
 * Where the setup wizard is.
 *
 * Split by *who owns the value*: `idle`/`instructions`/`verifying`/`verified`/
 * `failed` are all derivable from the server's config (see
 * {@link forwardingStepFor}), while `phone-input` and `tier-select` exist only
 * between "the user tapped Set up" and "a config exists". That is why the
 * screen holds an override rather than a full local copy of the machine — the
 * server is the authority for every step that outlives a render.
 */
export type ForwardingStep =
    | 'idle'
    | 'phone-input'
    | 'tier-select'
    | 'instructions'
    | 'verifying'
    | 'verified'
    | 'failed';

/**
 * The step a given config puts the user on. Mirrors apps/web's mount logic in
 * `CallForwardingSetup`, extracted so it is testable and so both the initial
 * render and every poll response go through the same rule.
 *
 * Note `verified` requires `enabled` as well as the status: a verified config
 * that has been disabled is not actively forwarding, and saying so would be a
 * lie about where the user's calls are going.
 */
export function forwardingStepFor(config: ForwardingConfig | null): ForwardingStep {
    if (!config) return 'idle';
    if (config.verificationStatus === 'verified' && config.enabled) return 'verified';
    if (config.verificationStatus === 'failed') return 'failed';
    if (config.verificationStatus === 'verifying') return 'verifying';
    return 'instructions';
}

/** How often to re-read the config while a verification call is in flight. */
export const VERIFICATION_POLL_MS = 3_000;

/**
 * How long to keep polling before calling it a failure.
 *
 * The carrier — not our code — decides whether the test call ever forwards, and
 * a carrier that silently doesn't will leave the config on `verifying` forever.
 * Matches apps/web's budget.
 */
export const VERIFICATION_TIMEOUT_MS = 60_000;

/** Whether a verification started at `startedAt` has outlived its budget. */
export function isVerificationTimedOut(startedAt: number | null, now: number): boolean {
    if (startedAt == null) return false;
    return now - startedAt > VERIFICATION_TIMEOUT_MS;
}

/**
 * Progress-rail position per step, 0–100. Same values as apps/web so the two
 * flows feel like the same flow.
 */
export const STEP_PROGRESS: Record<ForwardingStep, number> = {
    idle: 0,
    'phone-input': 20,
    'tier-select': 40,
    instructions: 60,
    verifying: 80,
    verified: 100,
    failed: 80,
};

/**
 * The server's ceiling on verification attempts, mirrored so the UI can stop
 * offering a retry that would only come back a 429.
 * (`MAX_VERIFICATION_ATTEMPTS` in telephony's `call-forwarding.ts`.)
 */
export const MAX_VERIFICATION_ATTEMPTS = 5;

/** Whether another verification attempt is still allowed. */
export function canRetryVerification(config: ForwardingConfig | null): boolean {
    if (!config) return false;
    return config.verificationAttempts < MAX_VERIFICATION_ATTEMPTS;
}
