import type { ScreeningRow } from '@/db';
import { toE164 } from './phone';

/**
 * The allowlist form's rules, kept out of the component so they are testable
 * (`vitest.config.ts` cannot reach anything that imports `react-native`).
 *
 * **Pure** — ids and the clock arrive as arguments.
 */

export type ExpiryChoice = 'never' | '1d' | '7d' | '30d';

export const EXPIRY_OPTIONS: readonly { value: ExpiryChoice; label: string }[] = [
    { value: 'never', label: 'Never expires' },
    { value: '1d', label: 'For 24 hours' },
    { value: '7d', label: 'For 7 days' },
    { value: '30d', label: 'For 30 days' },
];

const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRY_DAYS: Record<Exclude<ExpiryChoice, 'never'>, number> = { '1d': 1, '7d': 7, '30d': 30 };

/** Matches `ScreeningRuleInputSchema.label`'s `.max(120)`. */
export const LABEL_MAX = 120;

export interface ScreeningFormInput {
    number: string;
    label: string;
    action: 'allow' | 'screen';
    expiry: ExpiryChoice;
}

export type BuildRuleResult =
    | { ok: true; rule: ScreeningRow }
    | { ok: false; error: string };

/**
 * Turn the form into the `ScreeningRow` the cache stores and the outbox sends.
 *
 * Refuses a number that cannot be put in E.164 rather than saving it: the BFF
 * would reject it with a 400 on flush, and a queued write that can never succeed
 * is a stuck row the user has to find on the sync screen.
 */
export function buildRule(
    input: ScreeningFormInput,
    ctx: { id: string; ownerId: string; now: number; callingCode?: string },
): BuildRuleResult {
    const e164 = toE164(input.number, ctx.callingCode);
    if (!e164) {
        return { ok: false, error: 'Enter a full phone number, including the area code.' };
    }
    const label = input.label.trim();
    if (label.length > LABEL_MAX) {
        return { ok: false, error: `Keep the label under ${LABEL_MAX} characters.` };
    }
    return {
        ok: true,
        rule: {
            id: ctx.id,
            owner_id: ctx.ownerId,
            e164,
            label: label === '' ? null : label,
            action: input.action,
            source: 'manual',
            expires_at: input.expiry === 'never' ? null : ctx.now + EXPIRY_DAYS[input.expiry] * DAY_MS,
            created_at: ctx.now,
            updated_at: ctx.now,
        },
    };
}

/** One-line description of when a rule stops applying, for the list row. */
export function describeExpiry(expiresAt: number | null, now: number): string | null {
    if (expiresAt == null) return null;
    const remaining = expiresAt - now;
    if (remaining <= 0) return 'Expired';
    const hours = Math.ceil(remaining / (60 * 60 * 1000));
    if (hours < 24) return `Expires in ${hours}h`;
    return `Expires in ${Math.ceil(remaining / DAY_MS)}d`;
}
