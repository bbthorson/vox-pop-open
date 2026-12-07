import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const {
    createInboundWebhook,
    listInboundWebhooks,
    updateInboundWebhook,
    revokeInboundWebhook,
    verifyInboundWebhook,
    isInboundWebhookToken,
    MAX_ACTIVE_INBOUND_WEBHOOKS,
} = await import('./inbound-webhooks.js');

beforeEach(async () => {
    await harness.reset();
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

async function created(uid: string, name = 'My Telnyx hotline', promptId: string | null = null) {
    const result = await createInboundWebhook(uid, { name, promptId });
    if (!result.ok) throw new Error('expected an inbound webhook');
    return result;
}

describe('inbound-webhooks', () => {
    it('stores a sha256 digest, never the plaintext token, and verifies to the owner', async () => {
        const { token, summary } = await created('u-1', 'Studio PBX', 'prompt-42');
        expect(isInboundWebhookToken(token)).toBe(true);
        expect(summary).toMatchObject({
            name: 'Studio PBX',
            promptId: 'prompt-42',
            hint: token.slice(-4),
            lastUsedAt: null,
            revokedAt: null,
        });

        const { rows } = await harness.db.query<{ token_hash: string }>('SELECT token_hash FROM inbound_webhooks');
        expect(rows[0]?.token_hash).not.toContain(token);
        expect(rows[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);

        await expect(verifyInboundWebhook(summary.id, token)).resolves.toEqual({
            id: summary.id,
            uid: 'u-1',
            promptId: 'prompt-42',
        });
        const [listed] = await listInboundWebhooks('u-1');
        expect(listed?.lastUsedAt).toBeInstanceOf(Date);
    });

    it('rejects wrong id, wrong token, malformed token, or revoked webhook', async () => {
        const { token, summary } = await created('u-1');
        await expect(verifyInboundWebhook('wrong-id', token)).resolves.toBeNull();
        await expect(verifyInboundWebhook(summary.id, 'vpwh_wrongtoken')).resolves.toBeNull();
        await expect(verifyInboundWebhook(summary.id, 'not-a-webhook-token')).resolves.toBeNull();

        await expect(revokeInboundWebhook('u-2', summary.id)).resolves.toBe(false);
        await expect(revokeInboundWebhook('u-1', summary.id)).resolves.toBe(true);
        await expect(verifyInboundWebhook(summary.id, token)).resolves.toBeNull();
    });

    it('updates name and promptId only for the owner', async () => {
        const { summary } = await created('u-1', 'Old', null);
        await expect(updateInboundWebhook('u-2', summary.id, { name: 'Hijacked' })).resolves.toBeNull();
        const updated = await updateInboundWebhook('u-1', summary.id, { name: 'New', promptId: 'p-9' });
        expect(updated).toMatchObject({ id: summary.id, name: 'New', promptId: 'p-9' });

        const cleared = await updateInboundWebhook('u-1', summary.id, { promptId: null });
        expect(cleared).toMatchObject({ id: summary.id, name: 'New', promptId: null });
    });

    it('enforces the per-user active webhook cap and frees slots on revoke', async () => {
        const ids: string[] = [];
        for (let i = 0; i < MAX_ACTIVE_INBOUND_WEBHOOKS; i++) {
            const r = await created('u-1', `hook-${i}`);
            ids.push(r.summary.id);
        }
        await expect(createInboundWebhook('u-1', { name: 'one-too-many' })).resolves.toEqual({
            ok: false,
            reason: 'limit_reached',
        });
        await expect(revokeInboundWebhook('u-1', ids[0]!)).resolves.toBe(true);
        const afterRevoke = await createInboundWebhook('u-1', { name: 'replacement' });
        expect(afterRevoke.ok).toBe(true);
    });
});
