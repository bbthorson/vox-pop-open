import { describe, it, expect } from 'vitest';
import {
    ScreeningRuleWireSchema,
    ScreeningRowPayloadSchema,
    toScreeningRow,
    toRuleInput,
} from './screening-wire';

describe('screening-wire', () => {
    it('parses wire rules with ISO or epoch timestamps and projects to ScreeningRow', () => {
        const wire = ScreeningRuleWireSchema.parse({
            id: 'rule-1',
            ownerId: 'u-1',
            e164: '+15551234567',
            action: 'allow',
            source: 'manual',
            label: 'Mom',
            expiresAt: '2026-12-01T00:00:00.000Z',
            createdAt: 1_700_000_000_000,
        });

        expect(toScreeningRow(wire, 1_700_000_500_000)).toEqual({
            id: 'rule-1',
            owner_id: 'u-1',
            e164: '+15551234567',
            label: 'Mom',
            action: 'allow',
            source: 'manual',
            expires_at: Date.parse('2026-12-01T00:00:00.000Z'),
            created_at: 1_700_000_000_000,
            updated_at: 1_700_000_500_000,
        });
    });

    it('normalizes omitted label/expiresAt to null and omits source in toRuleInput', () => {
        const payload = ScreeningRowPayloadSchema.parse({
            id: 'rule-2',
            owner_id: 'u-1',
            e164: '+15550001111',
            action: 'screen',
            source: 'contact-sync',
            created_at: 1_700_000_000_000,
            updated_at: 1_700_000_000_000,
        });

        expect(payload.label).toBeNull();
        expect(payload.expires_at).toBeNull();
        expect(toRuleInput(payload)).toEqual({
            e164: '+15550001111',
            label: null,
            action: 'screen',
            expiresAt: null,
        });
        expect('source' in toRuleInput(payload)).toBe(false);
    });
});
