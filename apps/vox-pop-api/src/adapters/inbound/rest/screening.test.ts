import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundError } from 'shared/errors';
import { asUser, jsonRequest } from '../../../testing/requests.js';
import { makeScreeningRule } from '../../../testing/factories.js';

/**
 * Tests for `/api/v1/users/me/screening/*` — the screening-allowlist CRUD.
 * Auth-required; mock the service (no database) and the session-verifier
 * (`src/testing/session.ts`).
 */

// Mocked at `lib/ports/bindings.js` — the seam the route imports — rather than
// at the Postgres binding, so the test needs no
// database. Spread rather than replaced: `app.ts` mounts every router,
// and they all read this module.
vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    screeningService: {
        listRules: vi.fn(),
        createRule: vi.fn(),
        updateRule: vi.fn(),
        deleteRule: vi.fn(),
    },
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { screeningService } = await import('../../../lib/ports/bindings.js');

const BASE = '/api/v1/users/me/screening';

const authed = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', body?: unknown) =>
    jsonRequest(method, body, asUser('viewer-1'));

const mkRule = (over: Parameters<typeof makeScreeningRule>[0] = {}) => makeScreeningRule({ ownerId: 'viewer-1', ...over });

describe('screening allowlist routes', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('401s without a bearer token', async () => {
        const res = await app().request(BASE);
        expect(res.status).toBe(401);
    });

    it('GET / lists the viewer rules', async () => {
        vi.mocked(screeningService.listRules).mockResolvedValue([mkRule(), mkRule({ id: 'rule-2' })]);
        const res = await app().request(BASE, authed('GET'));
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data).toHaveLength(2);
        expect(screeningService.listRules).toHaveBeenCalledWith('viewer-1');
    });

    it('POST / creates a rule', async () => {
        vi.mocked(screeningService.createRule).mockResolvedValue(mkRule({ action: 'screen' }));
        const res = await app().request(BASE, authed('POST', { e164: '+15551234567', action: 'screen' }));
        expect(res.status).toBe(200);
        expect(screeningService.createRule).toHaveBeenCalledWith('viewer-1', {
            e164: '+15551234567',
            action: 'screen',
        });
    });

    it('POST / rejects a non-E.164 number', async () => {
        const res = await app().request(BASE, authed('POST', { e164: '555-1234', action: 'allow' }));
        expect(res.status).toBe(400);
        expect(screeningService.createRule).not.toHaveBeenCalled();
    });

    it('POST / rejects an invalid action', async () => {
        const res = await app().request(BASE, authed('POST', { e164: '+15551234567', action: 'maybe' }));
        expect(res.status).toBe(400);
    });

    it('PATCH /:ruleId updates a rule', async () => {
        vi.mocked(screeningService.updateRule).mockResolvedValue(mkRule({ label: 'Mom' }));
        const res = await app().request(`${BASE}/rule-1`, authed('PATCH', { label: 'Mom' }));
        expect(res.status).toBe(200);
        expect(screeningService.updateRule).toHaveBeenCalledWith('viewer-1', 'rule-1', { label: 'Mom' });
    });

    it('PATCH /:ruleId 404s on an unknown rule', async () => {
        vi.mocked(screeningService.updateRule).mockRejectedValue(new NotFoundError('Screening rule not found'));
        const res = await app().request(`${BASE}/missing`, authed('PATCH', { action: 'screen' }));
        expect(res.status).toBe(404);
    });

    it('DELETE /:ruleId removes a rule', async () => {
        vi.mocked(screeningService.deleteRule).mockResolvedValue();
        const res = await app().request(`${BASE}/rule-1`, authed('DELETE'));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: null });
        expect(screeningService.deleteRule).toHaveBeenCalledWith('viewer-1', 'rule-1');
    });
});
