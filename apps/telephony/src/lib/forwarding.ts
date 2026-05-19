import { lookupLineType } from './lookup.js';
import { getForwardingInstructions, type ForwardingInstructions } from './carrier-codes.js';
import { provisionDedicatedNumber, releaseDedicatedNumber } from './twilio-numbers.js';
import { coreApiRequest, CoreApiClientError, withQuery } from './core-api-client.js';
import type { CallForwardingConfig } from 'shared/types/records';

/**
 * Call-forwarding orchestration for the telephony tier. Persists canonical
 * state via HTTP to apps/core-api — does NOT touch Firestore directly (the
 * tier-2 contract per specs/data-separation.md § 5 and apps/telephony's
 * ESLint config which bans firebase-admin imports).
 *
 * Auth dispatch: the call-forwarding read/write functions take a
 * `ForwardingAuth` discriminator. The two modes route to different core-api
 * endpoints:
 *
 *   - `{ mode: 'user', bearer }`   → /api/v1/users/me/call-forwarding/*
 *                                    (user-bearer auth, uid implicit)
 *   - `{ mode: 'system', uid }`    → /api/v1/call-forwarding/by-uid/:uid
 *                                    (system-auth, uid explicit) — used by
 *                                    the SIP verify-callback webhook flow
 *                                    where there is no user bearer.
 *
 * Both backing endpoints call the same `callForwardingService` methods in
 * core-api; the only difference is how the uid is sourced.
 *
 * Functions that don't fit the user/system split:
 *
 *   - `findUserByForwardedPhone` / `findUserByDedicatedNumber` — always
 *     system-auth (no user is logged in when SIP arrives).
 *   - `setupForwarding` / `removeForwarding` — always user-bearer
 *     (initiated by the user from the dashboard).
 */

export type ForwardingAuth =
    | { mode: 'user'; bearer: string }
    | { mode: 'system'; uid: string };

function configPath(auth: ForwardingAuth): string {
    return auth.mode === 'user'
        ? '/api/v1/users/me/call-forwarding'
        : `/api/v1/call-forwarding/by-uid/${encodeURIComponent(auth.uid)}`;
}

function authForRequest(auth: ForwardingAuth) {
    return auth.mode === 'user'
        ? ({ mode: 'user', bearer: auth.bearer } as const)
        : ({ mode: 'system' } as const);
}

interface CallForwardingEnvelope {
    success: boolean;
    data: CallForwardingConfig;
}

interface UidEnvelope {
    success: boolean;
    data: { uid: string };
}

/**
 * Read a user's call-forwarding config via core-api. Returns null on 404.
 */
export async function getForwardingConfig(auth: ForwardingAuth): Promise<CallForwardingConfig | null> {
    try {
        const res = await coreApiRequest<CallForwardingEnvelope>(configPath(auth), {
            auth: authForRequest(auth),
        });
        return res.data;
    } catch (err) {
        if (err instanceof CoreApiClientError && err.status === 404) {
            return null;
        }
        throw err;
    }
}

/**
 * Set up call forwarding for a user. Performs the Twilio line-type lookup,
 * provisions a number if paid tier, then persists the config via core-api.
 * Always runs in user-bearer context (initiated from the dashboard).
 */
export async function setupForwarding(
    bearer: string,
    uid: string,
    phoneNumber: string,
    tier: 'free' | 'paid',
): Promise<{ config: CallForwardingConfig; instructions: ForwardingInstructions }> {
    const lineInfo = await lookupLineType(phoneNumber);

    let voxpopNumber: string;
    let twilioNumberSid: string | null = null;

    if (tier === 'paid') {
        const provisioned = await provisionDedicatedNumber(uid);
        voxpopNumber = provisioned.phoneNumber;
        twilioNumberSid = provisioned.sid;
    } else {
        voxpopNumber = process.env.TWILIO_PHONE_NUMBER || '';
        if (!voxpopNumber) {
            throw new Error('TWILIO_PHONE_NUMBER not configured');
        }
    }

    const inputConfig = {
        phoneNumber,
        lineType: lineInfo.lineType,
        carrier: lineInfo.carrier,
        tier,
        voxpopNumber,
        twilioNumberSid,
        verificationStatus: 'pending' as const,
        verificationAttempts: 0,
        failureReason: null,
        enabled: false,
    };

    const res = await coreApiRequest<CallForwardingEnvelope>(
        '/api/v1/users/me/call-forwarding',
        {
            method: 'POST',
            auth: { mode: 'user', bearer },
            body: inputConfig,
        },
    );

    const instructions = getForwardingInstructions(lineInfo.carrier, voxpopNumber);
    return { config: res.data, instructions };
}

/**
 * Remove forwarding config and release the dedicated Twilio number if
 * the user was on the paid tier. Twilio release happens BEFORE the
 * core-api delete so a Twilio failure leaves the canonical record
 * intact for retry — otherwise the user would have a stranded Twilio
 * number they can no longer manage from the dashboard. (The original
 * apps/web code swallowed this error; PR-E3 closes that orphan-number
 * window.)
 */
export async function removeForwarding(bearer: string): Promise<void> {
    const config = await getForwardingConfig({ mode: 'user', bearer });
    if (!config) return;

    if (config.tier === 'paid' && config.twilioNumberSid) {
        await releaseDedicatedNumber(config.twilioNumberSid);
    }

    await coreApiRequest('/api/v1/users/me/call-forwarding', {
        method: 'DELETE',
        auth: { mode: 'user', bearer },
    });
}

/**
 * Update verification status. Called from both user-bearer (the
 * /verify route initiating a test call) and system-auth (the
 * SIP verify-callback webhook completing the verification) contexts.
 *
 * Sets `lastVerificationAt` and `updatedAt` on every call (the core-api
 * binding does not auto-set these — they're explicit fields on the
 * record). When `attempts` is supplied (only used for `status: 'verifying'`)
 * it's written through as the new `verificationAttempts` count — caller
 * computes `existing + 1` so the rate-limit gate in the route still
 * works.
 */
export async function updateVerificationStatus(
    auth: ForwardingAuth,
    status: 'pending' | 'verifying' | 'verified' | 'failed',
    failureReason?: string,
    attempts?: number,
): Promise<void> {
    const nowIso = new Date().toISOString();
    const updates: Record<string, unknown> = {
        verificationStatus: status,
        lastVerificationAt: nowIso,
        updatedAt: nowIso,
    };

    if (status === 'verified') {
        updates.enabled = true;
        updates.failureReason = null;
    }
    if (status === 'failed' && failureReason) {
        updates.failureReason = failureReason;
    }
    if (attempts !== undefined) {
        updates.verificationAttempts = attempts;
    }

    await coreApiRequest(configPath(auth), {
        method: 'PATCH',
        auth: authForRequest(auth),
        body: updates,
    });
}

/**
 * Find a user by their forwarded phone number (free tier routing).
 * Always system-auth — called from the SIP webhook ingress path.
 */
export async function findUserByForwardedPhone(phoneNumber: string): Promise<string | null> {
    try {
        const res = await coreApiRequest<UidEnvelope>(
            withQuery('/api/v1/call-forwarding/by-phone', { phoneNumber }),
            { auth: { mode: 'system' } },
        );
        return res.data.uid;
    } catch (err) {
        if (err instanceof CoreApiClientError && err.status === 404) {
            return null;
        }
        throw err;
    }
}

/**
 * Find a user by their dedicated VoxPop number (paid tier routing).
 * Always system-auth.
 */
export async function findUserByDedicatedNumber(voxpopNumber: string): Promise<string | null> {
    try {
        const res = await coreApiRequest<UidEnvelope>(
            withQuery('/api/v1/call-forwarding/by-dedicated', { voxpopNumber }),
            { auth: { mode: 'system' } },
        );
        return res.data.uid;
    } catch (err) {
        if (err instanceof CoreApiClientError && err.status === 404) {
            return null;
        }
        throw err;
    }
}
