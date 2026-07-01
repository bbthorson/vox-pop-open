import { lookupLineType } from './lookup.js';
import { getForwardingInstructions, type ForwardingInstructions } from './carrier-codes.js';
import { provisionDedicatedNumber, releaseDedicatedNumber } from './twilio-numbers.js';
import {
    coreApiRequest,
    CoreApiClientError,
    withQuery,
    type CoreApiRequestOptions,
} from './core-api-client.js';
import type { CallForwardingConfig, ConnectorConfigRecord } from 'shared/types/records';

/**
 * Call-forwarding orchestration for the telephony tier. Persists canonical
 * state via HTTP to apps/core-api's **connector-config** control plane (Plan B)
 * — telephony is the `telephony` connector. Does NOT touch Firestore directly
 * (the tier-2 contract per specs/data-separation.md § 5 + telephony's ESLint
 * ban on firebase-admin).
 *
 * Storage shape (core-api `connector_configs/{uid}/items/telephony`):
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

export type ForwardingAuth =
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
 * Every request in this module targets the Vox Pop BFF (`@vox-pop/api`): both
 * the connector-config control plane (`/api/v1/connectors/*`,
 * `/api/v1/system/connectors/*`) and the call-forwarding reverse-index
 * (`/api/v1/call-forwarding/by-*`) migrated off core-api into the BFF in Stream
 * 4 Phase A3 (PRs #687/#692). `ivr-service.ts` still hits the Antiphony platform
 * (`CORE_API_BASE_URL`) for canonical users/prompts/replies, so the split is
 * per-module: this wrapper pins forwarding's calls to `service: 'voxpop'`.
 */
function bffRequest<T = unknown>(
    path: string,
    options: Omit<CoreApiRequestOptions, 'service'>,
): Promise<T> {
    return coreApiRequest<T>(path, { ...options, service: 'voxpop' });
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
        tier: s.tier as 'free' | 'paid',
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

/**
 * Read a user's call-forwarding config via core-api. Returns null on 404.
 */
export async function getForwardingConfig(auth: ForwardingAuth): Promise<CallForwardingConfig | null> {
    const { path, auth: reqAuth } = readConfigRequest(auth);
    try {
        const res = await bffRequest<ConfigEnvelope>(path, { auth: reqAuth });
        return toCallForwardingConfig(res.data);
    } catch (err) {
        if (err instanceof CoreApiClientError && err.status === 404) {
            return null;
        }
        throw err;
    }
}

/**
 * Set up call forwarding for a user. Performs the Twilio line-type lookup,
 * provisions a number if paid tier, then persists the config via the
 * connector-config control plane (user bearer). Verification starts implicitly
 * 'pending' (the mapper's default until the connector reports otherwise).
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

    const res = await bffRequest<ConfigEnvelope>(USER_CONFIG_PATH, {
        method: 'PUT',
        auth: { mode: 'user', bearer },
        body: {
            settings: {
                phoneNumber,
                lineType: lineInfo.lineType,
                carrier: lineInfo.carrier,
                tier,
                voxpopNumber,
                twilioNumberSid,
            },
            enabled: false,
        },
    });

    const instructions = getForwardingInstructions(lineInfo.carrier, voxpopNumber);
    return { config: toCallForwardingConfig(res.data), instructions };
}

/**
 * Remove forwarding config and release the dedicated Twilio number if the user
 * was on the paid tier. Twilio release happens BEFORE the core-api delete so a
 * Twilio failure leaves the canonical record intact for retry.
 */
export async function removeForwarding(bearer: string): Promise<void> {
    const config = await getForwardingConfig({ mode: 'user', bearer });
    if (!config) return;

    if (config.tier === 'paid' && config.twilioNumberSid) {
        await releaseDedicatedNumber(config.twilioNumberSid);
    }

    await bffRequest(USER_CONFIG_PATH, {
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

    await bffRequest(SYSTEM_STATUS_PATH, {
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
        const res = await bffRequest<UidEnvelope>(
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
        const res = await bffRequest<UidEnvelope>(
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
