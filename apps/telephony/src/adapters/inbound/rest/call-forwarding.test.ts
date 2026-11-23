import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TierRequiredErrorSchema } from 'shared/types/features';
import type { CallForwardingConfig } from 'shared/types/records';

vi.mock('../../../lib/forwarding.js', () => ({
    getForwardingConfig: vi.fn(),
    setupForwarding: vi.fn(),
    removeForwarding: vi.fn(),
    updateVerificationStatus: vi.fn(),
    resolveViewer: vi.fn(),
}));

vi.mock('../../../lib/twilio-numbers.js', () => ({
    placeVerificationCall: vi.fn(),
}));

// The rate-limit middleware asks the BFF over `apiRequest`. Mocked so these
// tests are deterministic — an unmocked call would reach the network, fail, and
// fail open, which passes for the wrong reason.
vi.mock('../../../lib/api-client.js', async (orig) => {
    const actual = await orig<typeof import('../../../lib/api-client.js')>();
    return { ...actual, apiRequest: vi.fn(async () => ({ success: true, data: { allowed: true } })) };
});

vi.mock('../../../lib/config.js', () => ({
    getWebBaseUrl: () => 'https://web.test',
    getTelephonyBaseUrl: () => 'https://telephony.test',
}));

const { app } = await import('../../../app.js');
const forwardingMod = await import('../../../lib/forwarding.js');
const twilioNumbersMod = await import('../../../lib/twilio-numbers.js');
const { apiRequest, ApiClientError } = await import('../../../lib/api-client.js');

const bearer = { authorization: 'Bearer user-token' };
const json = { 'content-type': 'application/json' };

const sampleConfig: CallForwardingConfig = {
    phoneNumber: '+15551234567',
    lineType: 'mobile',
    carrier: 'verizon',
    numberKind: 'shared',
    voxpopNumber: '+15558881234',
    twilioNumberSid: null,
    verificationStatus: 'pending',
    verificationAttempts: 0,
    failureReason: null,
    enabled: false,
    createdAt: new Date('2026-08-01T00:00:00.000Z'),
    updatedAt: new Date('2026-08-01T00:00:00.000Z'),
};

beforeEach(() => {
    vi.resetAllMocks();
    // The uid AND tier are resolved from the bearer via the BFF on every write
    // path. Default to a paying account so the existing cases still exercise
    // the happy path; the tier gate has its own describe block below.
    vi.mocked(forwardingMod.resolveViewer).mockResolvedValue({ uid: 'u-1', tier: 'creator_pro' });
    vi.mocked(apiRequest).mockResolvedValue({ success: true, data: { allowed: true } });
});

afterEach(() => {
    vi.resetAllMocks();
});

describe('GET /users/me/call-forwarding', () => {
    it('returns 401 without bearer', async () => {
        const res = await app().request('/users/me/call-forwarding');
        expect(res.status).toBe(401);
    });

    it('returns the config for the bearer-resolved user', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(sampleConfig);
        const res = await app().request('/users/me/call-forwarding', { headers: bearer });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.phoneNumber).toBe('+15551234567');
        expect(forwardingMod.getForwardingConfig).toHaveBeenCalledWith({
            mode: 'user',
            bearer: 'user-token',
        });
    });

    it('returns 404 when no config exists', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        const res = await app().request('/users/me/call-forwarding', { headers: bearer });
        expect(res.status).toBe(404);
    });
});

describe('GET /users/me/call-forwarding/instructions', () => {
    it('returns 401 without bearer', async () => {
        const res = await app().request('/users/me/call-forwarding/instructions');
        expect(res.status).toBe(401);
    });

    it('returns 404 when no config exists', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        const res = await app().request('/users/me/call-forwarding/instructions', {
            headers: bearer,
        });
        expect(res.status).toBe(404);
    });

    it('re-derives the carrier steps from the stored config', async () => {
        // The point of the route: the steps are gone from the client after a
        // reload, but the carrier and the VoxPop number are still on the config,
        // and that is all `getForwardingInstructions` needs.
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(sampleConfig);
        const res = await app().request('/users/me/call-forwarding/instructions', {
            headers: bearer,
        });
        expect(res.status).toBe(200);

        const body = await res.json();
        expect(body.data.isKnownCarrier).toBe(true);
        expect(body.data.carrier.id).toBe('verizon');
        // The dial code carries the user's actual forwarding number.
        expect(body.data.steps.join(' ')).toContain(sampleConfig.voxpopNumber);
    });

    it('falls back to generic steps for an unrecognized carrier', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue({
            ...sampleConfig,
            carrier: 'Some Regional MVNO',
        });
        const res = await app().request('/users/me/call-forwarding/instructions', {
            headers: bearer,
        });

        const body = await res.json();
        expect(body.data.isKnownCarrier).toBe(false);
        expect(body.data.carrier).toBeNull();
        expect(body.data.steps.length).toBeGreaterThan(0);
    });

    it('reads the config with the caller\'s own bearer', async () => {
        // Read-only and uid-free: unlike the write paths there is nothing here
        // that needs the BFF to resolve a uid, so the bearer alone scopes it.
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(sampleConfig);
        await app().request('/users/me/call-forwarding/instructions', { headers: bearer });
        expect(forwardingMod.getForwardingConfig).toHaveBeenCalledWith({
            mode: 'user',
            bearer: 'user-token',
        });
    });
});

describe('POST /users/me/call-forwarding', () => {
    // No `uid` — it is resolved from the bearer, never accepted from the client.
    const body = { phoneNumber: '+15551234567', numberKind: 'shared' };

    it('returns 401 without bearer', async () => {
        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: json,
            body: JSON.stringify(body),
        });
        expect(res.status).toBe(401);
    });

    it('returns 409 when a config already exists', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(sampleConfig);

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify(body),
        });
        expect(res.status).toBe(409);
        expect(forwardingMod.setupForwarding).not.toHaveBeenCalled();
    });

    it('calls setupForwarding and returns the config', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        vi.mocked(forwardingMod.setupForwarding).mockResolvedValue({
            config: sampleConfig,
            instructions: { carrier: null, steps: [], isKnownCarrier: false },
        });

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify(body),
        });

        expect(res.status).toBe(200);
        expect(forwardingMod.setupForwarding).toHaveBeenCalledWith(
            'user-token',
            'u-1',
            '+15551234567',
            'shared',
        );
    });

    it('returns 400 on invalid input', async () => {
        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ phoneNumber: 'invalid', numberKind: 'shared' }),
        });
        expect(res.status).toBe(400);
    });

    // Regression: the dashboard posts exactly this shape. Requiring `uid` in the
    // body made every real setup attempt 400 once the browser began calling
    // telephony directly (PR-E4).
    it('accepts the body the browser actually sends (no uid)', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        vi.mocked(forwardingMod.setupForwarding).mockResolvedValue({
            config: sampleConfig,
            instructions: { carrier: null, steps: [], isKnownCarrier: false },
        });

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ phoneNumber: '+15551234567', numberKind: 'shared' }),
        });

        expect(res.status).toBe(200);
    });

    // Provisioning buys a real recurring Twilio number, so it is off by
    // default and must be refused before any Twilio call is made.
    it('refuses paid tier with 503 while provisioning is disabled', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ phoneNumber: '+15551234567', numberKind: 'dedicated' }),
        });

        expect(res.status).toBe(503);
        expect(forwardingMod.setupForwarding).not.toHaveBeenCalled();
    });

    it('allows paid tier when provisioning is explicitly enabled', async () => {
        vi.stubEnv('TELEPHONY_DEDICATED_NUMBERS_ENABLED', 'true');
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        vi.mocked(forwardingMod.setupForwarding).mockResolvedValue({
            config: sampleConfig,
            instructions: { carrier: null, steps: [], isKnownCarrier: false },
        });

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ phoneNumber: '+15551234567', numberKind: 'dedicated' }),
        });

        expect(res.status).toBe(200);
        expect(forwardingMod.setupForwarding).toHaveBeenCalledWith(
            'user-token',
            'u-1',
            '+15551234567',
            'dedicated',
        );
        vi.unstubAllEnvs();
    });

    // `tier` is the old name for `numberKind`. Clients deployed before the
    // rename still send it, and its 'paid' must still mean a dedicated number —
    // and so still meet the kill-switch.
    it('reads a legacy tier: paid body as a dedicated request', async () => {
        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ phoneNumber: '+15551234567', tier: 'paid' }),
        });

        expect(res.status).toBe(503);
        expect(forwardingMod.setupForwarding).not.toHaveBeenCalled();
    });

    it('rejects a body with neither numberKind nor tier', async () => {
        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ phoneNumber: '+15551234567' }),
        });

        expect(res.status).toBe(400);
        expect(forwardingMod.setupForwarding).not.toHaveBeenCalled();
    });

    // The shared number must stay unaffected by the provisioning kill-switch.
    it('still allows free tier while provisioning is disabled', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        vi.mocked(forwardingMod.setupForwarding).mockResolvedValue({
            config: sampleConfig,
            instructions: { carrier: null, steps: [], isKnownCarrier: false },
        });

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ phoneNumber: '+15551234567', numberKind: 'shared' }),
        });

        expect(res.status).toBe(200);
    });

    // A uid in the body must not reach setupForwarding — it is ignored in
    // favour of the bearer-resolved one.
    it('ignores a client-supplied uid', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        vi.mocked(forwardingMod.setupForwarding).mockResolvedValue({
            config: sampleConfig,
            instructions: { carrier: null, steps: [], isKnownCarrier: false },
        });

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ uid: 'victim', phoneNumber: '+15551234567', numberKind: 'shared' }),
        });

        expect(res.status).toBe(200);
        expect(forwardingMod.setupForwarding).toHaveBeenCalledWith(
            'user-token',
            'u-1',
            '+15551234567',
            'shared',
        );
    });
});

describe('DELETE /users/me/call-forwarding', () => {
    it('returns 401 without bearer', async () => {
        const res = await app().request('/users/me/call-forwarding', { method: 'DELETE' });
        expect(res.status).toBe(401);
    });

    it('calls removeForwarding and returns 204', async () => {
        vi.mocked(forwardingMod.removeForwarding).mockResolvedValue(undefined);
        const res = await app().request('/users/me/call-forwarding', {
            method: 'DELETE',
            headers: bearer,
        });
        expect(res.status).toBe(204);
        // The uid comes from `resolveViewer` (the BFF's view of the bearer),
        // never the request — it decides which Twilio number may be released.
        expect(forwardingMod.removeForwarding).toHaveBeenCalledWith('user-token', 'u-1');
    });
});

/**
 * The two guards added by launch audit blocker 6, on the route that spends the
 * most per request: a billed outbound PSTN call to a number the caller chose.
 */
describe('POST /users/me/call-forwarding/verify — spend guards', () => {
    const post = () =>
        app().request('/users/me/call-forwarding/verify', { method: 'POST', headers: bearer });

    it('refuses a destination outside the allowed calling codes, before Twilio', async () => {
        // International revenue-share fraud: point our outbound leg at a
        // premium-rate range you control and take a cut of the bill. The
        // feature working as designed is the exploit, so the check is a
        // destination allowlist and it runs before anything is billed.
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue({
            ...sampleConfig,
            phoneNumber: '+252611234567',
        });

        const res = await post();

        expect(res.status).toBe(400);
        expect(twilioNumbersMod.placeVerificationCall).not.toHaveBeenCalled();
        // And no status write either — the config is left exactly as it was.
        expect(forwardingMod.updateVerificationStatus).not.toHaveBeenCalled();
    });

    it('429s when the rate limit is spent, without placing a call', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(sampleConfig);
        vi.mocked(apiRequest).mockRejectedValue(
            new ApiClientError(429, '/api/v1/system/rate-limit/check', 'rate limited'),
        );

        const res = await post();

        expect(res.status).toBe(429);
        expect((await res.json()).error.code).toBe('RATE_LIMITED');
        expect(twilioNumbersMod.placeVerificationCall).not.toHaveBeenCalled();
    });
});

// This route takes no body — the dashboard calls it bodyless. Every request
// below omits one deliberately; sending `{ uid }` used to be mandatory.
describe('POST /users/me/call-forwarding/verify', () => {
    it('returns 401 without bearer', async () => {
        const res = await app().request('/users/me/call-forwarding/verify', {
            method: 'POST',
        });
        expect(res.status).toBe(401);
    });

    it('returns 404 if no config exists', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(null);
        const res = await app().request('/users/me/call-forwarding/verify', {
            method: 'POST',
            headers: bearer,
        });
        expect(res.status).toBe(404);
    });

    it('returns 409 if already verified', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue({
            ...sampleConfig,
            verificationStatus: 'verified',
        });
        const res = await app().request('/users/me/call-forwarding/verify', {
            method: 'POST',
            headers: bearer,
        });
        expect(res.status).toBe(409);
    });

    it('places a verification call and updates status to verifying', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(sampleConfig);
        vi.mocked(twilioNumbersMod.placeVerificationCall).mockResolvedValue('CA-test-sid');

        const res = await app().request('/users/me/call-forwarding/verify', {
            method: 'POST',
            headers: bearer,
        });

        expect(res.status).toBe(200);
        expect(forwardingMod.updateVerificationStatus).toHaveBeenCalledWith(
            'u-1', // status writes are connector-owned: explicit uid, system-auth
            'verifying',
            undefined,
            1, // sampleConfig has verificationAttempts: 0 → next attempt is 1
        );
        expect(twilioNumbersMod.placeVerificationCall).toHaveBeenCalled();
    });

    // The uid drives a system-auth status write that can set `enabled: true` on
    // an arbitrary account, so an unresolvable viewer must stop the request
    // rather than fall back to anything client-supplied.
    it('does not write status when the viewer has no profile', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(sampleConfig);
        vi.mocked(forwardingMod.resolveViewer).mockResolvedValue(null);

        const res = await app().request('/users/me/call-forwarding/verify', {
            method: 'POST',
            headers: bearer,
        });

        expect(res.status).toBe(403);
        expect(forwardingMod.updateVerificationStatus).not.toHaveBeenCalled();
        expect(twilioNumbersMod.placeVerificationCall).not.toHaveBeenCalled();
    });
});

/**
 * The phone-ingress tier gate.
 *
 * Every case here is about money: the routes below either buy a number or place
 * a billed call, and the tier must come from the BFF's view of the bearer, never
 * from the request. See `docs/feature-gates.md`.
 */
describe('Creator Pro gate on phone ingress', () => {
    const freeViewer = { uid: 'u-1', tier: 'free' as const };

    it('refuses a free account setting up the shared number', async () => {
        vi.mocked(forwardingMod.resolveViewer).mockResolvedValue(freeViewer);

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ phoneNumber: '+15551234567', numberKind: 'shared' }),
        });

        expect(res.status).toBe(403);
        expect((await res.json()).error.code).toBe('TIER_REQUIRED');
        expect(forwardingMod.setupForwarding).not.toHaveBeenCalled();
    });

    // The 403 must satisfy `TierRequiredErrorSchema` (shared/types/features) —
    // it is the contract apps/web and apps/mobile branch on to pick upsell copy.
    // Asserting the shape here, at the emitter, is what keeps the two ends from
    // drifting; `message` alone would leave clients echoing server prose.
    it('returns a well-formed TierRequiredError naming the feature', async () => {
        vi.mocked(forwardingMod.resolveViewer).mockResolvedValue(freeViewer);

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ phoneNumber: '+15551234567', numberKind: 'shared' }),
        });

        const { error } = await res.json();
        expect(TierRequiredErrorSchema.parse(error)).toEqual({
            code: 'TIER_REQUIRED',
            feature: 'telephony.call-forwarding',
            requiredTier: 'creator_pro',
        });
        // Still human-readable — the schema is additive, not a replacement.
        expect(error.message).toMatch(/Creator Pro/);
    });

    it('refuses a free account setting up a dedicated number', async () => {
        vi.mocked(forwardingMod.resolveViewer).mockResolvedValue(freeViewer);

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ phoneNumber: '+15551234567', numberKind: 'dedicated' }),
        });

        expect(res.status).toBe(403);
        expect(forwardingMod.setupForwarding).not.toHaveBeenCalled();
    });

    // The gate runs before the body is even parsed, so nothing about the
    // request shape can talk its way past it. In particular the legacy `tier`
    // field in the body is the old name for `numberKind` (shared vs dedicated) —
    // sending 'paid' there must not be mistaken for holding a paid plan.
    it('cannot be bypassed by claiming a tier in the body', async () => {
        vi.mocked(forwardingMod.resolveViewer).mockResolvedValue(freeViewer);

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({
                phoneNumber: '+15551234567',
                tier: 'paid',
                viewerTier: 'creator_pro',
            }),
        });

        expect(res.status).toBe(403);
        expect(forwardingMod.setupForwarding).not.toHaveBeenCalled();
    });

    // A legacy user doc with no `tier` normalises to 'free' in resolveViewer.
    // Fail-closed: an unparseable profile must not buy a phone number.
    it('treats a missing tier as free', async () => {
        vi.mocked(forwardingMod.resolveViewer).mockResolvedValue({
            uid: 'u-1',
            tier: 'free',
        });

        const res = await app().request('/users/me/call-forwarding', {
            method: 'POST',
            headers: { ...bearer, ...json },
            body: JSON.stringify({ phoneNumber: '+15551234567', numberKind: 'shared' }),
        });

        expect(res.status).toBe(403);
    });

    it('refuses a free account placing a verification call', async () => {
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(sampleConfig);
        vi.mocked(forwardingMod.resolveViewer).mockResolvedValue(freeViewer);

        const res = await app().request('/users/me/call-forwarding/verify', {
            method: 'POST',
            headers: bearer,
        });

        expect(res.status).toBe(403);
        expect(twilioNumbersMod.placeVerificationCall).not.toHaveBeenCalled();
        expect(forwardingMod.updateVerificationStatus).not.toHaveBeenCalled();
    });

    // Reads and teardown stay open so a lapsed account can still see and
    // release a live carrier redirect.
    it('still lets a free account read and delete an existing config', async () => {
        vi.mocked(forwardingMod.resolveViewer).mockResolvedValue(freeViewer);
        vi.mocked(forwardingMod.getForwardingConfig).mockResolvedValue(sampleConfig);

        const read = await app().request('/users/me/call-forwarding', { headers: bearer });
        expect(read.status).toBe(200);

        const removed = await app().request('/users/me/call-forwarding', {
            method: 'DELETE',
            headers: bearer,
        });
        expect(removed.status).toBe(204);
        expect(forwardingMod.removeForwarding).toHaveBeenCalled();
    });
});
