import { describe, it, expect } from 'vitest';
import { undeclaredFields } from './contract.js';

describe('undeclaredFields', () => {
    const person = {
        profile: { id: 'p-1', handle: 'jane' },
        totalReplies: 1,
        lastReplyDate: '2026-01-01T00:00:00.000Z',
        firstReplyAt: '2026-01-01T00:00:00.000Z',
    };

    it('passes a body the schema fully declares', () => {
        expect(undeclaredFields({ success: true, data: [person] }, 'get', '/api/v1/people')).toEqual([]);
    });

    it('reports an extra key at any depth, with its path', () => {
        const body = { success: true, data: [{ ...person, profile: { ...person.profile, lastSeenAt: 'x' }, secret: 1 }] };
        expect(undeclaredFields(body, 'get', '/api/v1/people').sort()).toEqual([
            '$.data[0].profile.lastSeenAt',
            '$.data[0].secret',
        ]);
    });

    it('throws for an operation that declares no such response', () => {
        expect(() => undeclaredFields({}, 'get', '/api/v1/nope')).toThrow(/declares no JSON/);
    });
});
