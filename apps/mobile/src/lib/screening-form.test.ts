import { describe, expect, it } from 'vitest';
import { buildRule, describeExpiry } from './screening-form';

const ctx = { id: 'local-1', ownerId: 'uid-1', now: 1_000_000 };
const base = { number: '(415) 555-0123', label: '  Mum ', action: 'allow' as const, expiry: 'never' as const };

describe('buildRule', () => {
    it('normalises the number and trims the label', () => {
        const r = buildRule(base, ctx);
        expect(r).toMatchObject({
            ok: true,
            rule: { e164: '+14155550123', label: 'Mum', source: 'manual', expires_at: null, owner_id: 'uid-1' },
        });
    });

    it('stores an empty label as null', () => {
        const r = buildRule({ ...base, label: '   ' }, ctx);
        expect(r.ok && r.rule.label).toBeNull();
    });

    it('turns an expiry choice into an absolute time', () => {
        const r = buildRule({ ...base, expiry: '7d' }, ctx);
        expect(r.ok && r.rule.expires_at).toBe(ctx.now + 7 * 24 * 60 * 60 * 1000);
    });

    it('refuses a number it cannot place', () => {
        expect(buildRule({ ...base, number: '555' }, ctx).ok).toBe(false);
    });

    it('refuses an over-long label', () => {
        expect(buildRule({ ...base, label: 'x'.repeat(121) }, ctx).ok).toBe(false);
    });
});

describe('describeExpiry', () => {
    it('describes permanent, lapsed, and running rules', () => {
        expect(describeExpiry(null, 0)).toBeNull();
        expect(describeExpiry(10, 20)).toBe('Expired');
        expect(describeExpiry(3 * 60 * 60 * 1000, 0)).toBe('Expires in 3h');
        expect(describeExpiry(3 * 24 * 60 * 60 * 1000, 0)).toBe('Expires in 3d');
    });
});
