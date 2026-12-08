// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
    encodeSignedInAccount,
    decodeSignedInAccount,
    getRecentAccounts,
} from './recent-accounts';

describe('recent-accounts cookie codec', () => {
    it('round-trips a valid signed-in account with or without handle', () => {
        const withHandle = { did: 'did:plc:abc123', handle: 'alice.bsky.social' };
        expect(decodeSignedInAccount(encodeSignedInAccount(withHandle))).toEqual(withHandle);

        const didOnly = { did: 'did:web:example.com' };
        expect(decodeSignedInAccount(encodeSignedInAccount(didOnly))).toEqual(didOnly);
    });

    it('returns null for invalid encoding, malformed JSON, or non-DID values', () => {
        expect(decodeSignedInAccount('%E0%A4%A')).toBeNull();
        expect(decodeSignedInAccount('not-json')).toBeNull();
        expect(decodeSignedInAccount(encodeURIComponent(JSON.stringify({ did: 'not-a-did' })))).toBeNull();
        expect(decodeSignedInAccount(encodeURIComponent(JSON.stringify({ did: 'did:plc:1', handle: '' })))).toBeNull();
    });

    it('returns a singleton RecentAccounts store', () => {
        expect(getRecentAccounts()).toBe(getRecentAccounts());
    });
});
