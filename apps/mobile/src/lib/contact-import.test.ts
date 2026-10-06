import { describe, expect, it } from 'vitest';
import { planImport, summarizeImport } from './contact-import';

describe('planImport', () => {
    it('normalises numbers and prefers the primary one', () => {
        const plan = planImport(
            [
                {
                    name: ' Ada ',
                    phoneNumbers: [{ number: '415 555 0100' }, { number: '(415) 555-0123', isPrimary: true }],
                },
            ],
            new Set(),
        );
        expect(plan.toInsert).toEqual([{ name: 'Ada', e164: '+14155550123' }]);
    });

    it('skips numbers already imported and repeats within the batch', () => {
        const plan = planImport(
            [
                { name: 'A', phoneNumbers: [{ number: '+14155550123' }] },
                { name: 'A again', phoneNumbers: [{ number: '415-555-0123' }] },
                { name: 'B', phoneNumbers: [{ number: '+14155550999' }] },
                { name: 'B again', phoneNumbers: [{ number: '+14155550999' }] },
            ],
            new Set(['+14155550123']),
        );
        expect(plan.toInsert.map((c) => c.name)).toEqual(['B']);
        expect(plan.skippedDuplicate).toBe(3);
    });

    it('counts contacts with no placeable number', () => {
        const plan = planImport([{ name: 'Email only' }, { name: 'Bad', phoneNumbers: [{ number: '555' }] }], new Set());
        expect(plan.toInsert).toEqual([]);
        expect(plan.skippedNoNumber).toBe(2);
    });

    it('falls through to a later number when the first will not normalise', () => {
        const plan = planImport(
            [{ name: 'C', phoneNumbers: [{ number: '555' }, { number: '+442079460958' }] }],
            new Set(),
        );
        expect(plan.toInsert[0]?.e164).toBe('+442079460958');
    });
});

describe('summarizeImport', () => {
    it('pluralises and omits zero counts', () => {
        expect(summarizeImport({ toInsert: [{ name: 'A', e164: '+1' }], skippedDuplicate: 0, skippedNoNumber: 0 })).toBe(
            'Imported 1 contact',
        );
        expect(summarizeImport({ toInsert: [], skippedDuplicate: 2, skippedNoNumber: 1 })).toBe(
            'Imported 0 contacts · 2 already here · 1 without a usable number',
        );
    });
});
