import { legacyTierFor, type NumberKind } from '@vox-pop/shared/types/records';
import { ApiError } from '@/lib/api-error';
import { telephonyClient } from '@/lib/telephony-client';
import {
    ForwardingConfigSchema,
    ForwardingInstructionsSchema,
    ForwardingSetupSchema,
    PhoneLookupSchema,
    type ForwardingConfig,
    type ForwardingInstructions,
    type ForwardingSetup,
    type PhoneLookup,
} from './call-forwarding-wire';

/**
 * Call-forwarding service — the setup wizard's four calls.
 *
 * These go to **apps/telephony**, not the BFF: forwarding is a tier-2 concern
 * (`specs/data-separation.md` § 5) and telephony owns the Twilio side of it —
 * the line lookup, the number provisioning, and the test call. Telephony
 * persists the canonical config back through the BFF's connector control plane
 * itself, so there is nothing for this client to write twice.
 *
 * This is `telephony-client.ts`'s first consumer; the client shipped with the
 * Phase-0 scaffold ahead of a screen to use it.
 */

/**
 * The viewer's forwarding config, or `null` when none is set up.
 *
 * The route answers **404** for "not configured", which is a normal state
 * rather than an error — the whole wizard exists to move a user out of it — so
 * it is translated to null here instead of thrown at the screen. Every other
 * status still throws.
 */
export async function fetchForwardingConfig(): Promise<ForwardingConfig | null> {
    try {
        const data = await telephonyClient.getData<unknown>('/users/me/call-forwarding');
        return ForwardingConfigSchema.parse(data);
    } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
    }
}

/**
 * The carrier steps for the viewer's existing config.
 *
 * `setupForwarding` returns these once, and nothing persists them — so this is
 * how a returning user gets the dial codes back. Same `null`-on-404 contract as
 * the config read, and for the same reason: no config is not an error.
 */
export async function fetchForwardingInstructions(): Promise<ForwardingInstructions | null> {
    try {
        const data = await telephonyClient.getData<unknown>(
            '/users/me/call-forwarding/instructions',
        );
        return ForwardingInstructionsSchema.parse(data);
    } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
    }
}

/**
 * Twilio's view of a number: line type and carrier.
 *
 * Run before setup so the user is told which carrier we matched — the setup
 * steps they get next are carrier-specific, and a wrong match is much easier to
 * spot as a name than as a wrong USSD code.
 */
export async function lookupPhone(e164: string): Promise<PhoneLookup> {
    const data = await telephonyClient.getData<unknown>(
        `/users/me/phone-lookup?phone=${encodeURIComponent(e164)}`,
    );
    return PhoneLookupSchema.parse(data);
}

/**
 * Create the forwarding config and get back the carrier-specific steps.
 *
 * `numberKind: 'dedicated'` provisions a real, billable Twilio number — see
 * `DEDICATED_NUMBERS_ENABLED` in `@vox-pop/shared/types/channels` for the
 * kill-switch that is currently keeping that path closed on both clients and on
 * the service.
 */
export async function setupForwarding(
    e164: string,
    numberKind: NumberKind,
): Promise<ForwardingSetup> {
    const data = await telephonyClient.postData<unknown>('/users/me/call-forwarding', {
        phoneNumber: e164,
        numberKind,
        // The old name, for a telephony deploy that predates the rename.
        tier: legacyTierFor(numberKind),
    });
    return ForwardingSetupSchema.parse(data);
}

/**
 * Place the test call that proves the carrier is actually forwarding.
 *
 * Returns as soon as the call is placed; the *result* arrives asynchronously
 * via telephony's SIP callback, which is why the caller then polls the config.
 */
export async function startVerification(): Promise<void> {
    await telephonyClient.postData<unknown>('/users/me/call-forwarding/verify');
}

/** Remove forwarding, releasing a dedicated number if one was provisioned. */
export async function removeForwarding(): Promise<void> {
    // 204 No Content — `delete` rather than `deleteData`, since there is no
    // envelope to unwrap and `unwrapEnvelope` would throw on the empty body.
    await telephonyClient.delete<null>('/users/me/call-forwarding');
}
