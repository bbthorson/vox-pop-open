import { lookupLineType } from './lookup.js';
import { getForwardingInstructions, type ForwardingInstructions } from './carrier-codes.js';
import { provisionDedicatedNumber, releaseDedicatedNumber } from './twilio-numbers.js';
import { apiRequest, ApiClientError, withQuery } from './api-client.js';
import { logger } from './logger.js';
import { legacyTierFor, numberKindOf, type CallForwardingConfig, type ConnectorConfigRecord, type NumberKind } from 'shared/types/records';

/**
 * Call-forwarding orchestration for the telephony tier. Persists canonical
 * state via HTTP to the Vox Pop BFF's **connector-config** control plane
 * (Plan B) — telephony is the `telephony` connector. Does NOT touch the
 * database directly (the tier-2 contract per specs/data-separation.md § 5 + telephony's
 * ESLint ban on firebase-admin).
 *
 * Storage shape (`connector_configs/{uid}/items/telephony`):
 *   - `settings`  — the call-forwarding fields (phone, tier, voxpop number, …).
 *     User-writable via the control plane.
 *   - `status`    — connector-reported verification lifecycle. NOT user-writable
 *     (a user must not fake 'verified'); written only via the system-auth
 *     status-report endpoint. `status.data` carries telephony's rich detail
 *     (verificationStatus / attempts / failureReason).
 *   - `enabled`   — forwarding active flag.
 *
 * This module maps between that envelope and the `CallForwardingConfig` shape
 * the telephony routes/webhooks still consume.
 *
 * Auth dispatch (config reads):
 *   - `{ mode: 'user', bearer }` → GET /api/v1/connectors/telephony/config
 *     (user bearer; uid implicit).
 *   - `{ mode: 'system', uid }`  → GET /api/v1/system/connectors/telephony/config?ownerId=
 *     (system-auth; uid explicit) — the SIP verify-callback has no user bearer.
 *
 * Status writes always go through the system-auth status-report endpoint with an
 * explicit uid — status is connector-owned regardless of what triggered the
 * change. The reverse-index lookups (by-phone/by-dedicated) are always
 * system-auth (no user is logged in when SIP arrives).
 *
 * See `specs/plan-b-connector-boundaries.md` and
 * `specs/connector-ingestion-contract.md`.
 */

const CONNECTOR_TYPE = 'telephony';
const USER_CONFIG_PATH = `/api/v1/connectors/${CONNECTOR_TYPE}/config`;
const SYSTEM_CONFIG_PATH = `/api/v1/system/connectors/${CONNECTOR_TYPE}/config`;
const SYSTEM_STATUS_PATH = `/api/v1/system/connectors/${CONNECTOR_TYPE}/status`;
const SYSTEM_ROUTING_PATH = `/api/v1/system/connectors/${CONNECTOR_TYPE}/routing`;

type ForwardingAuth =
    | { mode: 'user'; bearer: string }
    | { mode: 'system'; uid: string };

interface ConfigEnvelope {
    success: boolean;
    data: ConnectorConfigRecord;
}

interface UidEnvelope {
    success: boolean;
    data: { uid: string };
}

/**
 * Map a connector-config record onto the `CallForwardingConfig` shape the
 * telephony routes consume. Verification detail lives in `status.data`; the
 * defaults mirror a freshly-created config (no verification run yet).
 */
function toCallForwardingConfig(rec: ConnectorConfigRecord): CallForwardingConfig {
    const s = (rec.settings ?? {}) as Record<string, unknown>;
    const d = (rec.status?.data ?? {}) as Record<string, unknown>;
    return {
        phoneNumber: s.phoneNumber as string,
        lineType: (s.lineType as string | null) ?? null,
        carrier: (s.carrier as string | null) ?? null,
        // Rows written before the rename carry only `tier`; `numberKindOf` reads
        // either. `tier` is still returned for clients that predate the rename.
        numberKind: numberKindOf(s),
        tier: legacyTierFor(numberKindOf(s)),
        voxpopNumber: s.voxpopNumber as string,
        twilioNumberSid: (s.twilioNumberSid as string | null) ?? null,
        verificationStatus: (d.verificationStatus as CallForwardingConfig['verificationStatus']) ?? 'pending',
        verificationAttempts: (d.verificationAttempts as number) ?? 0,
        lastVerificationAt: d.lastVerificationAt as CallForwardingConfig['lastVerificationAt'],
        failureReason: (d.failureReason as string | null) ?? null,
        enabled: rec.enabled,
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
    };
}

function readConfigRequest(auth: ForwardingAuth) {
    return auth.mode === 'user'
        ? { path: USER_CONFIG_PATH, auth: { mode: 'user', bearer: auth.bearer } as const }
        : {
              path: withQuery(SYSTEM_CONFIG_PATH, { ownerId: auth.uid }),
              auth: { mode: 'system' } as const,
          };
}

/** The viewer facts telephony needs from the BFF: who they are, what they pay for. */
export interface ResolvedViewer {
    uid: string;
    /**
     * Account tier from `ProfileViewSelfSchema`. Absent on legacy docs, which
     * the shared schema documents as "treat missing as free" — so this
     * normalises to `'free'` rather than staying optional. Fail-closed is the
     * right default for a gate that guards recurring spend.
     */
    tier: 'free' | 'creator_pro';
}

/**
 * Resolve the viewer's uid and tier from their bearer, by asking the BFF.
 *
 * Telephony cannot verify the token itself (no verification key — see
 * `middleware/user-bearer.ts`), and it must NOT accept a uid supplied by the
 * caller: `updateVerificationStatus` below writes connector status with SYSTEM
 * auth and an explicit `ownerId`, so a client-chosen uid would let any signed-in
 * user mark someone else's forwarding `verified` + `enabled`. The BFF does
 * verify the token, so asking it is the only way to get a uid we can trust.
 *
 * The same reasoning covers `tier`: the phone-ingress gate decides whether to
 * spend money, so it cannot read the tier from anything the caller sends. It
 * rides along on this call for free — `GET /users/me` already returns the whole
 * self profile, and the tier was previously parsed and dropped on the floor.
 *
 * Returns null when the token is valid but no profile exists yet (signed in,
 * not onboarded) — `GET /users/me` models that as 200-with-null, not 404. An
 * invalid/expired token surfaces as `ApiClientError` with status 401.
 */
export async function resolveViewer(bearer: string): Promise<ResolvedViewer | null> {
    const res = await apiRequest<{
        success: boolean;
        data: { id: string; tier?: 'free' | 'creator_pro' } | null;
    }>('/api/v1/users/me', { auth: { mode: 'user', bearer } });
    const profile = res.data;
    if (!profile?.id) return null;
    return { uid: profile.id, tier: profile.tier ?? 'free' };
}

/**
 * Read a user's call-forwarding config via the BFF. Returns null on 404.
 */
export async function getForwardingConfig(auth: ForwardingAuth): Promise<CallForwardingConfig | null> {
    const { path, auth: reqAuth } = readConfigRequest(auth);
    try {
        const res = await apiRequest<ConfigEnvelope>(path, { auth: reqAuth });
        return toCallForwardingConfig(res.data);
    } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
            return null;
        }
        throw err;
    }
}

/**
 * Set up call forwarding for a user. Performs the Twilio line-type lookup,
 * provisions a number if paid tier, then persists the config.
 *
 * ## Why this write is system-auth, not the user's bearer
 *
 * It used to `PUT /api/v1/connectors/telephony/config` with the user's bearer,
 * which made the whole settings blob — `phoneNumber`, `voxpopNumber`, `tier`,
 * `twilioNumberSid` — a thing the user could write directly with curl. Those
 * four decide where a phone call goes and what gets spent: `phoneNumber` is
 * what `GET /call-forwarding/by-phone` resolves, so writing another user's
 * forwarded number into your own config takes delivery of their inbound calls.
 *
 * None of them was ever user input. The user types a phone number at this
 * route; everything persisted below is *derived* — by the Twilio line-type
 * lookup, or by provisioning. So they are written the same way `status` is:
 * system-auth, with an explicit ownerId, on a path a browser cannot reach.
 *
 * `uid` comes from `resolveViewer` (the BFF's view of the bearer), never from
 * the request — the same rule `updateVerificationStatus` carries, and for the
 * same reason: this write now decides routing for the uid it names.
 *
 * The routing endpoint is an upsert, so this is still one round trip.
 * Verification starts implicitly 'pending' (the mapper's default until the
 * connector reports otherwise).
 */
export async function setupForwarding(
    bearer: string,
    uid: string,
    phoneNumber: string,
    numberKind: NumberKind,
): Promise<{ config: CallForwardingConfig; instructions: ForwardingInstructions }> {
    const lineInfo = await lookupLineType(phoneNumber);

    let voxpopNumber: string;
    let twilioNumberSid: string | null = null;

    if (numberKind === 'dedicated') {
        const provisioned = await provisionDedicatedNumber(uid);
        voxpopNumber = provisioned.phoneNumber;
        twilioNumberSid = provisioned.sid;
    } else {
        voxpopNumber = process.env.TWILIO_PHONE_NUMBER || '';
        if (!voxpopNumber) {
            throw new Error('TWILIO_PHONE_NUMBER not configured');
        }
    }

    let res: ConfigEnvelope;
    try {
        res = await apiRequest<ConfigEnvelope>(SYSTEM_ROUTING_PATH, {
            method: 'PUT',
            auth: { mode: 'system' },
            body: {
                ownerId: uid,
                settings: {
                    phoneNumber,
                    lineType: lineInfo.lineType,
                    carrier: lineInfo.carrier,
                    numberKind,
                    // Written alongside `numberKind` until the follow-up migration:
                    // the BFF's unique index on dedicated numbers is still scoped on
                    // `tier`, and a BFF that predates the rename reads only `tier`.
                    tier: legacyTierFor(numberKind),
                    voxpopNumber,
                    twilioNumberSid,
                },
            },
        });
    } catch (err) {
        if (twilioNumberSid) {
            await releaseDedicatedNumber(twilioNumberSid, uid).catch((releaseErr) => {
                logger.error(
                    { err: releaseErr, uid, twilioNumberSid },
                    '[forwarding] failed to release provisioned Twilio number after routing persist error',
                );
            });
        }
        throw err;
    }

    const instructions = getForwardingInstructions(lineInfo.carrier, voxpopNumber);
    return { config: toCallForwardingConfig(res.data), instructions };
}

/**
 * Remove forwarding config and release the dedicated Twilio number if the user
 * was on the paid tier. Twilio release happens BEFORE the config delete so a
 * Twilio failure leaves the canonical record intact for retry.
 */
export async function removeForwarding(bearer: string, uid: string): Promise<void> {
    const config = await getForwardingConfig({ mode: 'user', bearer });
    if (!config) return;

    if (config.numberKind === 'dedicated' && config.twilioNumberSid) {
        // The uid is passed through so Twilio's own record of who the number
        // belongs to can be checked before it is released — see
        // `releaseDedicatedNumber`. Belt and braces now that `twilioNumberSid`
        // is connector-written, and the braces that matter for any SID already
        // stored from before it was.
        await releaseDedicatedNumber(config.twilioNumberSid, uid);
    }

    await apiRequest(USER_CONFIG_PATH, {
        method: 'DELETE',
        auth: { mode: 'user', bearer },
    });
}

/**
 * Report verification status. **Always system-auth with an explicit uid** —
 * `status` is connector-owned (a user must not be able to set it), so telephony
 * reports it as a trusted service regardless of whether the trigger was the
 * user's /verify call or the SIP verify-callback webhook.
 *
 * On `verified` the connector also activates forwarding (`enabled: true`) — the
 * sanctioned connector-driven activation. `attempts` is written through when
 * supplied (the /verify rate-limit gate computes `existing + 1`). The coarse
 * generic `state` mirrors the verification lifecycle for the control-plane UI.
 */
export async function updateVerificationStatus(
    uid: string,
    status: 'pending' | 'verifying' | 'verified' | 'failed',
    failureReason?: string,
    attempts?: number,
): Promise<void> {
    const state = status === 'verified' ? 'active' : status === 'failed' ? 'error' : 'pending';

    const data: Record<string, unknown> = {
        verificationStatus: status,
        lastVerificationAt: new Date().toISOString(),
    };
    if (attempts !== undefined) {
        data.verificationAttempts = attempts;
    }
    if (status === 'verified') {
        data.failureReason = null;
    }
    if (status === 'failed' && failureReason) {
        data.failureReason = failureReason;
    }

    const body: Record<string, unknown> = {
        ownerId: uid,
        status: { state, data },
    };
    if (status === 'verified') {
        body.enabled = true;
    }

    await apiRequest(SYSTEM_STATUS_PATH, {
        method: 'POST',
        auth: { mode: 'system' },
        body,
    });
}

/**
 * Find a user by their forwarded phone number (free tier routing).
 * Always system-auth — called from the SIP webhook ingress path.
 */
export async function findUserByForwardedPhone(phoneNumber: string): Promise<string | null> {
    try {
        const res = await apiRequest<UidEnvelope>(
            withQuery('/api/v1/call-forwarding/by-phone', { phoneNumber }),
            { auth: { mode: 'system' } },
        );
        return res.data.uid;
    } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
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
        const res = await apiRequest<UidEnvelope>(
            withQuery('/api/v1/call-forwarding/by-dedicated', { voxpopNumber }),
            { auth: { mode: 'system' } },
        );
        return res.data.uid;
    } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
            return null;
        }
        throw err;
    }
}
