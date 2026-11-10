import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SYSTEM_OWNED_SETTINGS } from '@vox-pop/hosted/services/connector-config';

/**
 * Every `settings` key a telephony routing lookup reads must be one a user
 * cannot write.
 *
 * The lookups in `call-forwarding-dependencies.ts` decide whose inbox a call
 * lands in from values inside the opaque `settings` blob. If a user can write
 * one of those keys through `/api/v1/connectors/telephony/config`, they can
 * point the lookup at themselves. That happened twice: once with `phoneNumber`
 * and `voxpopNumber` (fixed 2026-09-05), and again when `tier` was renamed to
 * `numberKind` and the protected list was not updated with it.
 *
 * This reads the adapter's source rather than its behaviour on purpose: the
 * failure it exists to catch is a NEW key in a query, which no behavioural test
 * written today can name.
 */
describe('telephony routing lookups', () => {
    const source = readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), 'call-forwarding-dependencies.ts'),
        'utf8',
    );
    const keysRead = [...new Set([...source.matchAll(/settings\s*->>\s*'([A-Za-z]+)'/g)].map((m) => m[1]))];

    it('reads at least the keys this test was written against', () => {
        // Guards the regex: if the queries move or change shape and this stops
        // matching, the assertion below would pass on an empty list.
        expect(keysRead).toEqual(expect.arrayContaining(['phoneNumber', 'voxpopNumber', 'numberKind', 'tier']));
    });

    it('read only settings keys that are system-owned', () => {
        const owned = SYSTEM_OWNED_SETTINGS.telephony ?? [];
        expect(keysRead.filter((key) => !owned.includes(key))).toEqual([]);
    });
});
